#!/usr/bin/env python3
"""
LitMTrans本地BabelDOC与DocLayout-YOLO解析工作脚本。
仅执行文档结构与版面解析，输出 litmtrans-document-v1、裁剪图片与合成 Markdown，不执行翻译。
"""

from __future__ import annotations

import argparse
import io
import json
import math
import os
import re
import sys
import tempfile
import traceback
import unicodedata
from collections import defaultdict
from importlib.metadata import version as package_version
from pathlib import Path
from typing import Any


def atomic_write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(path.suffix + ".tmp")
    tmp_path.write_text(text, encoding="utf-8")
    os.replace(str(tmp_path), str(path))


def atomic_write_json(path: Path, data: Any) -> None:
    atomic_write_text(path, json.dumps(data, ensure_ascii=False, indent=2))


def write_status(
    status_file: Path | None,
    stage: str,
    progress: float,
    message: str = "",
    current_page: int | None = None,
    total_pages: int | None = None,
) -> None:
    if not status_file:
        return
    payload: dict[str, Any] = {
        "stage": stage,
        "progress": round(max(0.0, min(1.0, float(progress))), 4),
        "message": message,
    }
    if current_page is not None:
        payload["currentPage"] = int(current_page)
    if total_pages is not None:
        payload["totalPages"] = int(total_pages)
    try:
        atomic_write_json(status_file, payload)
    except OSError:
        pass


def find_onnx_path(assets_dir: Path) -> Path:
    candidates = [
        assets_dir / "models" / "doclayout_yolo_docstructbench_imgsz1024.onnx",
        assets_dir.parent / "models" / "doclayout_yolo_docstructbench_imgsz1024.onnx",
    ]
    for cand in candidates:
        if cand.is_file():
            return cand
    return candidates[0]


def resolve_assets_dir(explicit: str | None) -> Path:
    if explicit:
        return Path(explicit).resolve()
    here = Path(__file__).resolve()
    candidates = [
        here.parent.parent / "assets",
        here.parent / "assets",
        Path.cwd() / "assets",
    ]
    for cand in candidates:
        if find_onnx_path(cand).is_file():
            return cand.resolve()
    return candidates[0].resolve()


def bound_babeldoc_decoders() -> None:
    """为仍提供旧版排版接口的BabelDOC补上公开公告要求的资源限制。"""
    import zlib
    from types import SimpleNamespace
    from babeldoc.format.pdf.babelpdf import cmap
    from babeldoc.format.pdf.new_parser.runtime import to_unicode_parser_runtime
    from babeldoc.pdfminer import cmapdb, pdftypes

    def bounded_range(*args):
        values = range(*args)
        if len(values) > 65536:
            raise ValueError("PDF字体映射范围过大")
        return values

    def decompress(data: bytes, *, allow_incomplete: bool = False) -> bytes:
        maximum = 256 * 1024 * 1024
        decoder = zlib.decompressobj()
        result = decoder.decompress(data, maximum + 1)
        if len(result) > maximum or decoder.unconsumed_tail:
            raise ValueError("PDF压缩流超出解压上限")
        if not allow_incomplete and not decoder.eof:
            raise zlib.error("Incomplete PDF stream")
        return result

    for module in (cmapdb, cmap, to_unicode_parser_runtime):
        module.range = bounded_range
    pdftypes.zlib = SimpleNamespace(decompress=decompress, error=zlib.error)
    pdftypes.decompress_corrupted = lambda data: decompress(data, allow_incomplete=True)


def configure_offline_env(assets_dir: Path, native_fonts: bool = False) -> Path:
    import functools
    import warnings

    warnings.filterwarnings("ignore", category=FutureWarning, module=r"fitz(\.|$)")

    onnx_path = find_onnx_path(assets_dir)
    cmap_dir = assets_dir / "cmap"
    tiktoken_dir = assets_dir / "tiktoken"

    if not onnx_path.is_file():
        raise FileNotFoundError(f"缺少版面模型文件: {onnx_path}")
    if not cmap_dir.is_dir():
        raise FileNotFoundError(f"缺少离线 CMap 资源目录: {cmap_dir}")
    if not tiktoken_dir.is_dir():
        raise FileNotFoundError(f"缺少离线 Tiktoken 资源目录: {tiktoken_dir}")

    os.environ.setdefault("HF_HUB_OFFLINE", "1")
    os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")

    # 必须在 import babeldoc.const 后再覆盖路径环境变量，防止模块初始化将其重设为 HOME/.cache
    import babeldoc.const as babeldoc_const

    babeldoc_const.CACHE_FOLDER = assets_dir
    babeldoc_const.TIKTOKEN_CACHE_FOLDER = tiktoken_dir
    os.environ["TIKTOKEN_CACHE_DIR"] = str(tiktoken_dir)
    os.environ["TIKTOKEN_CACHE_FOLDER"] = str(tiktoken_dir)

    import babeldoc.assets.assets as babeldoc_assets

    babeldoc_assets.CACHE_FOLDER = assets_dir
    bound_babeldoc_decoders()

    async def _forbid_network_download(*args, **kwargs):
        raise RuntimeError("本地离线解析模式禁止联网下载")

    babeldoc_assets.download_file = _forbid_network_download
    babeldoc_assets.get_font_metadata = _forbid_network_download
    if native_fonts:
        babeldoc_assets.get_font_and_metadata = functools.cache(babeldoc_assets.get_font_and_metadata)
        return onnx_path

    # 仅解析模式不调用 BabelDOC 渲染回写 PDF，替换为 PyMuPDF 内置轻量字体以避免下载 250MB+ TTF
    import pymupdf
    from babeldoc.format.pdf.document_il.utils.fontmap import FontMapper

    builtin_fonts = []
    for font_name in ("helv", "tiro", "china-s"):
        try:
            builtin_fonts.append(pymupdf.Font(font_name))
        except Exception:
            pass

    @functools.lru_cache(maxsize=10240)
    def _offline_has_char_cached(codepoint: int) -> bool:
        if not builtin_fonts:
            return True
        return any(font.has_glyph(codepoint) for font in builtin_fonts)

    def _offline_fontmap_init(self, translation_config):
        self.translation_config = translation_config
        self.fonts = {}
        self.fontid2fontpath = {}
        self.fontid2font = {}
        self.normal_fonts = []
        self.script_fonts = []
        self.fallback_fonts = []
        self.base_font = None
        self.type2font = {}

    def _offline_has_char(self, char_unicode: str) -> bool:
        if not char_unicode or len(char_unicode) != 1:
            return False
        return _offline_has_char_cached(ord(char_unicode))

    FontMapper.__init__ = _offline_fontmap_init
    FontMapper.has_char = _offline_has_char
    return onnx_path


def run_check(assets_dir: Path) -> dict[str, Any]:
    onnx_path = configure_offline_env(assets_dir)
    import pymupdf
    import numpy as np  # noqa: F401
    import onnxruntime as ort
    from babeldoc.docvision.doclayout import OnnxModel
    from babeldoc.format.pdf import high_level, parse_shared  # noqa: F401
    from babeldoc.format.pdf.translation_config import TranslationConfig  # noqa: F401
    from babeldoc.format.pdf.new_parser import native_parse  # noqa: F401
    from babeldoc.format.pdf.document_il.midend.layout_parser import LayoutParser  # noqa: F401
    from babeldoc.format.pdf.document_il.midend.paragraph_finder import ParagraphFinder  # noqa: F401
    from babeldoc.format.pdf.document_il.midend.styles_and_formulas import StylesAndFormulas  # noqa: F401

    # 验证模型能够离线加载并就绪
    model = OnnxModel(str(onnx_path))
    _ = model
    cmap_count = sum(1 for _ in (assets_dir / "cmap").glob("*.json"))
    tiktoken_count = sum(1 for _ in (assets_dir / "tiktoken").iterdir())
    return {
        "ok": True,
        "provider": "babeldoc",
        "babeldocVersion": package_version("babeldoc"),
        "pymupdfVersion": getattr(pymupdf, "__version__", ""),
        "onnxProviders": ort.get_available_providers(),
        "assetsDir": str(assets_dir),
        "onnxPath": str(onnx_path),
        "cmapCount": cmap_count,
        "tiktokenCount": tiktoken_count,
    }


def clamp_bbox(x0: float, top: float, x1: float, bottom: float, width: float, height: float) -> list[float]:
    nx0 = max(0.0, min(float(width), float(x0)))
    nx1 = max(nx0, min(float(width), float(x1)))
    ntop = max(0.0, min(float(height), float(top)))
    nbot = max(ntop, min(float(height), float(bottom)))
    return [round(nx0, 2), round(ntop, 2), round(nx1, 2), round(nbot, 2)]


def page_dimensions(il_page: Any, fitz_page: Any) -> tuple[float, float]:
    box = getattr(getattr(il_page, "mediabox", None), "box", None)
    if box is not None:
        width, height = float(box.x2 - box.x), float(box.y2 - box.y)
        if width > 1 and height > 1:
            return width, height
    size = fitz_page.mediabox_size
    return float(size.x), float(size.y)


def il_box_to_top_left(box: Any, page_width: float, page_height: float) -> list[float]:
    x0 = float(getattr(box, "x", 0.0))
    x1 = float(getattr(box, "x2", x0))
    y = float(getattr(box, "y", 0.0))
    y2 = float(getattr(box, "y2", y))
    top = float(page_height) - y2
    bottom = float(page_height) - y
    return clamp_bbox(x0, top, x1, bottom, page_width, page_height)


def iou_rect(a: list[float], b: list[float]) -> float:
    ix0 = max(a[0], b[0])
    iy0 = max(a[1], b[1])
    ix1 = min(a[2], b[2])
    iy1 = min(a[3], b[3])
    if ix1 <= ix0 or iy1 <= iy0:
        return 0.0
    inter = (ix1 - ix0) * (iy1 - iy0)
    area_a = max(1e-6, (a[2] - a[0]) * (a[3] - a[1]))
    area_b = max(1e-6, (b[2] - b[0]) * (b[3] - b[1]))
    return inter / max(1e-6, area_a + area_b - inter)


def containment_ratio(inner: list[float], outer: list[float]) -> float:
    ix0 = max(inner[0], outer[0])
    iy0 = max(inner[1], outer[1])
    ix1 = min(inner[2], outer[2])
    iy1 = min(inner[3], outer[3])
    if ix1 <= ix0 or iy1 <= iy0:
        return 0.0
    inter = (ix1 - ix0) * (iy1 - iy0)
    area_inner = max(1e-6, (inner[2] - inner[0]) * (inner[3] - inner[1]))
    return inter / area_inner


def extract_paragraph_text(paragraph: Any) -> str:
    text = getattr(paragraph, "unicode", None)
    if isinstance(text, str) and text.strip():
        return normalize_whitespace(text)

    parts: list[str] = []
    for comp in getattr(paragraph, "pdf_paragraph_composition", None) or []:
        if getattr(comp, "pdf_line", None):
            line_chars = [
                getattr(ch, "char_unicode", "") or ""
                for ch in (getattr(comp.pdf_line, "pdf_character", None) or [])
            ]
            line_text = "".join(line_chars).strip()
            if line_text:
                parts.append(line_text)
        elif getattr(comp, "pdf_same_style_unicode_characters", None):
            u = getattr(comp.pdf_same_style_unicode_characters, "unicode", "")
            if u:
                parts.append(u)
        elif getattr(comp, "pdf_same_style_characters", None):
            chs = [
                getattr(ch, "char_unicode", "") or ""
                for ch in (getattr(comp.pdf_same_style_characters, "pdf_character", None) or [])
            ]
            if chs:
                parts.append("".join(chs))
        elif getattr(comp, "pdf_character", None):
            c = getattr(comp.pdf_character, "char_unicode", "") or ""
            if c:
                parts.append(c)
        elif getattr(comp, "pdf_formula", None):
            chs = [
                getattr(ch, "char_unicode", "") or ""
                for ch in (getattr(comp.pdf_formula, "pdf_character", None) or [])
            ]
            if chs:
                parts.append("".join(chs))
    return normalize_whitespace(" ".join(parts))


def normalize_whitespace(text: str) -> str:
    text = str(text or "").replace("\r\n", "\n").replace("\r", "\n")
    text = re.sub(r"[ \t]+\n", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


class CachedTranslator:
    def get_formular_placeholder(self, index):
        return f"[v{index}]", rf"\[v{index}\]"

    def get_rich_text_left_placeholder(self, index):
        return f"<b{index}>", rf"<b{index}>"

    def get_rich_text_right_placeholder(self, index):
        return f"</b{index}>", rf"</b{index}>"


def extract_paragraph_style(paragraph: Any) -> dict[str, Any]:
    style = getattr(paragraph, "pdf_style", None)
    font_size = None
    bold = False
    italic = False

    def inspect_style(st: Any) -> None:
        nonlocal font_size, bold, italic
        if st is None:
            return
        fs = getattr(st, "font_size", None)
        if isinstance(fs, (int, float)) and fs > 0 and (font_size is None):
            font_size = round(float(fs), 2)
        fname = str(getattr(st, "font_id", "") or "").lower()
        if "bold" in fname or "black" in fname or "heavy" in fname:
            bold = True
        if "italic" in fname or "oblique" in fname:
            italic = True

    inspect_style(style)
    if font_size is None:
        for comp in getattr(paragraph, "pdf_paragraph_composition", None) or []:
            if getattr(comp, "pdf_line", None):
                for ch in getattr(comp.pdf_line, "pdf_character", None) or []:
                    inspect_style(getattr(ch, "pdf_style", None))
                    if font_size is not None:
                        break
            elif getattr(comp, "pdf_character", None):
                inspect_style(getattr(comp.pdf_character, "pdf_style", None))
            if font_size is not None:
                break

    result: dict[str, Any] = {}
    if font_size is not None:
        result["fontSize"] = font_size
    if bold:
        result["bold"] = True
    if italic:
        result["italic"] = True
    return result


def extract_paragraph_lines(paragraph: Any, page_width: float, page_height: float) -> list[dict[str, Any]]:
    lines: list[dict[str, Any]] = []
    for comp in getattr(paragraph, "pdf_paragraph_composition", None) or []:
        pline = getattr(comp, "pdf_line", None)
        if not pline or not getattr(pline, "box", None):
            continue
        chars = getattr(pline, "pdf_character", None) or []
        ltext = "".join(getattr(ch, "char_unicode", "") or "" for ch in chars).strip()
        if not ltext:
            continue
        lines.append({
            "bbox": il_box_to_top_left(pline.box, page_width, page_height),
            "text": ltext,
        })
    return lines


def split_table_paragraph_cells(
    paragraph: Any, page_width: float, page_height: float
) -> list[dict[str, Any]]:
    """
    将表格区域内的 PdfParagraph 按行或明显的横向列间距拆分为独立单元格文本块，
    避免 BabelDOC 将整行表格合并为一条跨列文本而破坏排版回填。
    """
    raw_lines: list[tuple[list[float], list[tuple[float, float, str]]]] = []
    for comp in getattr(paragraph, "pdf_paragraph_composition", None) or []:
        pline = getattr(comp, "pdf_line", None)
        if not pline or not getattr(pline, "box", None):
            continue
        lbox = il_box_to_top_left(pline.box, page_width, page_height)
        chars: list[tuple[float, float, str]] = []
        for ch in getattr(pline, "pdf_character", None) or []:
            c = getattr(ch, "char_unicode", None)
            cbox = getattr(ch, "box", None)
            if not c or not cbox:
                continue
            chars.append((float(cbox.x), float(cbox.x2), c))
        if chars:
            raw_lines.append((lbox, chars))

    if not raw_lines:
        txt = extract_paragraph_text(paragraph)
        if not txt:
            return []
        bbox = il_box_to_top_left(paragraph.box, page_width, page_height)
        return [{"bbox": bbox, "text": txt, "lines": []}]

    cells: list[dict[str, Any]] = []
    for lbox, chars in raw_lines:
        chars.sort(key=lambda item: item[0])
        # 估算平均字符宽度，超过 2.6 倍字符宽度视为不同单元格
        widths = [max(2.0, c[1] - c[0]) for c in chars if c[2].strip()]
        avg_w = (sum(widths) / len(widths)) if widths else 6.0
        gap_threshold = max(12.0, avg_w * 2.6)

        groups: list[list[tuple[float, float, str]]] = []
        cur: list[tuple[float, float, str]] = [chars[0]]
        for ch in chars[1:]:
            prev_x2 = cur[-1][1]
            if ch[0] - prev_x2 > gap_threshold:
                groups.append(cur)
                cur = [ch]
            else:
                cur.append(ch)
        groups.append(cur)

        for grp in groups:
            text = normalize_whitespace("".join(item[2] for item in grp))
            if not text:
                continue
            gx0 = min(item[0] for item in grp)
            gx1 = max(item[1] for item in grp)
            cbbox = clamp_bbox(gx0, lbox[1], gx1, lbox[3], page_width, page_height)
            cells.append({
                "bbox": cbbox,
                "text": text,
                "lines": [{"bbox": cbbox, "text": text}],
            })

    # 若同一单元格内存在连续垂直紧邻的多行（同列对齐），可合并以减少译文碎片；跨列绝不合并
    merged: list[dict[str, Any]] = []
    for cell in sorted(cells, key=lambda c: (c["bbox"][1], c["bbox"][0])):
        if not merged:
            merged.append(cell)
            continue
        placed = False
        for target in reversed(merged):
            tb = target["bbox"]
            cb = cell["bbox"]
            vert_gap = cb[1] - tb[3]
            line_h = max(6.0, tb[3] - tb[1])
            if 0.0 <= vert_gap <= line_h * 0.75:
                # 仅当水平投影有明显重叠且左右边界接近时才认为是同一个换行单元格
                x_overlap = min(tb[2], cb[2]) - max(tb[0], cb[0])
                min_w = max(1.0, min(tb[2] - tb[0], cb[2] - cb[0]))
                if x_overlap / min_w >= 0.45 and abs(cb[0] - tb[0]) <= 24.0:
                    target["bbox"] = [
                        min(tb[0], cb[0]),
                        min(tb[1], cb[1]),
                        max(tb[2], cb[2]),
                        max(tb[3], cb[3]),
                    ]
                    target["text"] = f"{target['text']} {cell['text']}".strip()
                    target["lines"].extend(cell["lines"])
                    placed = True
                    break
        if not placed:
            merged.append(cell)

    return merged


def crop_region_png(fitz_page: Any, bbox: list[float], out_path: Path, dpi: int = 200) -> Any:
    import pymupdf

    x0, top, x1, bottom = bbox
    # 为公式和图片增加少量安全内边距，避免笔画边缘被截断
    pad = 2.0
    rect = pymupdf.Rect(
        max(0.0, x0 - pad),
        max(0.0, top - pad),
        min(float(fitz_page.rect.width), x1 + pad),
        min(float(fitz_page.rect.height), bottom + pad),
    )
    if rect.width < 2.0 or rect.height < 2.0:
        return None
    out_path.parent.mkdir(parents=True, exist_ok=True)
    pix = fitz_page.get_pixmap(clip=rect, dpi=dpi, alpha=False)
    pix.save(str(out_path))
    return pix


def native_figure_labels(page: Any, bbox: list[float], pix: Any, dpi: int,
                         text_lines: list, raster_boxes: list) -> list[dict[str, Any]]:
    import pymupdf

    if page.rotation or page.rect != page.cropbox:
        return []
    figure = pymupdf.Rect(bbox)
    scale = dpi / 72
    labels = []
    for line in text_lines:
        rect = pymupdf.Rect(line["bbox"])
        # 只回填图内完整的水平短标签。位图上的文字可能来自隐藏的OCR层。
        if not figure.contains(rect) or rect.is_empty or any(rect.intersects(box) for box in raster_boxes):
            continue
        text = "".join(span["text"] for span in line["spans"]).strip()
        if line["dir"][0] < .995 or not 2 <= len(text) <= 64 or not any(c.isalpha() for c in text):
            continue
        normalized = [(rect.x0 * scale - pix.x) / pix.width, (rect.y0 * scale - pix.y) / pix.height,
                      (rect.x1 * scale - pix.x) / pix.width, (rect.y1 * scale - pix.y) / pix.height]
        if all(0 <= v <= 1 for v in normalized):
            labels.append({"text": text, "bbox": normalized})
    return labels


def sort_reading_order(blocks: list[dict[str, Any]], page_width: float) -> list[dict[str, Any]]:
    """
    基于几何分栏的轻量阅读序排序：区分跨栏通栏块与双栏/多栏主体块，保持从上到下、左栏先于右栏。
    """
    if len(blocks) <= 1:
        return blocks

    mid_x = page_width * 0.5
    decorated: list[tuple[int, float, float, int, dict[str, Any]]] = []
    # 检测是否存在明显的左右双栏分布
    left_count = 0
    right_count = 0
    for b in blocks:
        x0, _, x1, _ = b["bbox"]
        w = x1 - x0
        if w < page_width * 0.48:
            if x1 <= mid_x + page_width * 0.06:
                left_count += 1
            elif x0 >= mid_x - page_width * 0.06:
                right_count += 1
    is_two_column = left_count >= 2 and right_count >= 2

    def role_bucket(block: dict[str, Any]) -> int:
        r = block.get("role")
        if r == "header":
            return 0
        if r in ("footer", "aside"):
            return 2
        return 1

    if not is_two_column:
        return sorted(
            blocks,
            key=lambda b: (role_bucket(b), round(b["bbox"][1], 1), round(b["bbox"][0], 1)),
        )

    # 双栏按 y 轴区间分段，遇到通栏块（宽度 > 0.56 * page_width 且跨过中线）切分区域
    def is_spanning(b: dict[str, Any]) -> bool:
        x0, _, x1, _ = b["bbox"]
        return (x1 - x0) > page_width * 0.55 and x0 < mid_x - 20.0 and x1 > mid_x + 20.0

    main_blocks = [b for b in blocks if role_bucket(b) == 1]
    headers = sorted([b for b in blocks if role_bucket(b) == 0], key=lambda b: (b["bbox"][1], b["bbox"][0]))
    footers = sorted([b for b in blocks if role_bucket(b) == 2], key=lambda b: (b["bbox"][1], b["bbox"][0]))

    main_sorted_y = sorted(main_blocks, key=lambda b: (b["bbox"][1], b["bbox"][0]))
    ordered_main: list[dict[str, Any]] = []
    segment: list[dict[str, Any]] = []

    def flush_segment(seg: list[dict[str, Any]]) -> None:
        if not seg:
            return
        left = [b for b in seg if ((b["bbox"][0] + b["bbox"][2]) * 0.5) < mid_x]
        right = [b for b in seg if ((b["bbox"][0] + b["bbox"][2]) * 0.5) >= mid_x]
        left.sort(key=lambda b: (b["bbox"][1], b["bbox"][0]))
        right.sort(key=lambda b: (b["bbox"][1], b["bbox"][0]))
        ordered_main.extend(left)
        ordered_main.extend(right)

    for b in main_sorted_y:
        if is_spanning(b):
            flush_segment(segment)
            segment = []
            ordered_main.append(b)
        else:
            segment.append(b)
    flush_segment(segment)

    return headers + ordered_main + footers


def classify_layout_role(class_name: str, bbox: list[float], page_height: float, text: str) -> tuple[str, str, str | None, bool]:
    """
    返回 (role, block_type, semantic_role, translatable)
    """
    cname = str(class_name or "").strip().lower()
    top = bbox[1]
    bottom = bbox[3]

    if cname == "title":
        return ("heading", "title", None, True)
    if cname == "figure_caption":
        return ("caption", "image_caption", "figure_caption", True)
    if cname == "table_caption":
        return ("caption", "table_caption", "table_caption", True)
    if cname == "formula_caption":
        return ("formula_label", "text", "formula_caption", False)
    if cname == "table_footnote":
        return ("footnote", "table_footnote", "table_footnote", True)
    if cname == "table":
        has_letters = bool(re.search(r"[A-Za-z\u4e00-\u9fff]", text or ""))
        return ("table_text", "text", "table_text", has_letters)
    if cname == "isolate_formula":
        return ("formula", "interline_equation", None, False)
    if cname == "figure":
        return ("figure", "image", None, False)
    if cname == "abandon":
        if top < page_height * 0.12:
            return ("header", "page_header", "header", False)
        if bottom > page_height * 0.88:
            return ("footer", "page_footer", "footer", False)
        return ("aside", "discard", "abandon", False)

    # fallback_line 若仍落于页眉页脚极边缘区域且未被 YOLO 标注，归入页眉/页脚
    if cname in ("fallback_line", "fallback", ""):
        if top < page_height * 0.08:
            return ("header", "page_header", "header", False)
        if bottom > page_height * 0.92:
            return ("footer", "page_footer", "footer", False)

    # plain text 及未命中的默认正文
    low = text.strip().lower()
    if re.match(r"^(abstract|summary)\b[:.\s-]?", low) and len(text.strip()) > 30:
        return ("abstract", "text", "abstract", True)
    return ("paragraph", "text", None, True)


class UnsupportedDocumentError(ValueError):
    pass


def check_text_layer(document) -> list[int]:
    import pymupdf

    if document.needs_pass:
        raise UnsupportedDocumentError("这份 PDF 有密码保护，请先解锁后再解析。")

    scanned_pages = []
    has_text = False
    for page in document:
        words = page.get_text("words")
        letters = sum(c.isalpha() for word in words for c in word[4])
        if letters < 20 and any(
            (page.rect & pymupdf.Rect(image["bbox"])).get_area() >= 0.7 * page.rect.get_area()
            for image in page.get_image_info()
        ):
            scanned_pages.append(page.number + 1)
        elif letters or len(words) > 4:
            has_text = True

    if not has_text:
        raise UnsupportedDocumentError("这份 PDF 没有可用的文字层。扫描版或纯图片 PDF 请在设置中改用 MinerU 或 PaddleOCR。")
    return scanned_pages


def manuscript_line_numbers(source_page):
    margins = {}
    for word in source_page.get_text("words"):
        if word[2] < source_page.rect.width * 0.08 and re.fullmatch(r"\d{1,4}", word[4]):
            margins.setdefault(round(word[2]), []).append(word)
    line_numbers = []
    for words in margins.values():
        values = [int(word[4]) for word in sorted(words, key=lambda word: word[1])]
        if len(values) >= 3 and all(b - a == 5 for a, b in zip(values, values[1:])):
            line_numbers.extend(words)
    return line_numbers


def strip_margin_line_numbers(blocks, source_page):
    line_numbers = manuscript_line_numbers(source_page)
    for block in blocks:
        if block["role"] not in ("paragraph", "heading", "abstract", "caption"):
            continue
        left, top, _, bottom = block["bbox"]
        context = block.get("contextText", block["text"])
        request = block.get("requestText", block.get("nativeText", block["text"]))
        for x0, y0, _, y1, number, *_ in line_numbers:
            if abs(x0 - left) > 3 or not top - 3 <= (y0 + y1) / 2 <= bottom + 3:
                continue
            token = rf"(?<!\S){number}(?!\S)"
            if len(re.findall(token, context)) != 1:
                continue
            context = re.sub(token, "", context).strip()
            block["contextText"] = context
            if len(re.findall(token, request)) == 1:
                request = re.sub(token, "", request).strip()
                block["requestText"] = request


def context_blocks(blocks: list[dict[str, Any]], source_page):
    import pymupdf

    def repair(block):
        text = block.get("contextText", block.get("text", ""))
        if block["role"] not in ("paragraph", "heading", "abstract", "caption") or not text:
            return block
        bounds = pymupdf.Rect(block["bbox"])
        native = source_page.get_textbox(bounds + (-1, -3, 1, 3)).strip()
        if native and "".join(native.split()) == "".join(text.split()):
            text = " ".join(native.split())
        return {**block, "text": text}

    index = 0
    while index < len(blocks):
        first = repair(blocks[index])
        index += 1
        if first.get("fragmentOf"):
            continue
        if (index < len(blocks) and not blocks[index].get("fragmentOf") and first["role"] == blocks[index]["role"]
                and first["role"] in ("paragraph", "caption") and first["text"]):
            second = repair(blocks[index])
            left, right = sorted((first, second), key=lambda block: block["bbox"][0])
            a, b = (pymupdf.Rect(block["bbox"]) for block in (left, right))
            overlap = min(a.y1, b.y1) - max(a.y0, b.y0)
            if overlap >= 0.8 * min(a.height, b.height) and -1 <= b.x0 - a.x1 <= 4:
                native = source_page.get_textbox((a | b) + (-2, -4, 2, 4)).strip()
                joined = "".join((left["text"] + right["text"]).split())
                if "".join(native.split()) == joined:
                    yield {**first, "text": " ".join(native.split())}
                    index += 1
                    continue
        yield first


def repair_pdf_ligatures(block, source_page):
    import pymupdf

    text = block["text"]
    if "(cid:" not in text:
        return
    clip = pymupdf.Rect(block["bbox"]) + (-2, -3, 2, 3)
    forms = defaultdict(set)
    for word in (word[4].strip(".,;:!?()[]") for word in source_page.get_text("words", clip=clip)):
        match = re.fullmatch(r"([A-Za-z]*)([\ufb00-\ufb06])([A-Za-z]*)", word)
        if match:
            before, ligature, after = match.groups()
            forms[before, after].add(unicodedata.normalize("NFKC", ligature))

    verified = {}

    def restore(pattern, original, collect=False):
        def replacement(match):
            before, after = match[1], match[2]
            if collect:
                candidates = forms.get((before, after), set())
                if len(before + after) >= 2 and len(candidates) == 1:
                    verified[before, after] = next(iter(candidates))
            ligature = verified.get((before, after))
            return before + ligature + after if ligature else match[0]
        return re.sub(pattern, replacement, original)

    corrected = restore(r"(?<![A-Za-z])([A-Za-z]*)\(cid:\d+\)([A-Za-z]*)(?![A-Za-z])", text, collect=True)
    if corrected == text:
        return
    block["contextText"] = corrected
    protected = block.get("nativeText")
    if protected:
        block["requestText"] = restore(r"(?<![A-Za-z])([A-Za-z]*)\[v\d+\]([A-Za-z]*)(?![A-Za-z])", protected)
    else:
        block["requestText"] = corrected


def repair_pdf_spacing(block, source_page):
    if block.get("nativeText") or not block["translatable"]:
        return
    current = block.get("requestText", block["text"])
    if not re.search(r"[A-Za-z]{8,}|\s{2,}", current):
        return
    x0, y0, x1, y1 = block["bbox"]
    native = " ".join(source_page.get_textbox((x0 - 2, y0 - 3, x1 + 2, y1 + 3)).split())
    if native and native != current and paragraph_match_key(native) == paragraph_match_key(current):
        block["requestText"] = block["contextText"] = unicodedata.normalize("NFKC", native)


def attach_inline_fragments(blocks, source_page):
    import pymupdf

    prose_roles = {"paragraph", "heading", "caption"}
    fragments = [block for block in blocks if block["role"] in prose_roles
                 and re.fullmatch(r"[A-Za-z]", block["text"]) and len(block.get("lines", [])) == 1]
    if not fragments:
        return
    words = source_page.get_text("words")
    prose = [block for block in blocks if block["role"] in prose_roles and len(block["text"]) > 20 and block.get("lines")]
    for fragment in fragments:
        letter = fragment["text"]
        region = pymupdf.Rect(fragment["bbox"])
        candidates = []
        for block in prose:
            for prepend, line in ((True, block["lines"][0]), (False, block["lines"][-1])):
                bounds = pymupdf.Rect(line["bbox"])
                edge = bounds.x0 if prepend else bounds.x1
                if (bounds & region).height < region.height * .6 or abs((region.x1 if prepend else region.x0) - edge) > 12:
                    continue
                edge_word = re.search(r"^[A-Za-z]+" if prepend else r"[A-Za-z]+$", block["text"])
                if not edge_word:
                    continue
                partial = edge_word[0]
                whole = letter + partial if prepend else partial + letter
                if any(word[4] == whole and (pymupdf.Rect(word[:4]) & region).get_area() > 0 for word in words):
                    candidates.append((block, prepend, partial))
        if len(candidates) != 1:
            continue
        block, prepend, partial = candidates[0]
        request = block.get("requestText", block.get("nativeText", block["text"]))
        if not (request.startswith(partial) if prepend else request.endswith(partial)):
            continue
        join = (lambda text: letter + text) if prepend else (lambda text: text + letter)
        block["requestText"] = join(request)
        block["contextText"] = join(block.get("contextText", block["text"]))
        fragment["fragmentOf"] = block["id"]


def is_overlapping_caption_lead(lead, tail):
    if not re.match(r"^(?:fig(?:ure)?\.?\s*\d+|图\s*\d+)", lead["text"], re.I):
        return False
    x0, y0, _, y1 = lead["bbox"]
    x2, y2, _, y3 = tail["bbox"]
    return (abs(x0 - x2) <= 2 and abs(y0 - y2) <= 2 and (y1 - y0) < (y3 - y2) / 2
            and containment_ratio(lead["bbox"], tail["bbox"]) >= .95)


def attach_caption_fragments(blocks, source_page):
    import pymupdf

    captions = [block for block in blocks if block["role"] == "caption" and not block.get("fragmentOf")]
    for lead in captions:
        if lead.get("nativeText"):
            continue
        prefix = lead.get("requestText", lead["text"])
        ending = re.search(r"[A-Za-z]{3,}$", prefix)
        if not ending:
            continue
        for tail in captions:
            if not is_overlapping_caption_lead(lead, tail):
                continue
            request = tail.get("requestText", tail.get("nativeText", tail["text"]))
            context = tail.get("contextText", tail["text"])
            beginning = re.match(r"[a-z]{2,}\b", request)
            if not beginning or not context.startswith(beginning[0]):
                continue
            region = pymupdf.Rect(lead["bbox"]) + (-2, -2, 16, 2)
            if not any(word[4] == ending[0] + beginning[0] for word in source_page.get_text("words", clip=region)):
                continue
            tail["requestText"] = prefix + request
            tail["contextText"] = lead.get("contextText", lead["text"]) + context
            lead["fragmentOf"] = tail["id"]
            break

    for caption in captions:
        if (caption.get("semanticRole") != "table_caption" or caption.get("nativeText")
                or len(caption.get("lines", [])) != 1 or re.match(r"^table\b", caption["text"], re.I)):
            continue
        box = pymupdf.Rect(caption["bbox"])
        neighbours = []
        for block in blocks:
            if (block["role"] != "paragraph" or block.get("fragmentOf") or block.get("nativeText")
                    or len(block.get("lines", [])) != 1 or not re.fullmatch(r"[A-Za-z]{2,12}[.!?]?", block["text"])):
                continue
            region = pymupdf.Rect(block["bbox"])
            if (min(box.y1, region.y1) - max(box.y0, region.y0) >= region.height * .6
                    and min(abs(box.x0 - region.x1), abs(box.x1 - region.x0)) < 2):
                neighbours.append(block)
        if not neighbours:
            continue
        ordered = sorted([caption, *neighbours], key=lambda block: block["bbox"][0])
        bounds = pymupdf.Rect(ordered[0]["bbox"]) | box | pymupdf.Rect(ordered[-1]["bbox"])
        native = normalize_whitespace(source_page.get_text(clip=bounds + (-2, -4, 2, 4)))
        joined = "".join(block["text"] for block in ordered)
        if not re.match(r"^table\s+(?:[ivxlcdm]+|\d+)\b", native, re.I) or paragraph_match_key(native) != paragraph_match_key(joined):
            continue
        caption["requestText"] = caption["contextText"] = native
        for block in neighbours:
            block["fragmentOf"] = caption["id"]


def attach_equation_numbers(blocks, source_page):
    import pymupdf

    number_pattern = r"\([A-Za-z]?\d+(?:[.-]\d+)*\)"
    words = [word for word in source_page.get_text("words") if re.fullmatch(number_pattern, word[4])]
    formulas = sorted((block for block in blocks if block["role"] == "formula"), key=lambda block: block["bbox"][1])
    for formula in formulas:
        x0, y0, x1, y1 = formula["bbox"]
        matches = [word for word in words if x1 + 8 < word[0] < x0 + source_page.rect.width * 0.86
                   and y0 - 3 <= (word[1] + word[3]) / 2 <= y1 + 3]
        if matches:
            number = min(matches, key=lambda word: abs(word[1] - y0))
            formula["equationNumber"] = number[4][1:-1].upper()
            words.remove(number)
    if not words:
        return
    lines = [(line["bbox"], "".join(span["text"] for span in line["spans"]).strip())
             for block in source_page.get_text("dict", flags=pymupdf.TEXTFLAGS_DICT & ~pymupdf.TEXT_PRESERVE_IMAGES)["blocks"]
             for line in block.get("lines", [])]
    for x0, y0, x1, y1, number, *_ in words:
        if not any(text == number and abs(box[0] - x0) < 2 and abs(box[1] - y0) < 2 for box, text in lines):
            continue
        same_row = [(box, text) for box, text in lines if box[2] + 35 < x0
                    and min(y1, box[3]) - max(y0, box[1]) >= 0.45 * (y1 - y0)]
        if len(same_row) == 1 and re.search(r"[=≤≥≈∑∫]", same_row[0][1]):
            box = same_row[0][0]
            yield list(box), number[1:-1].upper()


def attach_table_geometry(blocks, source_page):
    captions = [block for block in blocks if block["type"] == "table_caption"]
    if not captions:
        return {}
    def contains_point(rect, x, y):
        return rect[0] <= x <= rect[2] and rect[1] <= y <= rect[3]

    def center(box):
        return (box[0] + box[2]) / 2, (box[1] + box[3]) / 2

    # 某些相邻表会被误认成一张。矩形包含表题时不使用该网格。
    tables = [table for table in source_page.find_tables(strategy="lines_strict").tables
              if not any(contains_point(table.bbox, *center(caption["bbox"])) for caption in captions)]
    matches = {}
    added = []
    for caption in captions:
        x0, y0, x1, y1 = caption["bbox"]
        nearby = [table for table in tables if table.col_count > 1 and table.row_count > 1
                  and min(x1, table.bbox[2]) > max(x0, table.bbox[0])
                  and max(0, y0 - table.bbox[3], table.bbox[1] - y1) < 64]
        if nearby:
            table = min(nearby, key=lambda item: max(0, y0 - item.bbox[3], item.bbox[1] - y1))
            tables.remove(table)
            caption["referenceBox"] = list(table.bbox)
            rows = table.extract()
            matches[caption["id"]] = rows
            cells_in_bounds = [block for block in blocks if block.get("text")
                               and contains_point(table.bbox, *center(block["bbox"]))]
            for row_index, (row, values) in enumerate(zip(table.rows, rows), 1):
                for column, (cell, value) in enumerate(zip(row.cells, values), 1):
                    text = " ".join((value or "").split())
                    if not cell or not text:
                        continue
                    position = [caption["id"], row_index, column]
                    for block in cells_in_bounds:
                        if block["role"] == "table_text" and contains_point(cell, *center(block["bbox"])):
                            block["tablePosition"] = position
                    if cells_in_bounds:
                        continue
                    order = caption["order"] + (row_index * table.col_count + column) / (table.row_count * table.col_count + table.col_count + 1)
                    added.append({"id": f"{caption['id']}-r{row_index}-c{column}", "role": "table_text",
                                  "type": "text", "semanticRole": "table_text", "sourceLabel": "table",
                                  "translatable": any(char.isalpha() for char in text), "bbox": list(cell),
                                  "order": order, "sequence": order, "text": text, "tablePosition": position})
    if added:
        blocks.extend(added)
        blocks.sort(key=lambda block: block["order"])
    return matches


def markdown_table(rows):
    def row_line(row):
        cells = [" ".join(str(cell or "").split()).replace("|", "&#124;") for cell in row]
        return "| " + " | ".join(cells) + " |"
    return "\n".join([row_line(rows[0]), row_line(["---"] * len(rows[0])),
                       *(row_line(row) for row in rows[1:])])


def build_synthetic_markdown(pages_data: list[dict[str, Any]], scanned_pages: list[int], source) -> str:
    lines: list[str] = []
    for page in pages_data:
        start = len(lines)
        source_page = source[page["pageIdx"]]
        tables = attach_table_geometry(page["blocks"], source_page)
        table_boxes = [block["referenceBox"] for block in page["blocks"] if block["id"] in tables]
        for block in context_blocks(page["blocks"], source_page):
            role = block.get("role")
            if role in ("header", "footer", "aside"):
                continue
            text = str(block.get("text") or "").strip()
            asset = str(block.get("asset") or "").strip()
            if role == "heading" and text:
                lines.append(f"## {text}")
            elif role == "figure":
                if asset:
                    lines.append(f"![{Path(asset).stem}]({asset})")
            elif role == "formula":
                if asset:
                    number = block.get("equationNumber")
                    label = f"式({number})" if number else Path(asset).stem
                    lines.append(f"![{label}]({asset})")
                elif text:
                    lines.append(f"$${text}$$")
            elif role == "caption" and text:
                lines.append(f"*{text}*")
                if block["id"] in tables:
                    lines.append(markdown_table(tables[block["id"]]))
            elif role == "table_text" and text:
                bbox = block["bbox"]
                x, y = (bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2
                if not any(box[0] <= x <= box[2] and box[1] <= y <= box[3] for box in table_boxes):
                    lines.append(text)
            elif text:
                lines.append(text)
        number = page["pageNumber"]
        if number in scanned_pages:
            lines.insert(start, f"【第 {number} 页，扫描页的正文未完整提取】")
        elif len(lines) > start:
            lines.insert(start, f"【第 {number} 页】")
    return "\n\n".join(lines).strip()


def layout_key(pdf, onnx):
    import hashlib

    with pdf.open("rb") as source:
        return [hashlib.file_digest(source, "sha256").hexdigest(), package_version("babeldoc"),
                onnx.name, onnx.stat().st_size]


def save_page_layouts(path, pdf, onnx, docs):
    # 段落合并会修改版面框，在此之前保留检测结果和补充行框。
    pages = {page.page_number: [[r.id, r.class_name, r.conf, r.box.x, r.box.y, r.box.x2, r.box.y2]
                                for r in page.page_layout] for page in docs.page}
    try:
        atomic_write_text(path, json.dumps({"key": layout_key(pdf, onnx), "pages": pages}))
    except OSError:
        pass


def load_page_layouts(path, pdf, onnx):
    from babeldoc.format.pdf.document_il.il_version_1 import Box, PageLayout

    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if data["key"] == layout_key(pdf, onnx):
            return {int(i): [PageLayout(id=n, class_name=name, conf=conf, box=Box(*box))
                             for n, name, conf, *box in rows] for i, rows in data["pages"].items()}
    except (OSError, KeyError, TypeError, ValueError):
        return None


def run_parse(
    input_pdf: Path,
    output_dir: Path,
    assets_dir: Path,
    status_file: Path | None = None,
) -> dict[str, Any]:
    if not input_pdf.is_file():
        raise FileNotFoundError(f"输入 PDF 不存在: {input_pdf}")

    write_status(status_file, "init", 0.03, "正在初始化本地解析引擎")
    import pymupdf
    with pymupdf.open(input_pdf) as source:
        scanned_pages = check_text_layer(source)

    onnx_path = configure_offline_env(assets_dir)
    from babeldoc.docvision.doclayout import OnnxModel
    from babeldoc.format.pdf import high_level, parse_shared
    from babeldoc.format.pdf.translation_config import TranslationConfig
    from babeldoc.format.pdf.new_parser import native_parse
    from babeldoc.format.pdf.document_il.midend.layout_parser import LayoutParser
    from babeldoc.format.pdf.document_il.midend.paragraph_finder import ParagraphFinder
    from babeldoc.format.pdf.document_il.midend.styles_and_formulas import StylesAndFormulas
    from babeldoc.format.pdf.document_il.midend.il_translator import ILTranslator
    from babeldoc.progress_monitor import ProgressMonitor

    output_dir.mkdir(parents=True, exist_ok=True)
    images_dir = output_dir / "images"
    images_dir.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(prefix="litmtrans-babeldoc-") as tmp_dir:
        write_status(status_file, "prepare", 0.10, "正在加载版面模型与预处理 PDF")
        doc_layout_model = OnnxModel(str(onnx_path))

        monitor = ProgressMonitor(high_level.TRANSLATE_STAGES)
        cfg = TranslationConfig(
            translator=None,
            input_file=str(input_pdf),
            lang_in="",
            lang_out="",
            doc_layout_model=doc_layout_model,
            working_dir=tmp_dir,
            use_rich_pbar=False,
            progress_monitor=monitor,
            auto_extract_glossary=False,
            skip_translation=True,
            skip_scanned_detection=True,
            table_model=None,
        )

        doc_pdf, temp_pdf_path = parse_shared.prepare_pdf_for_parse(input_pdf, cfg)
        try:
            total_pages = len(doc_pdf)
            write_status(
                status_file,
                "extract_ir",
                0.22,
                f"正在提取 PDF 字形与版面结构（共 {total_pages} 页）",
                current_page=0,
                total_pages=total_pages,
            )
            docs = native_parse.parse_prepared_pdf_with_new_parser_to_legacy_ir(
                temp_pdf_path, config=cfg, doc_pdf=doc_pdf
            )

            write_status(
                status_file,
                "layout_detect",
                0.42,
                "正在运行 DocLayout-YOLO 版面识别",
                total_pages=total_pages,
            )
            LayoutParser(cfg).process(docs, doc_pdf)
            save_page_layouts(output_dir / "parser-source/babeldoc/page-layouts.json", input_pdf, onnx_path, docs)

            write_status(
                status_file,
                "paragraph_find",
                0.62,
                "正在重组段落与版块层级",
                total_pages=total_pages,
            )
            ParagraphFinder(cfg).process(docs)
            # 样式和公式处理会把物理行改写为字符组合。先保留原始行框，正文仍取处理后的完整段落。
            source_lines = {}
            for index, page in enumerate(docs.page):
                width, height = page_dimensions(page, doc_pdf[int(getattr(page, "page_number", index))])
                for paragraph in page.pdf_paragraph or []:
                    source_lines[id(paragraph)] = extract_paragraph_lines(paragraph, width, height)

            write_status(
                status_file,
                "styles_formulas",
                0.78,
                "正在分析字体样式与公式边界",
                total_pages=total_pages,
            )
            StylesAndFormulas(cfg).process(docs)
            translation_input = ILTranslator(CachedTranslator(), cfg)

            write_status(
                status_file,
                "export_assets",
                0.88,
                "正在裁剪图表与生成结构化结果",
                total_pages=total_pages,
            )

            pages_output: list[dict[str, Any]] = []
            image_map: dict[str, dict[str, Any]] = {}
            asset_map: dict[str, str] = {}

            for il_page in getattr(docs, "page", None) or []:
                page_idx = int(getattr(il_page, "page_number", len(pages_output)))
                fitz_page = doc_pdf[page_idx]
                page_w, page_h = page_dimensions(il_page, fitz_page)

                page_num = page_idx + 1
                layouts_by_id: dict[Any, dict[str, Any]] = {}
                layout_list: list[dict[str, Any]] = []
                for idx, lo in enumerate(getattr(il_page, "page_layout", None) or []):
                    lo_id = getattr(lo, "id", idx)
                    cname = str(getattr(lo, "class_name", "") or "").strip()
                    lbbox = il_box_to_top_left(lo.box, page_w, page_h)
                    entry = {
                        "id": lo_id,
                        "className": cname,
                        "bbox": lbbox,
                        "conf": round(float(getattr(lo, "conf", 1.0) or 1.0), 4),
                    }
                    layouts_by_id[lo_id] = entry
                    layout_list.append(entry)

                blocks: list[dict[str, Any]] = []
                fig_counter = 0
                eq_counter = 0
                consumed_formula_layout_ids: set[Any] = set()

                # 1. 先按 YOLO page_layout 导出图片 (figure) 与独立公式 (isolate_formula)
                native_text = None
                raster_boxes = []
                for lo in layout_list:
                    cname = lo["className"].lower()
                    if cname == "figure":
                        fig_counter += 1
                        rel_asset = f"images/p{page_num:03d}-fig-{fig_counter:03d}.png"
                        out_img = output_dir / rel_asset
                        pix = crop_region_png(fitz_page, lo["bbox"], out_img, dpi=300)
                        if pix:
                            if native_text is None:
                                import pymupdf
                                words = fitz_page.get_text("dict", flags=pymupdf.TEXTFLAGS_DICT & ~pymupdf.TEXT_PRESERVE_IMAGES)
                                native_text = [line for block in words["blocks"] for line in block.get("lines", [])]
                                raster_boxes = [pymupdf.Rect(image["bbox"]) for image in fitz_page.get_image_info()]
                            labels = native_figure_labels(fitz_page, lo["bbox"], pix, 300, native_text, raster_boxes)
                            asset_map[rel_asset] = rel_asset
                            image_map[rel_asset] = {
                                "pageNumber": page_num,
                                "bbox": lo["bbox"],
                                "kind": "figure",
                            }
                            blocks.append({
                                "id": f"p{page_num:03d}-b{len(blocks) + 1:04d}",
                                "role": "figure",
                                "type": "image",
                                "translatable": False,
                                "bbox": lo["bbox"],
                                "text": "",
                                "tex": "",
                                "asset": rel_asset,
                                "sourceLabel": "figure",
                                "figureLabels": labels,
                                "renderOrder": None,
                            })
                    elif cname == "isolate_formula":
                        eq_counter += 1
                        consumed_formula_layout_ids.add(lo["id"])
                        rel_asset = f"images/p{page_num:03d}-eq-{eq_counter:03d}.png"
                        out_img = output_dir / rel_asset
                        if crop_region_png(fitz_page, lo["bbox"], out_img, dpi=250):
                            asset_map[rel_asset] = rel_asset
                            image_map[rel_asset] = {
                                "pageNumber": page_num,
                                "bbox": lo["bbox"],
                                "kind": "isolate_formula",
                            }
                            blocks.append({
                                "id": f"p{page_num:03d}-b{len(blocks) + 1:04d}",
                                "role": "formula",
                                "type": "interline_equation",
                                "translatable": False,
                                "bbox": lo["bbox"],
                                "text": "",
                                "tex": "",
                                "asset": rel_asset,
                                "sourceLabel": "isolate_formula",
                                "renderOrder": None,
                            })

                non_fallback_layouts = [
                    lo for lo in layout_list
                    if lo["className"].lower() not in ("", "fallback_line", "fallback")
                ]

                # 2. 处理 ParagraphFinder 得到的段落（重映射 fallback_line 所属版块，跳过 figure/formula 内部杂散标注）
                for p in getattr(il_page, "pdf_paragraph", None) or []:
                    if not getattr(p, "box", None):
                        continue
                    pbbox = il_box_to_top_left(p.box, page_w, page_h)
                    lo_id = getattr(p, "layout_id", None)
                    lo_entry = layouts_by_id.get(lo_id)
                    label = str(
                        getattr(p, "layout_label", None)
                        or (lo_entry["className"] if lo_entry else "")
                        or ""
                    ).strip().lower()

                    if label in ("", "fallback_line", "fallback") and non_fallback_layouts:
                        best_ratio = 0.0
                        best_label = ""
                        for cand in non_fallback_layouts:
                            ratio = containment_ratio(pbbox, cand["bbox"])
                            if ratio > best_ratio and ratio >= 0.45:
                                best_ratio = ratio
                                best_label = cand["className"].lower()
                        if best_label:
                            label = best_label

                    # figure 内部的坐标轴标签/文字已随大图裁剪，不重复翻译以免覆盖图片
                    if label == "figure":
                        continue

                    # 已被 YOLO page_layout 裁剪过的 isolate_formula 不再重复产出正文段落
                    if label == "isolate_formula":
                        if lo_id in consumed_formula_layout_ids:
                            continue
                        # 极少数 ParagraphFinder 单独重标出的 isolate_formula 且没有对应 page_layout
                        if any(iou_rect(pbbox, lo["bbox"]) >= 0.35 or containment_ratio(pbbox, lo["bbox"]) >= 0.6 for lo in layout_list if lo["className"].lower() == "isolate_formula"):
                            continue
                        eq_counter += 1
                        rel_asset = f"images/p{page_num:03d}-eq-{eq_counter:03d}.png"
                        out_img = output_dir / rel_asset
                        if crop_region_png(fitz_page, pbbox, out_img, dpi=250):
                            asset_map[rel_asset] = rel_asset
                            image_map[rel_asset] = {
                                "pageNumber": page_num,
                                "bbox": pbbox,
                                "kind": "isolate_formula",
                            }
                            blocks.append({
                                "id": f"p{page_num:03d}-b{len(blocks) + 1:04d}",
                                "role": "formula",
                                "type": "interline_equation",
                                "translatable": False,
                                "bbox": pbbox,
                                "text": "",
                                "tex": "",
                                "asset": rel_asset,
                                "sourceLabel": "isolate_formula",
                                "renderOrder": getattr(p, "render_order", None),
                            })
                        continue

                    style_info = extract_paragraph_style(p)
                    render_order = getattr(p, "render_order", None)

                    if label == "table":
                        cell_blocks = split_table_paragraph_cells(p, page_w, page_h)
                        for cb in cell_blocks:
                            _, _, _, cell_trans = classify_layout_role("table", cb["bbox"], page_h, cb["text"])
                            blocks.append({
                                "id": f"p{page_num:03d}-b{len(blocks) + 1:04d}",
                                "role": "table_text",
                                "semanticRole": "table_text",
                                "type": "text",
                                "translatable": cell_trans,
                                "bbox": cb["bbox"],
                                "text": cb["text"],
                                "lines": cb["lines"],
                                "sourceLabel": "table",
                                "renderOrder": render_order,
                                **({"style": style_info} if style_info else {}),
                            })
                        continue

                    text = extract_paragraph_text(p)
                    if not text:
                        continue

                    role, btype, sem_role, translatable = classify_layout_role(label, pbbox, page_h, text)
                    lines = source_lines.get(id(p)) or extract_paragraph_lines(p, page_w, page_h)
                    block_entry: dict[str, Any] = {
                        "id": f"p{page_num:03d}-b{len(blocks) + 1:04d}",
                        "role": role,
                        "type": btype,
                        "translatable": translatable,
                        "bbox": pbbox,
                        "text": text,
                        "sourceLabel": label or "plain text",
                        "renderOrder": render_order,
                    }
                    if sem_role:
                        block_entry["semanticRole"] = sem_role
                    if translatable and any(comp.pdf_formula for comp in p.pdf_paragraph_composition):
                        prepared = translation_input.get_translate_input(p, disable_rich_text_translate=True)
                        if prepared and prepared.placeholders:
                            block_entry["nativeText"] = prepared.unicode
                            hints = {key: value for key, value in (prepared.get_placeholders_hint() or {}).items()
                                     if value and not re.search(r"\(cid:|\ufffd", value)}
                            if hints:
                                block_entry["placeholderHints"] = hints
                    if lines:
                        block_entry["lines"] = lines
                    if style_info:
                        block_entry["style"] = style_info
                    repair_pdf_ligatures(block_entry, fitz_page)
                    repair_pdf_spacing(block_entry, fitz_page)
                    blocks.append(block_entry)

                for bbox, number in list(attach_equation_numbers(blocks, fitz_page)):
                    eq_counter += 1
                    rel_asset = f"images/p{page_num:03d}-eq-{eq_counter:03d}.png"
                    if crop_region_png(fitz_page, bbox, output_dir / rel_asset, dpi=250):
                        asset_map[rel_asset] = rel_asset
                        image_map[rel_asset] = {"pageNumber": page_num, "bbox": bbox, "kind": "isolate_formula"}
                        blocks.append({
                            "role": "formula", "type": "interline_equation", "translatable": False,
                            "bbox": bbox, "text": "", "asset": rel_asset,
                            "equationNumber": number, "sourceLabel": "isolate_formula",
                        })
                ordered_blocks = sort_reading_order(blocks, page_w)
                for idx, blk in enumerate(ordered_blocks):
                    blk["order"] = idx
                    blk["sequence"] = idx
                    blk["id"] = f"p{page_num:03d}-b{idx + 1:04d}"
                attach_inline_fragments(ordered_blocks, fitz_page)
                attach_caption_fragments(ordered_blocks, fitz_page)
                strip_margin_line_numbers(ordered_blocks, fitz_page)

                pages_output.append({
                    "pageIdx": page_idx,
                    "pageNumber": page_num,
                    "width": round(page_w, 2),
                    "height": round(page_h, 2),
                    "page_size": [round(page_w, 2), round(page_h, 2)],
                    "unit": "pt",
                    "blocks": ordered_blocks,
                })
        finally:
            try:
                doc_pdf.close()
            except Exception:
                pass

    if not any(block.get("text") and block["role"] not in ("header", "footer", "aside")
               for page in pages_output for block in page["blocks"]):
        raise UnsupportedDocumentError("BabelDoc 未提取到可用正文。请在设置中改用 MinerU 或 PaddleOCR。")
    with pymupdf.open(input_pdf) as source:
        synthetic_md = build_synthetic_markdown(pages_output, scanned_pages, source)
    babeldoc_version = package_version("babeldoc")
    model_name = f"babeldoc-{babeldoc_version}-doclayout-yolo"
    raw_result = {
        "schema": "litmtrans-babeldoc-raw-v1",
        "provider": "babeldoc",
        "model": model_name,
        "babeldocVersion": babeldoc_version,
        "layoutModel": "doclayout_yolo_docstructbench_imgsz1024",
        "capabilities": {
            "supportsStreamReader": False,
            "supportsTableHTML": False,
            "supportsTableTranslation": True,
            "supportsImageTranslation": True,
            "supportsFormulaTeX": False,
        },
        "source": {
            "fileName": input_pdf.name,
            "pageCount": len(pages_output),
        },
        "pages": pages_output,
        "scannedPages": scanned_pages,
        "imageCount": len(image_map),
    }

    parsed_doc = {
        "schema": "litmtrans-document-v1",
        "version": 1,
        "provider": "babeldoc",
        "model": model_name,
        "source": raw_result["source"],
        "meta": {
            "parseProvider": "babeldoc",
            "model": model_name,
            "babeldocVersion": babeldoc_version,
            "layoutModel": "doclayout_yolo_docstructbench_imgsz1024",
            "capabilities": raw_result["capabilities"],
        },
        "pages": pages_output,
    }

    atomic_write_json(output_dir / "babeldoc-result.json", raw_result)
    atomic_write_json(output_dir / "parsed-document.v1.json", parsed_doc)
    atomic_write_json(output_dir / "image-map.json", image_map)
    atomic_write_json(output_dir / "asset-map.json", asset_map)
    atomic_write_text(output_dir / "full.cleaned.md", synthetic_md)

    write_status(
        status_file,
        "done",
        1.0,
        f"解析完成，共 {len(pages_output)} 页",
        current_page=len(pages_output),
        total_pages=len(pages_output),
    )
    return {
        "ok": True,
        "pageCount": len(pages_output),
        "blockCount": sum(len(p["blocks"]) for p in pages_output),
        "imageCount": len(image_map),
        "outputDir": str(output_dir),
    }


def restore_formula_placeholders(text: str, expected: set[str]) -> str:
    missing = expected.difference(re.findall(r"\[v[0-9]+\]", text))
    if not missing:
        return text

    def restore(match: re.Match) -> str:
        digits = "".join(str(unicodedata.decimal(digit)) for digit in match[1])
        token = f"[v{digits}]"
        if token in missing:
            missing.remove(token)
            return token
        return match[0]

    return re.sub(r"[\[［【]\s*[vVｖＶвВνΝ]\s*(\d+)\s*[\]］】]", restore, text)


def restore_linked_formulas(source: str, translation: str) -> str:
    tokens = list(re.finditer(r"\[v\d+\]", source))
    for previous, current in zip(tokens, tokens[1:]):
        anchor, missing = previous[0], current[0]
        gap = source[previous.end():current.start()]
        # 只恢复与前一个公式连续的原文符号，例如 Hesx[v1];Cxcr[v2]。
        if missing in translation or translation.count(anchor) != 1 or not re.fullmatch(
            r"(?:\s*[;,/&+−–-]\s*|\s*(?:and|or)\s+)[A-Z][A-Za-z0-9_-]{0,11}", gap
        ):
            continue
        end = translation.index(anchor) + len(anchor)
        if translation.startswith(gap, end):
            end += len(gap)
            gap = ""
        translation = translation[:end] + gap + missing + translation[end:]
    return translation


def paragraph_match_key(text: str) -> str:
    return re.sub(r"\s+", "", unicodedata.normalize("NFKC", text)).replace("\u00ad", "")

def has_readable_translation(text: str) -> bool:
    prose = re.sub(r"[\[［【]\s*[vVｖＶвВνΝ]\s*\d+\s*[\]］】]", "", text)
    return any(char.isalnum() for char in prose)



def paragraph_max_render_order(paragraph):
    orders = []
    if getattr(paragraph, "render_order", None) is not None:
        orders.append(paragraph.render_order)
    for comp in paragraph.pdf_paragraph_composition or []:
        if comp.pdf_line:
            orders.extend(
                ch.render_order for ch in (comp.pdf_line.pdf_character or [])
                if getattr(ch, "render_order", None) is not None
            )
        if comp.pdf_same_style_characters:
            orders.extend(
                ch.render_order for ch in (comp.pdf_same_style_characters.pdf_character or [])
                if getattr(ch, "render_order", None) is not None
            )
        if comp.pdf_character and getattr(comp.pdf_character, "render_order", None) is not None:
            orders.append(comp.pdf_character.render_order)
        if comp.pdf_formula:
            for item in (
                *(comp.pdf_formula.pdf_character or []),
                *(comp.pdf_formula.pdf_curve or []),
                *(comp.pdf_formula.pdf_form or []),
            ):
                if getattr(item, "render_order", None) is not None:
                    orders.append(item.render_order)
    return max(orders) if orders else None


def sync_paragraph_render_order(paragraph, max_order):
    if max_order is None:
        return
    paragraph.render_order = max_order
    for comp in paragraph.pdf_paragraph_composition or []:
        if comp.pdf_formula:
            for item in (*(comp.pdf_formula.pdf_curve or []), *(comp.pdf_formula.pdf_form or [])):
                if getattr(item, "render_order", None) is not None and item.render_order < max_order:
                    item.render_order = max_order


def is_pure_white_stroke_curve(curve):
    passthrough = bool(getattr(curve, "passthrough_paint", False))
    if not passthrough and (not getattr(curve, "stroke_path", False) or getattr(curve, "fill_background", False)):
        return False, 0.0
    inst = str(getattr(getattr(curve, "graphic_state", None), "passthrough_per_char_instruction", None) or "")
    if not inst:
        return False, 0.0
    if passthrough:
        if not re.search(r"(?:^|\s)[Ss](?:\s|$)", inst):
            return False, 0.0
        if re.search(r"(?:^|\s)(?:f|F|f\*|B|B\*|b|b\*|Do|sh)(?:\s|$)", inst):
            return False, 0.0
    color_ops = list(re.finditer(
        r"(?:(?P<g>[0-9.]+)\s+G|(?P<r>[0-9.]+)\s+(?P<gg>[0-9.]+)\s+(?P<b>[0-9.]+)\s+RG|(?P<c>[0-9.]+)\s+(?P<m>[0-9.]+)\s+(?P<y>[0-9.]+)\s+(?P<k>[0-9.]+)\s+K)(?=\s|$)",
        inst,
    ))
    if not color_ops:
        return False, 0.0
    last = color_ops[-1]
    if last.group("g") is not None:
        is_white = float(last.group("g")) >= 0.98
    elif last.group("r") is not None:
        is_white = float(last.group("r")) >= 0.98 and float(last.group("gg")) >= 0.98 and float(last.group("b")) >= 0.98
    else:
        is_white = max(float(last.group("c")), float(last.group("m")), float(last.group("y")), float(last.group("k"))) <= 0.02
    if not is_white:
        return False, 0.0
    widths = re.findall(r"([0-9.]+)\s+w(?=\s|$)", inst)
    line_width = float(widths[-1]) if widths else 0.0
    ctm = getattr(curve, "ctm", None)
    if ctm and len(ctm) == 6:
        try:
            scale = max(math.hypot(float(ctm[0]), float(ctm[1])), math.hypot(float(ctm[2]), float(ctm[3])))
            if math.isfinite(scale) and scale > 0:
                line_width *= scale
        except (TypeError, ValueError):
            pass
    return True, line_width


def lower_occluding_white_strokes(page, translated_paragraphs):
    # 出版商校样常在段落间插入宽白描边盖住旧词；将其层序压到相交已译段落之下，避免跨行削切上方中文。
    if not translated_paragraphs or not getattr(page, "pdf_curve", None):
        return 0
    targets = []
    for paragraph in translated_paragraphs:
        order = getattr(paragraph, "render_order", None)
        box = getattr(paragraph, "box", None)
        if order is None or box is None:
            continue
        targets.append((getattr(paragraph, "xobj_id", None), order, float(box.x), float(box.y) - 5.0, float(box.x2), float(box.y2) + 2.0))
    if not targets:
        return 0
    adjusted = 0
    for curve in page.pdf_curve:
        curve_order = getattr(curve, "render_order", None)
        box = getattr(curve, "box", None)
        if curve_order is None or box is None:
            continue
        is_white, line_width = is_pure_white_stroke_curve(curve)
        if not is_white:
            continue
        half_w = line_width / 2.0
        cx0, cy0, cx1, cy1 = float(box.x) - half_w, float(box.y) - half_w, float(box.x2) + half_w, float(box.y2) + half_w
        xobj_id = getattr(curve, "xobj_id", None)
        lower_to = None
        for p_xobj, p_order, px0, py0, px1, py1 in targets:
            if p_xobj != xobj_id or curve_order < p_order:
                continue
            if cx1 > px0 and cx0 < px1 and cy1 > py0 and cy0 < py1:
                candidate = p_order - 1
                lower_to = candidate if lower_to is None else min(lower_to, candidate)
        if lower_to is not None:
            curve.render_order = lower_to
            adjusted += 1
    return adjusted


def join_overlapping_caption_fragments(page, captions):
    merged = set()
    for lead, lead_paragraph in captions:
        for tail, tail_paragraph in captions:
            if (id(tail_paragraph) in merged or not re.match(r"^[a-z]{2,}\b", tail["text"])
                or not is_overlapping_caption_lead(lead, tail)):
                continue
            tail_paragraph.unicode = lead_paragraph.unicode + " " + tail_paragraph.unicode
            tail_paragraph.pdf_paragraph_composition = [
                *lead_paragraph.pdf_paragraph_composition, *tail_paragraph.pdf_paragraph_composition
            ]
            combined_order = max(
                (o for o in (getattr(lead_paragraph, "render_order", None), getattr(tail_paragraph, "render_order", None)) if o is not None),
                default=None,
            )
            sync_paragraph_render_order(tail_paragraph, combined_order)
            merged.add(id(lead_paragraph))
            break
    if merged:
        page.pdf_paragraph = [paragraph for paragraph in page.pdf_paragraph if id(paragraph) not in merged]


def join_body_continuations(page, paragraphs, target):
    from copy import copy

    merged = set()
    lead_paragraph = None
    ordered = sorted(paragraphs, key=lambda item: item[0]["order"])
    for (left, first), (right, second) in zip(ordered, ordered[1:]):
        head = lead_paragraph or first
        lead_paragraph = None
        lines, following = left.get("lines") or [], right.get("lines") or []
        if (right["order"] != left["order"] + 1 or not lines or not following
                or first.xobj_id != second.xobj_id or second.first_line_indent
                or not re.match(r"^[a-z]{2,}\b", right["text"])
                or re.search(r"[.!?…][\s\"”’)]*$", left["text"])):
            continue
        before, after = lines[-1], following[0]
        size = before[3] - before[1]
        column_width = left["bbox"][2] - left["bbox"][0]
        if (column_width < 8 * size or abs(before[0] - after[0]) > 2.5
                or left["bbox"][2] - before[2] > size * .6
                or abs(after[1] - before[3]) > size * .35
                or abs((after[3] - after[1]) - size) > size * .25):
            continue
        # 原段各自回填公式后再合并，避免两块内相同编号的占位符发生冲突。
        compositions = head.pdf_paragraph_composition
        last = compositions[-1]
        head_text = head.unicode.rstrip()
        tail_text = second.unicode.lstrip()
        space = " " if not target.startswith(("zh", "ja")) or (
            re.search(r"[A-Za-z0-9]$", head_text) and re.match(r"[A-Za-z0-9]", tail_text)
        ) else ""
        if space and last.pdf_same_style_unicode_characters:
            last.pdf_same_style_unicode_characters.unicode += space
        head.unicode = head_text + space + tail_text
        head.pdf_paragraph_composition = compositions + second.pdf_paragraph_composition
        head.box = copy(head.box)
        head.box.y = min(head.box.y, second.box.y)
        head.box.x2 = max(head.box.x2, second.box.x2)
        combined_order = max(
            (o for o in (getattr(head, "render_order", None), getattr(second, "render_order", None)) if o is not None),
            default=None,
        )
        sync_paragraph_render_order(head, combined_order)
        merged.add(id(second))
        lead_paragraph = head
    if merged:
        page.pdf_paragraph = [paragraph for paragraph in page.pdf_paragraph if id(paragraph) not in merged]
    return len(merged)


def write_native_media(document, media, fonts, x_offsets, translated_figures=None):
    import pymupdf
    from collections import Counter

    written = 0
    for index, regions in media.items():
        if index >= len(x_offsets):
            continue
        page = document[index]
        if page.rotation:
            continue
        offset = x_offsets[index]
        image_boxes = [pymupdf.Rect(image["bbox"]) for image in page.get_image_info()]
        # 同页的标注共享字符框，按原阅读顺序取与标注矩形相交的文字。
        chars = [(ch["bbox"], ch["c"]) for block in page.get_textpage().extractRAWDICT()["blocks"]
                 for line in block.get("lines", []) for span in line["spans"] for ch in span["chars"]]
        inserts = []
        for bbox, text, source, angle, figure in regions:
            x0, y0, x1, y1 = bbox
            box = pymupdf.Rect(x0 + offset, y0, x1 + offset, y1)
            if not page.rect.contains(box) or min(box.width, box.height) < 3:
                continue
            source_key = "".join(source.split())
            left, top, right, bottom = box if figure else box + (-1, -1, 1, 1)
            visible_text = "".join(c for (x, y, x2, y2), c in chars
                                   if x < right and x2 > left and y < bottom and y2 > top and not c.isspace())
            if not figure and visible_text != source_key:
                continue
            raster = any((image & box).get_area() >= box.get_area() * .8 for image in image_boxes)
            native_label = bool(figure and not raster and source_key and visible_text.casefold() == source_key.casefold())
            if figure and not raster and not native_label:
                continue
            rotation = round(angle / 90) * 90
            if abs(rotation - angle) > 8:
                continue
            rotation %= 360
            font = next((font for font in fonts if all(font.has_glyph(ord(c)) for c in text)), None)
            if font is None:
                continue
            width, height = (box.height, box.width) if rotation in (90, 270) else (box.width, box.height)
            length = font.text_length(text, fontsize=1)
            size = min(height / (font.ascender - font.descender), width / length, 16) * 0.93
            if size < min(4, height * 0.6):
                continue
            fill = None
            if figure and not native_label:
                pix = page.get_pixmap(clip=box)
                edge = [pix.pixel(x, y)[:3] for x, y in (
                    (0, 0), (pix.width // 2, 0), (pix.width - 1, 0),
                    (0, pix.height // 2), (pix.width - 1, pix.height // 2),
                    (0, pix.height - 1), (pix.width // 2, pix.height - 1), (pix.width - 1, pix.height - 1)
                )]
                color, count = Counter(edge).most_common(1)[0]
                if count < 6:
                    continue
                fill = tuple(channel / 255 for channel in color)
            color = (1, 1, 1) if fill and sum(fill) < 1.5 else (0, 0, 0)
            center = (box.tl + box.br) / 2
            baseline = center.y + (font.ascender + font.descender) * size / 2
            start = center.x - length * size / 2 if figure else box.x0
            writer = pymupdf.TextWriter(page.rect, color=color)
            writer.append((start, baseline), text, font=font, fontsize=size)
            if not figure or native_label or visible_text == source_key:
                page.add_redact_annot(box, fill=False, cross_out=False)
            morph = (center, pymupdf.Matrix(-rotation)) if rotation else None
            glyphs = None
            if native_label:
                # 阅读器对只有一种墨色的透明图像按当前主题着色。
                with pymupdf.open() as mask_document:
                    mask = mask_document.new_page(width=box.width, height=box.height)
                    mask_writer = pymupdf.TextWriter(mask.rect, color=(0, 0, 0))
                    mask_writer.append((start - box.x0, baseline - box.y0), text, font=font, fontsize=size)
                    local_morph = (center - box.tl, morph[1]) if morph else None
                    mask_writer.write_text(mask, morph=local_morph)
                    glyphs = mask.get_pixmap(dpi=288, alpha=True)
            inserts.append((box, fill, writer, morph, figure, glyphs))
        if inserts:
            page.apply_redactions(images=0, graphics=0)
            for box, fill, writer, morph, figure, glyphs in inserts:
                if fill:
                    page.draw_rect(box, color=None, fill=fill)
                if glyphs:
                    page.insert_image(box, pixmap=glyphs)
                writer.write_text(page, morph=morph, render_mode=3 if glyphs else 0)
                if figure and translated_figures is not None:
                    translated_figures.add(figure)
            written += len(inserts)
    return written


def uncover_scanned_translations(mono, dual, request: dict, missing_blocks: list) -> int:
    import pymupdf

    changed = 0
    missing = set(missing_blocks)
    for row in request["pages"]:
        index = row["pageIdx"]
        page = mono[index]
        blocks = [b for b in row["blocks"] if not b.get("table") and b["id"] not in missing
                  and normalize_whitespace(b["translation"]) != normalize_whitespace(b["text"])]
        ids = {b["id"] for b in blocks}
        boxes = [b["bbox"] for b in blocks] + [b["bbox"] for b in row.get("fragments", []) if b["fragmentOf"] in ids]
        if not boxes:
            continue
        # 仅整页扫描图需要解码并匹配图像指纹。
        min_area = page.rect.get_area() * .7
        if not any((pymupdf.Rect(image["bbox"]) & page.rect).get_area() >= min_area for image in page.get_image_info()):
            continue
        images = page.get_image_info(xrefs=True)
        for image in images:
            bounds = pymupdf.Rect(image["bbox"])
            if not image["xref"] or (bounds & page.rect).get_area() < min_area:
                continue
            if image["transform"][1] or image["transform"][2] or image["transform"][0] <= 0 or image["transform"][3] <= 0:
                continue
            names = [entry[7] for entry in page.get_images(full=True) if entry[0] == image["xref"] and not entry[1]]
            # 扫描底图之后还可能绘制译文和期刊角标。
            if not any(re.search(rb"/" + re.escape(name.encode()) + rb"\s+Do\s+Q\b", mono.xref_stream(xref) or b"")
                       for name in names for xref in page.get_contents()):
                continue
            width, height = image["width"], image["height"]
            mask = bytearray([255]) * (width * height)
            for box in boxes:
                x0, y0, x1, y1 = box
                left = max(0, int((x0 - bounds.x0 - 1) * width / bounds.width))
                right = min(width, int((x1 - bounds.x0 + 1) * width / bounds.width))
                top = max(0, int((y0 - bounds.y0 - 1) * height / bounds.height))
                bottom = min(height, int((y1 - bounds.y0 + 1) * height / bounds.height))
                if right <= left or bottom <= top:
                    continue
                line = b"\x00" * (right - left)
                for y in range(top, bottom):
                    mask[y * width + left:y * width + right] = line

            def attach_mask(document, xref):
                mask_xref = document.get_new_xref()
                document.update_object(mask_xref, f"<< /Type /XObject /Subtype /Image /Width {width} /Height {height} /ColorSpace /DeviceGray /BitsPerComponent 8 >>")
                document.update_stream(mask_xref, bytes(mask), compress=True)
                document.xref_set_key(xref, "SMask", f"{mask_xref} 0 R")

            attach_mask(mono, image["xref"])
            dual_page = dual[index]
            forms = dual_page.get_xobjects()
            translated_forms = {xref for xref, _, parent, bbox in forms
                                if not parent and pymupdf.Rect(bbox).x0 >= page.rect.width * .9}
            for _ in forms:
                translated_forms.update(xref for xref, _, parent, _ in forms if parent in translated_forms)
            dual_images = dual_page.get_images(full=True)
            original_images = {entry[0] for entry in dual_images if entry[9] not in translated_forms}
            for entry in dual_images:
                if (entry[9] in translated_forms and entry[0] not in original_images and not entry[1]
                        and entry[2] == width and entry[3] == height):
                    attach_mask(dual, entry[0])
            changed += 1
    return changed


def prepare_native_render(high_level, pdf, onnx, layout_path):
    from functools import lru_cache, partial
    from types import SimpleNamespace
    from babeldoc.docvision.doclayout import OnnxModel
    from babeldoc.format.pdf.document_il.backend import pdf_creater
    from babeldoc.format.pdf.document_il.midend import paragraph_finder
    from babeldoc.format.pdf.document_il.utils.fontmap import FontMapper

    if sys.platform == "win32":
        # BabelDOC修复字体映射和写入元数据后，需先关闭原PDF再替换。
        safe_save = high_level.safe_save

        def save_and_release(doc, *args, **kwargs):
            if not args or not str(args[0]).endswith(".cmap.pdf"):
                return safe_save(doc, *args, **kwargs)
            with doc:
                return safe_save(doc, *args, **kwargs)

        high_level.safe_save = save_and_release

    # 同一次排版的各处理阶段使用相同的字体配置。
    init_fonts = FontMapper.__init__
    mapper = None

    def reuse_fonts(self, translation_config):
        nonlocal mapper
        if mapper is None or mapper.translation_config is not translation_config:
            init_fonts(self, translation_config)
            mapper = self
        else:
            self.__dict__.update(vars(mapper))

    FontMapper.__init__ = reuse_fonts

    # 正文归属和公式归属会连续查询同一个字符框。
    build_index = paragraph_finder.build_layout_index

    def page_index(page):
        index, layouts = build_index(page)

        @lru_cache(maxsize=1)
        def intersection(box):
            return tuple(index.intersection(box))

        return SimpleNamespace(intersection=intersection), layouts

    paragraph_finder.build_layout_index = page_index

    # 这里的PDF绘图流只追加整字节，无需为每条指令创建位数组。
    class DrawingStream(bytearray):
        append = bytearray.extend

        def tobytes(self):
            return bytes(self)

    pdf_creater.BitStream = DrawingStream
    high_level.MemoryMonitor = partial(high_level.MemoryMonitor, interval=0.5)
    path = Path(layout_path) if layout_path else None
    layouts = load_page_layouts(path, pdf, onnx) if path else None
    if not path:
        return OnnxModel(str(onnx))

    class PageLayoutParser(high_level.LayoutParser):
        def process(self, docs, mupdf_doc):
            if layouts and all(page.page_number in layouts for page in docs.page):
                for page in docs.page:
                    page.page_layout = layouts[page.page_number]
                return docs
            if layouts:
                self.model = OnnxModel(str(onnx))
            super().process(docs, mupdf_doc)
            save_page_layouts(path, pdf, onnx, docs)
            return docs

    high_level.LayoutParser = PageLayoutParser
    return layouts or OnnxModel(str(onnx))


def compact_babeldoc_graphics_history():
    from dataclasses import replace
    from babeldoc.format.pdf.document_il.frontend import il_creater_active as frontend

    original = getattr(frontend, "replace_first_passthrough_operator", None)
    if not original or not hasattr(frontend, "PassthroughSnapshot"):
        return

    def replace_operator(snapshot, operator, instruction):
        result = original(snapshot, operator, instruction)
        # 连续设置同一绘图属性时，新值已覆盖上一值。仅缩短新快照的链，保留旧快照和事件计数。
        tail = getattr(snapshot, "tail", None)
        if tail and tail.replace_key == operator:
            result.tail = replace(result.tail, parent=tail.parent)
        return result

    frontend.replace_first_passthrough_operator = replace_operator


def native_body_key(input_pdf, request):
    import hashlib

    # 表格和图片在正文排版完成后单独回填，不参与正文缓存键。
    pages = [{**page, "blocks": [b for b in page["blocks"] if not b.get("table")]} for page in request["pages"]]
    with input_pdf.open("rb") as source:
        digest = hashlib.file_digest(source, "sha256")
    digest.update(json.dumps([package_version("babeldoc"), request["renderVersion"], request["targetLanguage"], pages],
                             sort_keys=True, ensure_ascii=False).encode())
    return digest.hexdigest()


def load_native_body(path, key, work):
    import zipfile

    try:
        with zipfile.ZipFile(path) as archive:
            if archive.comment != key.encode():
                return None
            return (archive.extract("mono.pdf", work), archive.extract("dual.pdf", work),
                    json.loads(archive.read("stats.json")))
    except (OSError, KeyError, ValueError, zipfile.BadZipFile):
        return None


def save_native_body(path, key, mono, dual, stats):
    import zipfile

    # 每篇只保留最近一版，写入失败不影响本次译文。
    tmp = path.with_suffix(".tmp")
    try:
        with zipfile.ZipFile(tmp, "w") as archive:
            archive.comment = key.encode()
            archive.write(mono, "mono.pdf")
            archive.write(dual, "dual.pdf")
            archive.writestr("stats.json", json.dumps(stats))
        tmp.replace(path)
    except OSError:
        tmp.unlink(missing_ok=True)


def native_glossary_cells(input_pdf, page_number, block, translated, hints):
    # BabelDOC可能将多行符号表合并成一个段落，按原PDF的符号列定位每条译文。
    if not re.match(r"(?i)^(?:nomenclature|list of symbols|symbols\b)", block["text"]) or len(block.get("lines") or []) < 8:
        return []
    import pymupdf

    left, top, right, bottom = block["bbox"]
    with pymupdf.open(input_pdf) as pdf:
        words = pdf[page_number].get_text("words")
    rows = sorted((w for w in words if abs(w[0] - left) < 5 and top + 5 < w[1] < bottom
                   and re.fullmatch(r"[A-Za-zΑ-ω]{1,8}", w[4])), key=lambda w: w[1])
    if len(rows) < 8:
        return []
    matches = []
    cursor = 0
    for row in rows:
        symbol = row[4]
        markers = [symbol] + [symbol[:-len(value)] + token for token, value in hints.items()
                              if value and symbol.endswith(value)]
        match = re.compile(r"(?<!\S)(?:" + "|".join(map(re.escape, markers)) + r")(?=\s)").search(translated, cursor)
        if not match:
            return []
        matches.append(match)
        cursor = match.end()
    column = min((w[0] for w in words if abs(w[1] - rows[0][1]) < 3 and w[0] > left + 15), default=None)
    if not column:
        return []
    title = translated[:matches[0].start()].strip()
    cells = [(left, top, right, top + rows[0][3] - rows[0][1], title)] if title else []
    for i, (row, match) in enumerate(zip(rows, matches)):
        end = matches[i + 1].start() if i + 1 < len(rows) else len(translated)
        definition = translated[match.end():end].strip()
        if not definition:
            return []
        cells.append((left, row[1], column, row[3], match.group()))
        cells.append((column, row[1], right, row[3], definition))
    return cells


def render_native_pdf(input_pdf: Path, output_dir: Path, assets_dir: Path, request: dict) -> dict:
    from copy import copy
    import html
    import shutil
    from collections import defaultdict

    import pymupdf

    onnx = configure_offline_env(assets_dir, native_fonts=True)
    from babeldoc.assets import assets

    target = request["targetLanguage"]
    for family in assets.get_font_family(target).values():
        for filename in family:
            if not (assets_dir / "fonts" / filename).is_file():
                raise FileNotFoundError("解析包缺少 BabelDOC 排版字体，请更新本地解析包")

    by_page = {}
    fragments_by_page = {}
    media = defaultdict(list)
    for page in request["pages"]:
        fragments_by_page[page["pageIdx"]] = page.get("fragments", [])
        by_text = defaultdict(list)
        for block in page["blocks"]:
            if block.get("table"):
                if normalize_whitespace(block["translation"]) != normalize_whitespace(block["text"]):
                    media[page["pageIdx"]].append((block["bbox"], " ".join(block["translation"].split()), block["text"], 0, False))
            else:
                by_text[normalize_whitespace(block["text"])].append(block)
        by_page[page["pageIdx"]] = by_text
    for figure in request.get("figures", []):
        x0, y0, x1, y1 = figure["bbox"]
        for label in figure["labels"]:
            a, b, c, d = label["bbox"]
            text = " ".join(label["text"].split())
            if text:
                bbox = [x0 + a * (x1 - x0), y0 + b * (y1 - y0), x0 + c * (x1 - x0), y0 + d * (y1 - y0)]
                media[figure["page"]].append((bbox, text, label["sourceText"], label["rotation"], figure.get("id") or True))

    matched = 0
    restored = 0
    partial = 0
    joined = 0
    missing_blocks = []

    def apply_translations(translator, docs):
        nonlocal matched, restored, partial, joined
        for page in docs.page:
            by_text = by_page.get(page.page_number, {})
            by_normalized = defaultdict(list)
            for key, blocks in by_text.items():
                by_normalized[paragraph_match_key(key)].extend(blocks)
            fonts = {font.font_id: font for font in page.pdf_font}
            xobject_fonts = {obj.xobj_id: {**fonts, **{font.font_id: font for font in obj.pdf_font}}
                             for obj in page.pdf_xobject}
            width = float(page.mediabox.box.x2 - page.mediabox.box.x)
            height = float(page.mediabox.box.y2 - page.mediabox.box.y)
            used = set()
            translated_captions = []
            translated_body = []
            translated_paragraphs = []
            fragment_paragraphs = []
            glossary_cells = []
            returned = set()
            for paragraph in page.pdf_paragraph:
                text = extract_paragraph_text(paragraph)
                bbox = il_box_to_top_left(paragraph.box, width, height)
                fragment = next((row for row in fragments_by_page.get(page.page_number, [])
                                 if row["text"] == text and iou_rect(row["bbox"], bbox) >= .65), None)
                if fragment:
                    fragment_paragraphs.append((paragraph, fragment["fragmentOf"]))
                    continue
                candidates = [row for row in by_text.get(text, []) if row["id"] not in used]
                if not candidates:
                    candidates = [row for row in by_normalized.get(paragraph_match_key(text), [])
                                  if row["id"] not in used and iou_rect(row["bbox"], bbox) >= 0.65]
                    if len(candidates) != 1:
                        continue
                block = max(candidates, key=lambda row: iou_rect(row["bbox"], bbox))
                if len(candidates) > 1 and iou_rect(block["bbox"], bbox) < 0.5:
                    continue
                tracker = ParagraphTranslateTracker()
                source, prepared = translator.pre_translate_paragraph(paragraph, tracker, fonts, xobject_fonts)
                if not prepared:
                    continue
                translated = html.unescape(re.sub(r"</?(?:sup|sub|strong|em|b|i)>", "", block["translation"], flags=re.I))
                expected = {placeholder.placeholder for placeholder in prepared.placeholders}
                translated = restore_formula_placeholders(translated, expected)
                for token, formula in (prepared.get_placeholders_hint() or {}).items():
                    if token not in translated and formula and len(formula) >= 3 and translated.count(formula) == 1:
                        translated = translated.replace(formula, token, 1)
                before = translated
                translated = restore_linked_formulas(source, translated)
                if not has_readable_translation(translated):
                    continue
                # BabelDOC可独立回填已匹配的公式。位置未知的公式不猜测，保留可读正文。
                if any(token not in translated for token in expected):
                    partial += 1
                if translated != before:
                    restored += 1
                used.add(block["id"])
                if translated != source:
                    # 段落译文默认沿用首字符 render_order，原段落中后段内的出版商白底修补描边会盖在译文之上；
                    # 统一提升至原段落末字符的 render_order，保持译文与行内公式位于原段背景图形之上。
                    max_order = paragraph_max_render_order(paragraph)
                    cells = native_glossary_cells(input_pdf, page.page_number, block, translated,
                                                  prepared.get_placeholders_hint() or {})
                    if cells:
                        for x0, y0, x1, y1, content in cells:
                            cell = copy(paragraph)
                            cell.box = copy(paragraph.box)
                            cell.box.x, cell.box.y, cell.box.x2, cell.box.y2 = x0, height - y1, x1, height - y0
                            translator.post_translate_paragraph(cell, tracker, prepared, content)
                            sync_paragraph_render_order(cell, max_order)
                            glossary_cells.append(cell)
                        fragment_paragraphs.append((paragraph, block["id"]))
                        returned.add(block["id"])
                        matched += 1
                        continue
                    translator.post_translate_paragraph(paragraph, tracker, prepared, translated)
                    sync_paragraph_render_order(paragraph, max_order)
                    translated_paragraphs.append(paragraph)
                    returned.add(block["id"])
                    if block.get("role") == "caption":
                        translated_captions.append((block, paragraph))
                    if block.get("role") == "paragraph" and isinstance(block.get("order"), int):
                        translated_body.append((block, paragraph))
                matched += 1
            removed = {id(paragraph) for paragraph, owner in fragment_paragraphs if owner in returned}
            if removed:
                page.pdf_paragraph = [paragraph for paragraph in page.pdf_paragraph if id(paragraph) not in removed]
            page.pdf_paragraph.extend(glossary_cells)
            translated_paragraphs.extend(glossary_cells)
            join_overlapping_caption_fragments(page, translated_captions)
            joined += join_body_continuations(page, translated_body, target)
            active_ids = {id(paragraph) for paragraph in page.pdf_paragraph}
            lower_occluding_white_strokes(page, [p for p in translated_paragraphs if id(p) in active_ids])
            missing_blocks.extend(row["id"] for blocks in by_text.values() for row in blocks if row["id"] not in used)

    output_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="litmtrans-babeldoc-", ignore_cleanup_errors=True) as working_dir:
        base = Path(request["baseCache"]) if request.get("baseCache") else None
        key = native_body_key(input_pdf, request) if base else None
        cached = load_native_body(base, key, Path(working_dir)) if base else None
        if cached:
            mono_path, dual_path, stats = cached
            matched, restored, partial, joined, missing_blocks = stats
        else:
            compact_babeldoc_graphics_history()
            from babeldoc.format.pdf import high_level
            from babeldoc.format.pdf.document_il.midend.il_translator import (
                ILTranslator,
                ParagraphTranslateTracker,
            )
            from babeldoc.format.pdf.translation_config import TranslationConfig, WatermarkOutputMode

            ILTranslator.translate = apply_translations
            cfg = TranslationConfig(
                translator=CachedTranslator(), input_file=input_pdf, lang_in="en", lang_out=target,
                doc_layout_model=prepare_native_render(high_level, input_pdf, onnx, request.get("pageLayouts")),
                output_dir=working_dir,
                working_dir=Path(working_dir) / "work", use_rich_pbar=False,
                auto_extract_glossary=False, disable_rich_text_translate=True, min_text_length=1,
                skip_scanned_detection=True, table_model=None,
                watermark_output_mode=WatermarkOutputMode.NoWatermark,
            )
            result = high_level.do_translate(high_level.ProgressMonitor(high_level.TRANSLATE_STAGES), cfg)
            if (not matched and not media) or not result.mono_pdf_path or not result.dual_pdf_path:
                raise RuntimeError("BabelDOC 未生成可用的排版译文")
            mono_path, dual_path = result.mono_pdf_path, result.dual_pdf_path
            if base and matched:
                save_native_body(base, key, mono_path, dual_path, [matched, restored, partial, joined, missing_blocks])
        with pymupdf.open(mono_path) as mono, pymupdf.open(dual_path) as dual:
            page_count = len(mono)
            media_count = 0
            previews = {}
            if media:
                family = assets.get_font_family(target)
                files = dict.fromkeys(family["base"] + family["normal"] + family["fallback"])
                fonts = [pymupdf.Font(fontfile=str(assets_dir / "fonts" / filename)) for filename in files]
                translated_figures = set()
                media_count = write_native_media(mono, media, fonts, [0] * page_count, translated_figures)
                offsets = [dual[i].rect.width - mono[i].rect.width for i in range(page_count)]
                write_native_media(dual, media, fonts, offsets)
                for index, figure in enumerate(request.get("figures", []), 1):
                    id_ = figure.get("id")
                    if id_ not in translated_figures:
                        continue
                    path = f"figures/{index}.png"
                    if crop_region_png(mono[figure["page"]], figure["bbox"], output_dir / path):
                        previews[id_] = path
            if not matched and not media_count:
                raise RuntimeError("BabelDOC 未生成可用的排版译文")
            scan_overlays = uncover_scanned_translations(mono, dual, request, missing_blocks)
            if media_count:
                mono.subset_fonts()
                dual.subset_fonts()
            if media_count or scan_overlays:
                mono.save(output_dir / "translated.pdf", garbage=3, deflate=True)
                dual.save(output_dir / "bilingual.pdf", garbage=3, deflate=True)
            else:
                shutil.copyfile(mono_path, output_dir / "translated.pdf")
                shutil.copyfile(dual_path, output_dir / "bilingual.pdf")
    # 临时文件仍被占用时只重试清理，不让清理失败覆盖排版结果。
    if os.path.exists(working_dir):
        import time
        time.sleep(0.25)
        shutil.rmtree(working_dir, ignore_errors=True)
    return {"ok": True, "matched": matched, "restored": restored, "partial": partial, "joined": joined, "missingBlocks": missing_blocks,
            "mediaCount": media_count, "pageCount": page_count, "figures": previews, "scanOverlayVersion": 3}


def main(argv: list[str] | None = None) -> int:
    # 保证 Windows 控制台 UTF-8 输出
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8")

    parser = argparse.ArgumentParser(description="LitMTrans local babeldoc PDF parser")
    parser.add_argument("--check", action="store_true", help="检查本地运行时与离线资产是否就绪")
    parser.add_argument("--input", help="输入 PDF 文件路径")
    parser.add_argument("--output-dir", help="输出目录")
    parser.add_argument("--assets-dir", help="离线模型与 CMap/Tiktoken 资源目录")
    parser.add_argument("--status-file", help="解析进度状态 JSON 路径")
    parser.add_argument("--native-translation", help="原生排版译文 JSON")
    parser.add_argument("--repair-native", help="已有原生排版PDF目录")
    args = parser.parse_args(argv)

    assets_dir = resolve_assets_dir(args.assets_dir)
    status_file = Path(args.status_file).resolve() if args.status_file else None

    try:
        if args.check:
            info = run_check(assets_dir)
            print(json.dumps(info, ensure_ascii=False))
            return 0

        if args.repair_native and args.native_translation and args.output_dir:
            import pymupdf
            source = Path(args.repair_native)
            request = json.loads(Path(args.native_translation).read_text(encoding="utf-8"))
            summary = json.loads((source / "native-result.json").read_text(encoding="utf-8"))
            with pymupdf.open(source / "translated.pdf") as mono, pymupdf.open(source / "bilingual.pdf") as dual:
                count = uncover_scanned_translations(mono, dual, request, summary.get("missingBlocks", []))
                if count:
                    Path(args.output_dir).mkdir(parents=True, exist_ok=True)
                    mono.save(Path(args.output_dir) / "translated.pdf", garbage=3, deflate=True)
                    dual.save(Path(args.output_dir) / "bilingual.pdf", garbage=3, deflate=True)
            summary["scanOverlayVersion"] = 3
            summary["scanOverlays"] = count
            atomic_write_json(Path(args.output_dir) / "native-result.json", summary)
            print(json.dumps(summary, ensure_ascii=False))
            return 0

        if not args.input or not args.output_dir:
            parser.error("执行解析时必须提供 --input 与 --output-dir")

        if args.native_translation:
            request = json.loads(Path(args.native_translation).read_text(encoding="utf-8"))
            summary = render_native_pdf(Path(args.input), Path(args.output_dir), assets_dir, request)
            atomic_write_json(Path(args.output_dir) / "native-result.json", summary)
            print(json.dumps(summary, ensure_ascii=False))
            return 0

        summary = run_parse(
            input_pdf=Path(args.input).resolve(),
            output_dir=Path(args.output_dir).resolve(),
            assets_dir=assets_dir,
            status_file=status_file,
        )
        print(json.dumps(summary, ensure_ascii=False))
        return 0
    except Exception as exc:
        err_msg = f"{type(exc).__name__}: {exc}"
        write_status(status_file, "error", 0.0, err_msg)
        failure = (
            {"ok": False, "error": str(exc), "code": "BABELDOC_UNSUPPORTED_DOCUMENT"}
            if isinstance(exc, UnsupportedDocumentError)
            else {"ok": False, "error": err_msg, "traceback": traceback.format_exc()}
        )
        print(
            json.dumps(failure, ensure_ascii=False),
            file=sys.stderr,
        )
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
