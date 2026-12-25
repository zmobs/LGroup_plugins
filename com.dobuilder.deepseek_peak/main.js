// DeepSeek 时段插件的包内逻辑（QuickJS）。
//
// 时区、节假日与配色都在这里算：宿主只负责按 dashboard 面板声明的 tick 调
// `status`，按 `format: countdown` 在 Dart 侧格式化倒计时，不参与时段判断。
// 脚本没有定时器，实时刷新全部来自宿主 tick。

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const DEFAULT_OFF_PEAK = '16A34A';
const DEFAULT_PEAK = 'DC2626';
const STORAGE_COLORS = 'colors';
const STORAGE_HOLIDAYS = 'holidays';

// 官方规则：北京时间周一至周五（不含中国法定节假日）9:00 - 12:00、
// 14:00 - 18:00 为高峰；其余时段（含周末与法定节假日全天）为空闲，价格减半。
const PEAK_WINDOWS = [
  [9 * 60, 12 * 60],
  [14 * 60, 18 * 60]
];

// 内置 2024 - 2027 年放假安排，格式 `MMDD` 或 `MMDD-MMDD`。
// 调休上班日不单独记录：补班日一定落在周末，而周末全天按空闲计费。
const BUILTIN_HOLIDAYS = {
  2024: ['0101', '0210-0217', '0404-0406', '0501-0505', '0610', '0915-0917', '1001-1007'],
  2025: ['0101', '0128-0204', '0404-0406', '0501-0505', '0531-0602', '1001-1008'],
  2026: ['0101-0103', '0215-0223', '0404-0406', '0501-0505', '0619-0621', '0925-0927', '1001-1007'],
  2027: ['0101-0103', '0205-0213', '0403-0405', '0501-0505', '0609', '0915', '1001-1007']
};

const HOLIDAY_SOURCES = [
  'https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master',
  'https://gcore.jsdelivr.net/gh/NateScarlet/holiday-cn@master',
  'https://fastly.jsdelivr.net/gh/NateScarlet/holiday-cn@master',
  'https://ghproxy.net/https://raw.githubusercontent.com/NateScarlet/holiday-cn/master'
];

function pad2(value) {
  return (value < 10 ? '0' : '') + value;
}

function monthDayKey(month, day) {
  return pad2(month) + pad2(day);
}

/** `#RRGGBB` / `RRGGBB` 归一化成大写 6 位；非法返回 null。 */
function normalizeHex(value) {
  if (typeof value !== 'string') {
    return null;
  }
  const text = value.trim().replace(/^#/, '').toUpperCase();
  return /^[0-9A-F]{6}$/.test(text) ? text : null;
}

/** 0..1 的透明度写成两位十六进制，拼进 `#RRGGBBAA`。 */
function hexAlpha(ratio) {
  const value = Math.round(Math.max(0, Math.min(1, ratio)) * 255);
  return (value < 16 ? '0' : '') + value.toString(16).toUpperCase();
}

/** 把 hex 按比例混向目标色；amount 为 0..1。 */
function mixHex(hex, target, amount) {
  const parse = function (value) {
    return [0, 2, 4].map(function (offset) {
      return parseInt(value.substring(offset, offset + 2), 16);
    });
  };
  const from = parse(hex);
  const to = parse(target);
  return from
    .map(function (channel, index) {
      const mixed = Math.round(channel + (to[index] - channel) * amount);
      const clamped = Math.max(0, Math.min(255, mixed));
      return (clamped < 16 ? '0' : '') + clamped.toString(16).toUpperCase();
    })
    .join('');
}

function relativeLuminance(hex) {
  const linear = [0, 2, 4].map(function (offset) {
    const channel = parseInt(hex.substring(offset, offset + 2), 16) / 255;
    return channel <= 0.03928
      ? channel / 12.92
      : Math.pow((channel + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function contrastRatio(a, b) {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** 保持色相，把前景色往黑/白推到与底色至少 4.5:1 的对比度。 */
function readableAccent(accent, background, dark) {
  const target = dark ? 'FFFFFF' : '000000';
  let candidate = accent;
  for (let step = 0; step <= 10; step += 1) {
    if (contrastRatio(candidate, background) >= 4.5) {
      return candidate;
    }
    candidate = mixHex(accent, target, (step + 1) / 10);
  }
  return target;
}

/** 内置安排打底，叠加存储里在线补到的年份（同一年份以存储为准）。 */
function mergeHolidays(stored) {
  const merged = {};
  const keys = Object.keys(BUILTIN_HOLIDAYS);
  for (let i = 0; i < keys.length; i += 1) {
    merged[keys[i]] = BUILTIN_HOLIDAYS[keys[i]].slice();
  }
  if (stored && typeof stored === 'object') {
    const years = Object.keys(stored);
    for (let i = 0; i < years.length; i += 1) {
      const year = years[i];
      const value = stored[year];
      if (Array.isArray(value) && value.length > 0) {
        merged[year] = value.filter(function (item) {
          return typeof item === 'string' && item.trim().length > 0;
        });
      } else if (typeof value === 'string' && value.trim().length > 0) {
        merged[year] = value
          .split(',')
          .map(function (item) {
            return item.trim();
          })
          .filter(function (item) {
            return item.length > 0;
          });
      }
    }
  }
  return merged;
}

function isHoliday(year, month, day, ranges) {
  const list = ranges[String(year)];
  if (!Array.isArray(list) || list.length === 0) {
    return false;
  }
  const key = monthDayKey(month, day);
  for (let i = 0; i < list.length; i += 1) {
    const range = list[i];
    const dash = range.indexOf('-');
    if (dash < 0) {
      if (range === key) {
        return true;
      }
      continue;
    }
    const start = range.substring(0, dash);
    const end = range.substring(dash + 1);
    if (start <= end) {
      if (key >= start && key <= end) {
        return true;
      }
    } else if (key >= start || key <= end) {
      // 跨年的区间（极少见）分段判断。
      return true;
    }
  }
  return false;
}

/** 周一至周五且不是法定节假日才算工作日（补班日落在周末，不影响判定）。 */
function isWorkday(year, month, day, weekday, ranges) {
  if (weekday === 0 || weekday === 6) {
    return false;
  }
  return !isHoliday(year, month, day, ranges);
}

/** 北京时间的墙上读数；返回对象的字段按 UTC 语义取值。 */
function beijingFields(ms) {
  const date = new Date(ms + BEIJING_OFFSET_MS);
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    weekday: date.getUTCDay(),
    minute: date.getUTCHours() * 60 + date.getUTCMinutes()
  };
}

function isPeak(ms, ranges) {
  const bj = beijingFields(ms);
  if (!isWorkday(bj.year, bj.month, bj.day, bj.weekday, ranges)) {
    return false;
  }
  for (let i = 0; i < PEAK_WINDOWS.length; i += 1) {
    const window = PEAK_WINDOWS[i];
    if (bj.minute >= window[0] && bj.minute < window[1]) {
      return true;
    }
  }
  return false;
}

/** 下一次切换的真实 UTC 毫秒；切换只会落在工作日的四个边界点上。 */
function nextSwitchAt(ms, ranges) {
  const bj = beijingFields(ms);
  const beijingMs = ms + BEIJING_OFFSET_MS;
  for (let offset = 0; offset <= 60; offset += 1) {
    const day = new Date(Date.UTC(bj.year, bj.month - 1, bj.day + offset));
    const year = day.getUTCFullYear();
    const month = day.getUTCMonth() + 1;
    const date = day.getUTCDate();
    if (!isWorkday(year, month, date, day.getUTCDay(), ranges)) {
      continue;
    }
    for (let i = 0; i < PEAK_WINDOWS.length; i += 1) {
      const minutes = [PEAK_WINDOWS[i][0], PEAK_WINDOWS[i][1]];
      for (let j = 0; j < minutes.length; j += 1) {
        const minute = minutes[j];
        const candidate = Date.UTC(
          year,
          month - 1,
          date,
          Math.floor(minute / 60),
          minute % 60
        );
        if (candidate > beijingMs) {
          return candidate - BEIJING_OFFSET_MS;
        }
      }
    }
  }
  // 理论上不可达：不可能连续 60 天都是法定节假日。
  return Date.UTC(bj.year, bj.month - 1, bj.day + 61, 9) - BEIJING_OFFSET_MS;
}

/** 上一次切换的真实 UTC 毫秒；用于算当前时段走了多少。 */
function previousSwitchAt(ms, ranges) {
  const bj = beijingFields(ms);
  const beijingMs = ms + BEIJING_OFFSET_MS;
  for (let offset = 0; offset >= -60; offset -= 1) {
    const day = new Date(Date.UTC(bj.year, bj.month - 1, bj.day + offset));
    const year = day.getUTCFullYear();
    const month = day.getUTCMonth() + 1;
    const date = day.getUTCDate();
    if (!isWorkday(year, month, date, day.getUTCDay(), ranges)) {
      continue;
    }
    const minutes = [18 * 60, 14 * 60, 12 * 60, 9 * 60];
    for (let i = 0; i < minutes.length; i += 1) {
      const minute = minutes[i];
      const candidate = Date.UTC(
        year,
        month - 1,
        date,
        Math.floor(minute / 60),
        minute % 60
      );
      if (candidate <= beijingMs) {
        return candidate - BEIJING_OFFSET_MS;
      }
    }
  }
  return ms - 24 * 60 * 60 * 1000;
}

/** 把切换时刻格式化成北京时间，供设置页直接展示。 */
function formatBeijing(ms) {
  const date = new Date(ms + BEIJING_OFFSET_MS);
  return (
    date.getUTCFullYear() +
    '-' +
    pad2(date.getUTCMonth() + 1) +
    '-' +
    pad2(date.getUTCDate()) +
    ' ' +
    pad2(date.getUTCHours()) +
    ':' +
    pad2(date.getUTCMinutes()) +
    '（北京时间）'
  );
}

function holidaySummary(ranges) {
  const years = Object.keys(ranges).sort();
  return '已收录 ' + years.join('、') + ' 年的法定节假日安排。';
}

function holidayHint(state) {
  if (state.updating) {
    return '正在获取最新安排…';
  }
  if (state.error) {
    return state.error;
  }
  return '新年份的安排公布后可以在这里补一次，失败时继续用内置数据。';
}

async function readColors() {
  const stored = await plugin.storage.get(STORAGE_COLORS);
  const map = stored && typeof stored === 'object' ? stored : {};
  return {
    offPeakColor: normalizeHex(map.offPeakColor) || DEFAULT_OFF_PEAK,
    peakColor: normalizeHex(map.peakColor) || DEFAULT_PEAK
  };
}

async function readHolidays() {
  return mergeHolidays(await plugin.storage.get(STORAGE_HOLIDAYS));
}

/** 宿主表面色：优先用宿主给的真实 surface，缺失时回落到 Material 3 默认值。 */
function readSurface(params, dark) {
  const raw =
    params && typeof params.surface === 'string' ? params.surface : null;
  const normalized = raw ? normalizeHex(raw) : null;
  return normalized || (dark ? '101418' : 'F7F9FF');
}

/** 卡片状态：时段、配色、下一次切换时间戳与展示文案。 */
function buildState(ms, ranges, colors, brightness, surface) {
  const peak = isPeak(ms, ranges);
  const switchAt = nextSwitchAt(ms, ranges);
  const previousAt = previousSwitchAt(ms, ranges);
  const span = Math.max(1, switchAt - previousAt);
  const elapsed = Math.min(Math.max(ms - previousAt, 0), span);
  const accent = peak ? colors.peakColor : colors.offPeakColor;
  const dark = brightness === 'dark';
  // 卡片底色 = 一层半透明强调色，直接叠在宿主真实的卡片表面上。
  //
  // 之前是把强调色按 10% / 22% 混进不透明的表面色再整块铺上去，等于用
  // 一层"假底色"盖住卡片：既不透出宿主的圆角、边框和阴影，颜色也被冲得
  // 又白又灰。现在输出 `#RRGGBBAA`，让红色/绿色以半透明的方式渗出，
  // 像一层有质感的玻璃膜，明暗主题各自取合适的浓度。
  const base = normalizeHex(surface) || (dark ? '101418' : 'F7F9FF');
  const tintRatio = dark ? 0.3 : 0.22;
  // 半透明色叠在 base 上的实际观感，用来算文字对比度。
  const tinted = mixHex(base, accent, tintRatio);
  const readable = readableAccent(accent, tinted, dark);
  const background = accent + hexAlpha(tintRatio);
  const headline = peak ? '高峰时段' : '空闲时段';
  const detail = peak
    ? '当前按高峰价格计费。'
    : '当前是空闲时段，价格为高峰的一半。';
  const switchText = '切换于 ' + formatBeijing(switchAt);
  return {
    isPeak: peak,
    tone: peak ? 'warning' : 'success',
    icon: peak ? 'warning' : 'success',
    accent: '#' + readable,
    background: '#' + background,
    progress: Math.round((elapsed / span) * 1000) / 1000,
    headline: headline,
    detail: detail,
    remainingLabel: peak ? '距离进入空闲时段' : '距离进入高峰时段',
    switchAt: switchAt,
    switchText: switchText,
    // 悬停提示：比卡片正文更完整的动态说明，避免紧凑态截断信息。
    tooltip: headline + '\n' + detail + '\n' + switchText
  };
}

async function buildSettingsState(colors, ranges, extra, brightness, surface) {
  const state = buildState(Date.now(), ranges, colors, brightness, surface);
  state.holidaySummary = holidaySummary(ranges);
  state.holidayHint = holidayHint(extra || {});
  return state;
}

/** 把 holiday-cn 的年度 JSON 压成 `MMDD-MMDD` 区间列表。 */
function parseHolidayRanges(body) {
  let decoded;
  try {
    decoded = JSON.parse(body);
  } catch (error) {
    return null;
  }
  if (!decoded || !Array.isArray(decoded.days)) {
    return null;
  }
  const days = [];
  for (let i = 0; i < decoded.days.length; i += 1) {
    const item = decoded.days[i];
    if (!item || item.isOffDay !== true || typeof item.date !== 'string') {
      continue;
    }
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(item.date);
    if (match) {
      days.push({
        key: match[2] + match[3],
        time: Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
      });
    }
  }
  if (days.length === 0) {
    return null;
  }
  days.sort(function (a, b) {
    return a.time - b.time;
  });
  const dayMs = 24 * 60 * 60 * 1000;
  const ranges = [];
  let start = days[0];
  let end = days[0];
  for (let i = 1; i < days.length; i += 1) {
    const day = days[i];
    if (day.time - end.time === dayMs) {
      end = day;
      continue;
    }
    ranges.push(start.key === end.key ? start.key : start.key + '-' + end.key);
    start = day;
    end = day;
  }
  ranges.push(start.key === end.key ? start.key : start.key + '-' + end.key);
  return ranges;
}

async function fetchYear(year) {
  for (let i = 0; i < HOLIDAY_SOURCES.length; i += 1) {
    try {
      const response = await plugin.network.get(
        HOLIDAY_SOURCES[i] + '/' + year + '.json'
      );
      if (!response || response.status !== 200) {
        continue;
      }
      const ranges = parseHolidayRanges(response.body);
      if (ranges && ranges.length > 0) {
        return ranges;
      }
    } catch (error) {
      // 单个来源失败（超时/证书/断网）只换下一个来源。
    }
  }
  return null;
}

async function updateHolidays() {
  const ranges = await readHolidays();
  const now = beijingFields(Date.now());
  const wanted = [now.year, now.year + 1];
  const missing = wanted.filter(function (year) {
    return !ranges[String(year)];
  });
  if (missing.length === 0) {
    return { missing: [], saved: {} };
  }
  const saved = {};
  for (let i = 0; i < missing.length; i += 1) {
    const year = missing[i];
    const fetched = await fetchYear(year);
    if (fetched) {
      saved[String(year)] = fetched;
      ranges[String(year)] = fetched;
    }
  }
  if (Object.keys(saved).length > 0) {
    const stored = (await plugin.storage.get(STORAGE_HOLIDAYS)) || {};
    const merged = {};
    const keys = Object.keys(stored);
    for (let i = 0; i < keys.length; i += 1) {
      merged[keys[i]] = stored[keys[i]];
    }
    const years = Object.keys(saved);
    for (let i = 0; i < years.length; i += 1) {
      merged[years[i]] = saved[years[i]];
    }
    await plugin.storage.set(STORAGE_HOLIDAYS, merged);
  }
  return { missing: missing, saved: saved };
}

globalThis.pluginActions = {
  /** 卡片定时动作：只返回状态，调用方按 tick 间隔触发。 */
  async status(params) {
    // `at` 只给调试 / 单测用；宿主 tick 不会传，正常走当前时间。
    const now =
      params && typeof params.at === 'number' ? params.at : Date.now();
    const brightness = params && params.brightness === 'dark' ? 'dark' : 'light';
    const surface = readSurface(params, brightness === 'dark');
    return {
      state: buildState(
        now,
        await readHolidays(),
        await readColors(),
        brightness,
        surface
      )
    };
  },

  /** 设置页打开：回填配色与节假日状态。 */
  async load(params) {
    const brightness = params && params.brightness === 'dark' ? 'dark' : 'light';
    const surface = readSurface(params, brightness === 'dark');
    const colors = await readColors();
    const ranges = await readHolidays();
    return {
      state: await buildSettingsState(
        colors,
        ranges,
        undefined,
        brightness,
        surface
      ),
      form: { offPeakColor: colors.offPeakColor, peakColor: colors.peakColor }
    };
  },

  /** 保存配色：非法值直接拒绝，不改已经生效的颜色。 */
  async save(params) {
    const offPeak = normalizeHex(params && params.offPeakColor);
    const peak = normalizeHex(params && params.peakColor);
    if (!offPeak || !peak) {
      return {
        ok: false,
        code: 'invalid_color',
        message: '颜色必须是 6 位十六进制，例如 16A34A'
      };
    }
    const brightness = params && params.brightness === 'dark' ? 'dark' : 'light';
    const surface = readSurface(params, brightness === 'dark');
    const colors = { offPeakColor: offPeak, peakColor: peak };
    await plugin.storage.set(STORAGE_COLORS, colors);
    const ranges = await readHolidays();
    return {
      state: buildState(Date.now(), ranges, colors, brightness, surface),
      form: { offPeakColor: offPeak, peakColor: peak },
      toast: '配色已保存'
    };
  },

  /** 在线补齐当年与次年的放假安排；拿不到就继续用内置数据。 */
  async 'holidays.update'(params) {
    const brightness = params && params.brightness === 'dark' ? 'dark' : 'light';
    const surface = readSurface(params, brightness === 'dark');
    const result = await updateHolidays();
    const ranges = await readHolidays();
    const colors = await readColors();
    const extra = { updating: false };
    if (result.missing.length > 0 && Object.keys(result.saved).length === 0) {
      extra.error = '没能获取最新安排，继续使用内置数据';
    }
    return {
      ok: extra.error ? false : true,
      code: extra.error ? 'holidays_unavailable' : null,
      message: extra.error || null,
      toast: extra.error
        ? extra.error
        : Object.keys(result.saved).length > 0
          ? '节假日数据已更新'
          : '节假日数据已经是最新的',
      state: await buildSettingsState(
        colors,
        ranges,
        extra,
        brightness,
        surface
      )
    };
  }
};
