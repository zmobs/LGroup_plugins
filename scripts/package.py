#!/usr/bin/env python3
"""把 lg-plugin 里的一个插件目录打成市场可用的 zip 与 SHA256 旁路。

用法：
    python scripts/package.py --plugin-dir com.dobuilder.motto --target windows-x64

输出（默认 <repo>/release/）：
    <id>-<version>-<target>.zip
    <id>-<version>-<target>.zip.sha256
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import zipfile
from pathlib import Path

TARGET_RE = re.compile(r"^(windows|macos)-(x64|arm64)$")
SKIP_DIRS = {
    ".git",
    ".github",
    ".vscode",
    "dist",
    "release",
    "scripts",
    "node_modules",
    "test",
    "tests",
    "__pycache__",
}


def fail(message: str) -> None:
    print(f"error: {message}", file=sys.stderr)
    raise SystemExit(1)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--plugin-dir", required=True)
    parser.add_argument("--target", required=True)
    parser.add_argument("--output", default="release")
    args = parser.parse_args()

    if not TARGET_RE.match(args.target):
        fail("target 必须是 windows-x64 / macos-x64 / macos-arm64")

    plugin_dir = Path(args.plugin_dir)
    manifest_path = plugin_dir / "manifest.json"
    if not manifest_path.exists():
        fail(f"插件目录缺少 manifest.json：{plugin_dir}")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    plugin_id = manifest.get("id")
    version = manifest.get("version")
    if not isinstance(plugin_id, str) or not plugin_id:
        fail("manifest.id 缺失")
    if not isinstance(version, str) or not version:
        fail("manifest.version 缺失")
    if plugin_id != plugin_dir.name:
        fail(f"目录名 {plugin_dir.name} 与 manifest.id {plugin_id} 不一致")

    output = Path(args.output)
    output.mkdir(parents=True, exist_ok=True)
    file_name = f"{plugin_id}-{version}-{args.target}.zip"
    zip_path = output / file_name

    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as archive:
        for path in sorted(plugin_dir.rglob("*")):
            relative = path.relative_to(plugin_dir)
            parts = set(relative.parts[:-1])
            if parts & SKIP_DIRS:
                continue
            if path.is_file():
                archive.write(path, relative.as_posix())

    digest = hashlib.sha256(zip_path.read_bytes()).hexdigest()
    (output / f"{file_name}.sha256").write_text(digest + "\n", encoding="utf-8")
    print(f"{zip_path}  sha256={digest}")


if __name__ == "__main__":
    main()
