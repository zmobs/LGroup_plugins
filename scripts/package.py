#!/usr/bin/env python3
"""把 lg-plugin 里的一个插件目录打成市场可用的 zip 与 SHA256 旁路。

用法：
    python scripts/package.py --plugin-dir com.dobuilder.motto --target windows-x64

输出（默认 <repo>/release/）：
    <id>-<version>-<target>.zip
    <id>-<version>-<target>.zip.sha256
    manifest.json   # 已注入 native sha 的发布清单
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import zipfile
from pathlib import Path

TARGET_RE = re.compile(r"^(windows|macos|linux)-(x64|arm64)$")
SKIP_DIRS = {
    ".git",
    ".github",
    ".vscode",
    ".vscode-test",
    "build",
    "dist",
    "release",
    "scripts",
    "node_modules",
    "test",
    "tests",
    "__pycache__",
    "native/src",
}


def fail(message: str) -> None:
    print(f"error: {message}", file=sys.stderr)
    raise SystemExit(1)


def inject_native_sha(
    plugin_dir: Path, manifest: dict, target: str, require: bool
) -> None:
    native = manifest.get("native")
    if not isinstance(native, dict):
        return
    if native.get("kind") != "sidecar":
        fail("native.kind 只支持 sidecar")
    platform, arch = target.split("-", 1)
    artifacts = native.get("artifacts")
    if not isinstance(artifacts, list) or not artifacts:
        fail("native.artifacts 不能为空")
    matched = False
    for artifact in artifacts:
        if not isinstance(artifact, dict):
            fail("native.artifacts 的每一项必须是对象")
        if artifact.get("platform") != platform or artifact.get("arch") != arch:
            continue
        entry = artifact.get("entry")
        if not isinstance(entry, str) or not entry:
            fail("native.artifacts.entry 缺失")
        relative = Path(entry)
        if relative.is_absolute() or ".." in relative.parts:
            fail(f"native entry 路径不合法：{entry}")
        file = plugin_dir / relative
        if not file.is_file():
            fail(f"缺少原生入口：{entry}")
        artifact["sha256"] = hashlib.sha256(file.read_bytes()).hexdigest()
        matched = True
    if not matched and require:
        fail(f"没有 {platform}/{arch} 对应的原生产物")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--plugin-dir", required=True)
    parser.add_argument("--target", required=True)
    parser.add_argument("--output", default="release")
    parser.add_argument("--require-native", action="store_true")
    args = parser.parse_args()

    if not TARGET_RE.match(args.target):
        fail("target 必须是 windows-x64 / macos-x64 / macos-arm64 / linux-x64")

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

    inject_native_sha(plugin_dir, manifest, args.target, args.require_native)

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
            if relative.as_posix() == "manifest.json":
                continue
            # 原生源码/构建文件不进发布包，只保留实际可执行产物。
            if path.suffix.lower() in {".cpp", ".cc", ".cxx", ".h", ".hpp", ".pdb"}:
                continue
            if path.name == "CMakeLists.txt":
                continue
            if path.is_file():
                archive.write(path, relative.as_posix())
        # 发布清单必须带注入后的 native sha，覆盖包内原始 manifest。
        archive.writestr(
            "manifest.json",
            json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
        )

    manifest_text = json.dumps(manifest, ensure_ascii=False, indent=2) + "\n"
    (output / "manifest.json").write_text(manifest_text, encoding="utf-8")
    # 多平台矩阵里每个 target 各存一份，发布任务优先取 windows 的那份。
    (output / f"manifest.{args.target}.json").write_text(
        manifest_text, encoding="utf-8"
    )
    digest = hashlib.sha256(zip_path.read_bytes()).hexdigest()
    (output / f"{file_name}.sha256").write_text(digest + "\n", encoding="utf-8")
    print(f"{zip_path}  sha256={digest}")


if __name__ == "__main__":
    main()
