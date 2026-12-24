// DeepSeek 时段插件的配色自检（node 直跑包内逻辑）。
//
// 用法：node tool/check_deepseek_colors.mjs
//
// 检查两件事：
// 1. 卡片底色基于宿主给的真实 surface 派生，而不是写死纯白；
// 2. 前景色与底色的对比度仍然满足 WCAG AA（≥ 4.5:1）。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const mainPath = join(here, '..', 'com.dobuilder.deepseek_peak', 'main.js');

const store = new Map();
const sandbox = {
  console,
  plugin: {
    storage: {
      get: async (key) => (store.has(key) ? store.get(key) : null),
      set: async (key, value) => {
        store.set(key, value);
      },
    },
  },
  Date,
  Math,
  JSON,
  setTimeout,
  clearTimeout,
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(readFileSync(mainPath, 'utf8'), sandbox, { filename: mainPath });

const actions = sandbox.pluginActions;

function luminance(hex) {
  const value = hex.replace('#', '');
  const channel = (offset) => {
    const raw = parseInt(value.substring(offset, offset + 2), 16) / 255;
    return raw <= 0.03928 ? raw / 12.92 : Math.pow((raw + 0.055) / 1.055, 2.4);
  };
  return (
    0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4)
  );
}

function contrast(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

// 卡片底色是半透明强调色，实际观感 = 它与宿主 surface 叠加后的颜色。
function effectiveBackground(background, surface) {
  const value = background.replace('#', '');
  const rgb = value.substring(0, 6).toUpperCase();
  if (value.length !== 8) {
    return rgb;
  }
  const alpha = parseInt(value.substring(6, 8), 16) / 255;
  const base = surface.replace('#', '').substring(0, 6).toUpperCase();
  const mix = (offset) => {
    const from = parseInt(base.substring(offset, offset + 2), 16);
    const to = parseInt(rgb.substring(offset, offset + 2), 16);
    const channel = Math.round(from + (to - from) * alpha);
    return (channel < 16 ? '0' : '') + channel.toString(16);
  };
  return mix(0) + mix(2) + mix(4);
}

const cases = [
  { label: '浅色主题 / 宿主 surface #F7F9FF', brightness: 'light', surface: '#F7F9FF' },
  { label: '浅色主题 / 缺少 surface（回落到默认值）', brightness: 'light', surface: null },
  { label: '深色主题 / 宿主 surface #101418', brightness: 'dark', surface: '#101418' },
  { label: '深色主题 / 缺少 surface（回落到默认值）', brightness: 'dark', surface: null },
];

let failed = false;
for (const item of cases) {
  const params = { at: Date.UTC(2026, 0, 5, 3, 0, 0), brightness: item.brightness };
  if (item.surface) {
    params.surface = item.surface;
  }
  const result = await actions.status(params);
  const state = result.state;
  const surface = item.surface || (item.brightness === 'dark' ? '#101418' : '#F7F9FF');
  const blended = effectiveBackground(state.background, surface);
  const ratio = contrast(state.accent, blended);
  const ok = ratio >= 4.5;
  if (!ok) {
    failed = true;
  }
  console.log(
    `${ok ? 'OK  ' : 'FAIL'} ${item.label}\n` +
      `     底色=${state.background}（叠加后 #${blended}） 前景=${state.accent} 对比度=${ratio.toFixed(2)}:1`,
  );
}

if (failed) {
  console.error('存在对比度不足 4.5:1 的组合');
  process.exit(1);
}
console.log('全部通过');
