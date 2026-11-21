#!/usr/bin/env python3
"""
构建 LitMTrans 本地 babeldoc 精简解析包 (Windows x64)。
仅保留 BabelDOC 0.6.2 + DocLayout-YOLO ONNX + PyMuPDF 所需运行时、排版字体与离线资产，
剔除 PySide6 GUI、llama.cpp/GGUF、ruff 等无关内容。
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import sys
import zipfile
from pathlib import Path

PACKAGE_SCHEMA = "litmtrans-babeldoc-parser-v1"
PACKAGE_VERSION = "1.1.0"
PACKAGE_FILENAME = "litmtrans-babeldoc-parser-win-x64-v1.zip"

# 精简运行时：剔除 GUI、本地 LLM 推理、调试器与打包工具
EXCLUDED_RUNTIME_TOP_DIRS = {
    "tcl",
    "Doc",
}

EXCLUDED_STDLIB_DIRS = {
    "tkinter",
    "idlelib",
    "turtledemo",
    "test",
    "ensurepip",
    "__pycache__",
}

EXCLUDED_SITE_PREFIXES = (
    "PySide6",
    "pyside6",
    "shiboken6",
    "llama_cpp",
    "huggingface_hub",
    "hf_xet",
    "openai",
    "pytest",
    "_pytest",
    "pip",
    "wheel",
    "setuptools",
    "pkg_resources",
    "uv",
    "ruff",
    "rich",
    "gradio",
    "fastapi",
    "uvicorn",
    "starlette",
    "watchfiles",
    "websockets",
)

# babeldoc 0.6.2 运行时依赖 rich 与 openai 类型导入；予以保留以防 ImportError，其余 UI/Server 可安全剔除
KEEP_EVEN_IF_MATCHED = ("rich", "openai")


def should_skip_site_entry(name: str) -> bool:
    if name in ("__pycache__",):
        return True
    low = name.lower()
    for keep in KEEP_EVEN_IF_MATCHED:
        if low == keep or low.startswith(keep + ".") or low.startswith(keep + "-") or low.startswith(keep + "_"):
            return False
    for pref in EXCLUDED_SITE_PREFIXES:
        pl = pref.lower()
        if low == pl or low.startswith(pl + ".") or low.startswith(pl + "-") or low.startswith(pl + "_"):
            return True
    return False


def resolve_source_root(explicit: str | None) -> Path:
    candidates = []
    if explicit:
        candidates.append(Path(explicit))
    env_root = os.environ.get("BABELDOC_LOCAL_ROOT") or os.environ.get("PDF2ZH_LOCAL_ROOT")
    if env_root:
        candidates.append(Path(env_root))
    repo_root = Path(__file__).resolve().parent.parent
    candidates.append(repo_root.parent / "pdf2zh-local")
    for cand in candidates:
        resolved = cand.resolve()
        if (resolved / "runtime" / "python" / "python.exe").is_file():
            return resolved
    raise FileNotFoundError(
        "未找到 BabelDoc 源运行时，请通过 --source-root 或环境变量 BABELDOC_LOCAL_ROOT 指定"
    )


def collect_runtime_files(runtime_python_dir: Path) -> list[tuple[Path, str]]:
    files: list[tuple[Path, str]] = []
    lib_dir = runtime_python_dir / "Lib"
    site_packages = lib_dir / "site-packages"
    scripts_dir = runtime_python_dir / "Scripts"

    for root, dirs, filenames in os.walk(runtime_python_dir):
        root_path = Path(root)
        rel_from_py = root_path.relative_to(runtime_python_dir)

        # 过滤顶层无关目录
        if rel_from_py == Path("."):
            dirs[:] = [d for d in dirs if d not in EXCLUDED_RUNTIME_TOP_DIRS and d != "__pycache__"]
        elif root_path == scripts_dir:
            # Scripts 下通常只有 cli 包装器和 ruff 等工具，全部跳过
            dirs[:] = []
            continue
        elif root_path == lib_dir:
            dirs[:] = [d for d in dirs if d not in EXCLUDED_STDLIB_DIRS]
        elif root_path == site_packages:
            dirs[:] = [d for d in dirs if not should_skip_site_entry(d)]
        else:
            dirs[:] = [d for d in dirs if d != "__pycache__"]

        for fn in filenames:
            if fn.endswith((".pyc", ".pyo")):
                continue
            src = root_path / fn
            if root_path == site_packages and should_skip_site_entry(fn):
                continue
            arc = ("runtime/python" / rel_from_py / fn).as_posix()
            files.append((src, arc))
    return files


def build_package(source_root: Path, output_dir: Path) -> dict:
    repo_root = Path(__file__).resolve().parent.parent
    worker_src = repo_root / "src" / "babeldoc-worker.py"
    if not worker_src.is_file():
        raise FileNotFoundError(f"缺少工作脚本: {worker_src}")

    onnx_src = source_root / "models" / "doclayout_yolo_docstructbench_imgsz1024.onnx"
    if not onnx_src.is_file():
        raise FileNotFoundError(f"缺少 ONNX 模型: {onnx_src}")

    cmap_src = source_root / "assets" / "cmap"
    tiktoken_src = source_root / "assets" / "tiktoken"
    fonts_src = source_root / "assets" / "fonts"
    if not all(path.is_dir() for path in (cmap_src, tiktoken_src, fonts_src)):
        raise FileNotFoundError(f"缺少 cmap、tiktoken 或排版字体: {source_root / 'assets'}")

    runtime_python_dir = source_root / "runtime" / "python"
    runtime_files = collect_runtime_files(runtime_python_dir)

    output_dir.mkdir(parents=True, exist_ok=True)
    zip_path = output_dir / PACKAGE_FILENAME
    tmp_zip = output_dir / (PACKAGE_FILENAME + ".tmp")

    package_manifest = {
        "schema": PACKAGE_SCHEMA,
        "version": PACKAGE_VERSION,
        "arch": "win-x64",
        "babeldocVersion": "0.6.2",
        "layoutModel": "doclayout_yolo_docstructbench_imgsz1024",
        "python": "runtime/python/python.exe",
        "worker": "worker/parse_pdf.py",
        "assets": "assets",
    }

    with zipfile.ZipFile(tmp_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        zf.writestr("package-manifest.json", json.dumps(package_manifest, ensure_ascii=False, indent=2))
        zf.write(worker_src, "worker/parse_pdf.py")
        zf.write(onnx_src, "assets/models/doclayout_yolo_docstructbench_imgsz1024.onnx")

        for sub_name, src_dir in (("cmap", cmap_src), ("tiktoken", tiktoken_src), ("fonts", fonts_src)):
            for file_path in sorted(src_dir.rglob("*")):
                if file_path.is_file() and file_path.name != "__pycache__":
                    rel = file_path.relative_to(src_dir).as_posix()
                    zf.write(file_path, f"assets/{sub_name}/{rel}")

        # 若存在便携运行时根目录 dll 或 python313._pth 一并随 collect_runtime_files 收录，不漏任何依赖
        for src, arc in runtime_files:
            zf.write(src, arc)

    os.replace(str(tmp_zip), str(zip_path))

    sha = hashlib.sha256()
    with open(zip_path, "rb") as f:
        while chunk := f.read(1024 * 1024):
            sha.update(chunk)
    digest = sha.hexdigest()
    size_bytes = zip_path.stat().st_size

    release_meta = {
        "schema": PACKAGE_SCHEMA,
        "version": PACKAGE_VERSION,
        "arch": "win-x64",
        "fileName": PACKAGE_FILENAME,
        "size": size_bytes,
        "sha256": digest,
        "runtimeFiles": len(runtime_files),
    }
    (output_dir / "manifest.json").write_text(
        json.dumps(release_meta, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    return release_meta


def main(argv: list[str] | None = None) -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description="Build lean babeldoc parser package for LitMTrans")
    parser.add_argument("--source-root", help="pdf2zh-local 根目录路径")
    parser.add_argument(
        "--output-dir",
        default=str(Path(__file__).resolve().parent.parent / "dist" / "babeldoc-parser"),
        help="输出构建目录",
    )
    args = parser.parse_args(argv)

    source_root = resolve_source_root(args.source_root)
    meta = build_package(source_root, Path(args.output_dir).resolve())
    print(json.dumps(meta, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
