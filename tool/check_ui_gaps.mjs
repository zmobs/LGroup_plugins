// 扫描插件包里的 UI 文档：找出没有声明 gap 的 row / column / section 节点。
//
// 引擎默认间距是 md（12px），没声明 gap 的节点会按 12px 排布。这份清单用来
// 看哪些地方依赖默认值——紧凑卡片（108px）里这些位置都要算进高度预算。
// 用法：node tool/check_ui_gaps.mjs [包目录...]
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const targets = process.argv.slice(2);
const packages = targets.length > 0 ? targets : readdirSync(root).filter((name) => {
  try {
    return statSync(join(root, name)).isDirectory();
  } catch (_) {
    return false;
  }
});

const findings = [];

function walk(node, path, file) {
  if (!node || typeof node !== 'object') {
    return;
  }
  const type = node.type;
  if (type === 'row' || type === 'column' || type === 'section') {
    const children = Array.isArray(node.children) ? node.children : [];
    if (children.length > 1 && node.gap === undefined) {
      findings.push(`${file} ${path} <${type}> 有 ${children.length} 个子节点但没声明 gap`);
    }
  }
  if (Array.isArray(node.children)) {
    node.children.forEach((child, index) => walk(child, `${path}/${index}`, file));
  }
  if (node.item && typeof node.item === 'object') {
    walk(node.item, `${path}/item`, file);
  }
}

for (const pkg of packages) {
  const dir = join(root, pkg);
  let files = [];
  try {
    files = readdirSync(dir).filter((name) => name.endsWith('.json'));
  } catch (_) {
    continue;
  }
  for (const file of files) {
    let json;
    try {
      json = JSON.parse(readFileSync(join(dir, file), 'utf8'));
    } catch (error) {
      console.error(`解析失败：${pkg}/${file}: ${error.message}`);
      continue;
    }
    if (json.root) {
      walk(json.root, 'root', `${pkg}/${file}`);
    }
  }
}

if (findings.length === 0) {
  console.log('所有多子节点的 row/column/section 都显式声明了 gap');
} else {
  findings.forEach((line) => console.log(line));
  console.log(`共 ${findings.length} 处依赖默认 gap（md = 12px）`);
}
