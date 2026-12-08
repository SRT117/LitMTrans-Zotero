#!/usr/bin/env python3
"""构建BabelDoc通用资源ZIP和各平台离线运行时ZIP。"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PACKAGE_VERSION = "1.2.0"
PACKAGE_FILENAME = "litmtrans-babeldoc-parser-assets-v1.zip"
MODEL_NAME = "doclayout_yolo_docstructbench_imgsz1024.onnx"
MODEL_SHA3 = "60be061226930524958b5465c8c04af3d7c03bcb0beb66454f5da9f792e3cf2a"
BABELDOC_VERSION = "0.6.4"
RUNTIME_TARGETS = {"windows-x64", "macos-x64", "macos-arm64", "linux-x64-gnu", "linux-arm64-gnu"}


def write_file(archive: zipfile.ZipFile, source: Path, name: str) -> None:
    entry = zipfile.ZipInfo(name)
    entry.compress_type = zipfile.ZIP_DEFLATED
    with source.open("rb") as original, archive.open(entry, "w") as target:
        shutil.copyfileobj(original, target)


def build_package(source: Path, output: Path) -> dict:
    model = source / "models" / MODEL_NAME
    with model.open("rb") as stream:
        if hashlib.file_digest(stream, "sha3_256").hexdigest() != MODEL_SHA3:
            raise ValueError("DocLayout-YOLO模型与BabelDOC上游校验值不一致")
    output.mkdir(parents=True, exist_ok=True)
    package = output / PACKAGE_FILENAME
    staged = package.with_suffix(".tmp")
    manifest = {
        "schema": "litmtrans-babeldoc-parser-v1",
        "version": PACKAGE_VERSION,
        "arch": "any",
        "layoutModel": "doclayout_yolo_docstructbench_imgsz1024",
    }
    try:
        with zipfile.ZipFile(staged, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            entry = zipfile.ZipInfo("package-manifest.json")
            archive.writestr(entry, json.dumps(manifest, indent=2))
            write_file(archive, ROOT / "src/babeldoc-worker.py", "worker/parse_pdf.py")
            write_file(archive, ROOT / "LICENSE", "licenses/LitMTrans-MIT.txt")
            write_file(archive, ROOT / "docs/licensing/babeldoc-parser.md", "THIRD_PARTY_NOTICES.md")
            write_file(archive, ROOT / "docs/licensing/babeldoc-adobe-cmap-license.md", "licenses/Adobe-CMap.md")
            write_file(archive, ROOT / "assets/fonts/LICENSE-SourceHanSerif.txt", "licenses/OFL-1.1.txt")
            write_file(archive, ROOT / "assets/vendor/licenses/rust/cfg-if@1.0.5/LICENSE-APACHE", "licenses/Apache-2.0.txt")
            write_file(archive, model, f"assets/models/{MODEL_NAME}")
            for group in ("cmap", "tiktoken", "fonts"):
                folder = source / "assets" / group
                files = sorted(path for path in folder.iterdir() if path.is_file())
                if not files:
                    raise FileNotFoundError(f"缺少BabelDOC离线资源：{folder}")
                for path in files:
                    write_file(archive, path, f"assets/{group}/{path.name}")
        with staged.open("rb") as stream:
            sha256 = hashlib.file_digest(stream, "sha256").hexdigest()
        os.replace(staged, package)
    finally:
        staged.unlink(missing_ok=True)

    release = {**manifest, "fileName": package.name, "size": package.stat().st_size, "sha256": sha256}
    (output / "manifest.json").write_text(json.dumps(release, indent=2) + "\n", encoding="utf-8")
    return release


def package_info(package: Path, base_url: str) -> dict:
    with package.open("rb") as stream:
        checksum = hashlib.file_digest(stream, "sha256").hexdigest()
    return {"url": f"{base_url.rstrip('/')}/{package.name}",
            "size": package.stat().st_size, "sha256": checksum}


def build_runtime(python_home: Path, target: str, output: Path) -> Path:
    executable = "python.exe" if target == "windows-x64" else "bin/python3.13"
    package_dir = "Lib/site-packages" if target == "windows-x64" else "lib/python3.13/site-packages"
    metadata = python_home / package_dir / f"babeldoc-{BABELDOC_VERSION}.dist-info" / "METADATA"
    if not (python_home / executable).is_file() or not metadata.is_file():
        raise ValueError(f"{target}缺少独立Python或BabelDOC {BABELDOC_VERSION}")
    package = output / f"litmtrans-babeldoc-python-{target}.zip"
    with zipfile.ZipFile(package, "w") as archive:
        archive.writestr("python-runtime.json", json.dumps({
            "target": target, "version": BABELDOC_VERSION, "python": f"python/{executable}"
        }))
        for path in sorted(python_home.rglob("*")):
            if path.is_file() and path.suffix != ".pyc" and "__pycache__" not in path.parts:
                write_file(archive, path, f"python/{path.relative_to(python_home).as_posix()}")
    return package


def build_offline_catalog(output: Path, base_url: str, runtimes: dict[str, Path]) -> dict:
    catalog = json.loads((ROOT / "docs/parser-models.json").read_text(encoding="utf-8"))
    entry = catalog["babelDocParser"]
    assets = package_info(output / entry["fileName"], base_url)
    if (entry["size"], entry["sha256"]) != (assets["size"], assets["sha256"]):
        raise ValueError("通用资源包与解析清单不一致")
    entry["urls"] = [assets["url"]]
    entry["offline"] = {"runtimes": {
        target: package_info(build_runtime(home, target, output), base_url)
        for target, home in runtimes.items()
    }}
    catalog["revision"] += 1
    (output / "parser-models-offline.json").write_text(json.dumps(catalog, indent=2) + "\n", encoding="utf-8")
    return entry["offline"]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-root", type=Path, default=Path(
        os.environ.get("BABELDOC_LOCAL_ROOT") or os.environ.get("PDF2ZH_LOCAL_ROOT") or ROOT.parent / "pdf2zh-local"
    ))
    parser.add_argument("--output-dir", type=Path, default=ROOT / "dist/babeldoc-parser")
    parser.add_argument("--offline-base-url", help="完整ZIP附件所在的HTTPS地址，不含文件名")
    parser.add_argument("--runtime", action="append", default=[], metavar="TARGET=PYTHON_HOME",
                        help="已安装BabelDoc依赖的独立Python目录，可为各平台重复指定")
    args = parser.parse_args()
    if args.offline_base_url or args.runtime:
        if not args.offline_base_url or not args.offline_base_url.startswith("https://") or not args.runtime:
            parser.error("离线包构建需要同时指定--offline-base-url和至少一个--runtime")
        runtimes = {}
        for spec in args.runtime:
            target, separator, home = spec.partition("=")
            if not separator or target not in RUNTIME_TARGETS or target in runtimes or not home:
                parser.error(f"无效或重复的运行时目标：{spec}")
            runtimes[target] = Path(home)
        result = build_offline_catalog(args.output_dir, args.offline_base_url, runtimes)
    else:
        result = build_package(args.source_root, args.output_dir)
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
