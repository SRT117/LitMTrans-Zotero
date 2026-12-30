import importlib.util
from pathlib import Path

import pymupdf


spec = importlib.util.spec_from_file_location("babeldoc_worker", Path(__file__).parents[1] / "src" / "babeldoc-worker.py")
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)


def pixel(page, x, y):
    pix = page.get_pixmap(alpha=False)
    offset = (y * pix.width + x) * pix.n
    return tuple(pix.samples[offset:offset + 3])


def test_scanned_page_preserves_original_and_uncovers_translation():
    mono = pymupdf.open()
    page = mono.new_page(width=100, height=100)
    page.insert_text((25, 50), "translated")
    image = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, 100, 100), False)
    image.clear_with(0)
    page.insert_image(page.rect, pixmap=image)
    page.insert_text((5, 12), "header")
    page.clean_contents()
    original = pymupdf.open()
    source = original.new_page(width=100, height=100)
    source.insert_text((25, 50), "original")
    source.insert_image(source.rect, pixmap=image)
    dual = pymupdf.open()
    combined = dual.new_page(width=200, height=100)
    combined.show_pdf_page(pymupdf.Rect(0, 0, 100, 100), original, 0)
    combined.show_pdf_page(pymupdf.Rect(100, 0, 200, 100), mono, 0)
    request = {"pages": [{"pageIdx": 0, "fragments": [], "blocks": [
        {"id": "body", "bbox": [20, 20, 80, 80], "text": "original", "translation": "translated"}
    ]}]}
    assert worker.uncover_scanned_translations(mono, dual, request, []) == 1
    assert pixel(mono[0], 30, 30) == (255, 255, 255)
    assert pixel(mono[0], 5, 5) == (0, 0, 0)
    assert pixel(dual[0], 30, 30) == (0, 0, 0)
    assert pixel(dual[0], 130, 30) == (255, 255, 255)


def test_regular_pdf_is_unchanged():
    mono = pymupdf.open()
    page = mono.new_page(width=100, height=100)
    page.insert_text((10, 50), "translated")
    dual = pymupdf.open()
    dual.new_page(width=200, height=100)
    request = {"pages": [{"pageIdx": 0, "fragments": [], "blocks": [
        {"id": "body", "bbox": [10, 30, 80, 60], "text": "original", "translation": "translated"}
    ]}]}
    assert worker.uncover_scanned_translations(mono, dual, request, []) == 0
    assert "translated" in mono[0].get_text()


if __name__ == "__main__":
    test_scanned_page_preserves_original_and_uncovers_translation()
    test_regular_pdf_is_unchanged()
