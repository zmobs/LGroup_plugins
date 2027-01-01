// 中国大陆-法定工作日：能力提供者 + 观测点采集。
//
// 宿主 `calendar.dataset.fetch` 负责抓取、验签与数据包校验；本脚本只实现
// 「哪些天是工作日 / 放假日 / 休息日」的业务规则，并导出观测点指标。

const DATASET_ID = 'cn-workday';
const CALENDAR_ID = 'cn-workday';
const TITLE = '中国大陆-法定工作日';
const TIMEZONE = 'Asia/Shanghai';
const TZ_OFFSET_MS = 8 * 60 * 60 * 1000;
const MAX_SNAPSHOT_DAYS = 3800;
const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function pad2(value) {
  return (value < 10 ? '0' : '') + value;
}

function dateKey(year, month, day) {
  return String(year) + '-' + pad2(month) + '-' + pad2(day);
}

function parseDateKey(text) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text));
  if (!match) {
    return null;
  }
  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3])
  };
}

function dateSetFromList(list) {
  const map = {};
  if (!Array.isArray(list)) {
    return map;
  }
  for (let i = 0; i < list.length; i += 1) {
    const text = String(list[i]);
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
      map[text] = true;
    }
  }
  return map;
}

function daysBetween(startKey, endKey) {
  const start = parseDateKey(startKey);
  const end = parseDateKey(endKey);
  if (!start || !end) {
    return -1;
  }
  const startMs = Date.UTC(start.year, start.month - 1, start.day);
  const endMs = Date.UTC(end.year, end.month - 1, end.day);
  return Math.floor((endMs - startMs) / (24 * 60 * 60 * 1000));
}

function beijingToday() {
  const wall = new Date(Date.now() + TZ_OFFSET_MS);
  return {
    year: wall.getUTCFullYear(),
    month: wall.getUTCMonth() + 1,
    day: wall.getUTCDate(),
    key: dateKey(wall.getUTCFullYear(), wall.getUTCMonth() + 1, wall.getUTCDate())
  };
}

function addDays(year, month, day, offset) {
  const date = new Date(Date.UTC(year, month - 1, day + offset));
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    weekday: date.getUTCDay(),
    key: dateKey(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate())
  };
}

/** 统一口径：补班日优先算工作日，放假日算休息，其余按周一至周五。 */
function classifyDay(key, weekday, holidays, workdays) {
  if (workdays[key]) {
    return 'workday';
  }
  if (holidays[key]) {
    return 'holiday';
  }
  return weekday !== 0 && weekday !== 6 ? 'workday' : 'rest';
}

async function loadDataset(refresh) {
  try {
    const response = await plugin.call('calendar.dataset.fetch', {
      datasetId: DATASET_ID,
      refresh: refresh === true
    });
    if (!response || !response.ok || !response.state || !response.state.dataset) {
      return null;
    }
    const dataset = response.state.dataset;
    if (!dataset || !Array.isArray(dataset.holidays) || !Array.isArray(dataset.workdays)) {
      return null;
    }
    return dataset;
  } catch (error) {
    return null;
  }
}

function effectiveCoverage(dataset, today) {
  let start = typeof dataset.coverageStart === 'string' ? dataset.coverageStart : '';
  let end = typeof dataset.coverageEnd === 'string' ? dataset.coverageEnd : '';
  if (parseDateKey(start) === null || parseDateKey(end) === null) {
    return null;
  }
  // 兜底数据的覆盖期是 2000–2100，快照按当前年份前后收敛，避免超大结果。
  const fallback = dataset.version === 'weekday-fallback';
  if (fallback || daysBetween(start, end) > MAX_SNAPSHOT_DAYS) {
    start = dateKey(today.year - 1, 1, 1);
    end = dateKey(today.year + 2, 12, 31);
  }
  if (start > end) {
    return null;
  }
  return { start: start, end: end };
}

function buildSnapshot(dataset, today) {
  const coverage = effectiveCoverage(dataset, today);
  if (!coverage) {
    return null;
  }
  const holidays = dateSetFromList(dataset.holidays);
  const workdays = dateSetFromList(dataset.workdays);
  const start = parseDateKey(coverage.start);
  const end = parseDateKey(coverage.end);
  const days = {};
  let cursor = new Date(Date.UTC(start.year, start.month - 1, start.day));
  const endMs = Date.UTC(end.year, end.month - 1, end.day);
  while (cursor.getTime() <= endMs) {
    const year = cursor.getUTCFullYear();
    const month = cursor.getUTCMonth() + 1;
    const day = cursor.getUTCDate();
    const key = dateKey(year, month, day);
    days[key] = classifyDay(key, cursor.getUTCDay(), holidays, workdays);
    cursor = new Date(cursor.getTime() + 24 * 60 * 60 * 1000);
  }
  return {
    calendarId: CALENDAR_ID,
    title: TITLE,
    timezone: TIMEZONE,
    version: typeof dataset.version === 'string' ? dataset.version : '',
    coverageStart: coverage.start,
    coverageEnd: coverage.end,
    days: days,
    holidays: dataset.holidays,
    workdays: dataset.workdays
  };
}

function describeCalendar() {
  return {
    calendarId: CALENDAR_ID,
    title: TITLE,
    timezone: TIMEZONE
  };
}

function nextWorkdayText(snapshot, today) {
  for (let offset = 0; offset <= 60; offset += 1) {
    const info = addDays(today.year, today.month, today.day, offset);
    const kind = snapshot.days[info.key];
    if (kind !== 'workday') {
      continue;
    }
    const label = WEEKDAY_LABELS[info.weekday];
    if (offset === 0) {
      return '今天 · ' + label;
    }
    if (offset === 1) {
      return '明天 · ' + label;
    }
    return pad2(info.month) + '-' + pad2(info.day) + ' ' + label + ' · ' + offset + ' 天后';
  }
  return '暂无数据';
}

function nextHolidayText(snapshot, today) {
  const holidays = snapshot.holidays.filter(function (key) {
    return typeof key === 'string' && key >= today.key;
  });
  holidays.sort();
  if (holidays.length === 0) {
    return '暂无数据';
  }
  const key = holidays[0];
  const info = parseDateKey(key);
  if (!info) {
    return key;
  }
  const weekday = new Date(Date.UTC(info.year, info.month - 1, info.day)).getUTCDay();
  return key + ' ' + WEEKDAY_LABELS[weekday];
}

function collectMetrics(snapshot, today) {
  const kind = snapshot.days[today.key] || 'rest';
  const todayText =
    kind === 'workday' ? '工作日' : kind === 'holiday' ? '法定节假日' : '休息日';
  return {
    nextWorkday: nextWorkdayText(snapshot, today),
    'today.isWorkday': todayText,
    coverageEnd: snapshot.coverageEnd,
    dataVersion: snapshot.version,
    nextHoliday: nextHolidayText(snapshot, today)
  };
}

globalThis.pluginActions = {
  /** 工作日能力入口：describe / snapshot。 */
  async 'calendar.workday'(params) {
    const op = params && typeof params.op === 'string' ? params.op : '';
    if (op === 'describe') {
      return { state: { calendars: [describeCalendar()] } };
    }
    if (op === 'snapshot') {
      const calendarId =
        params && typeof params.calendarId === 'string' ? params.calendarId : '';
      if (calendarId && calendarId !== CALENDAR_ID) {
        return {
          ok: false,
          code: 'calendar_unknown',
          message: '本插件只提供 ' + CALENDAR_ID,
          state: {}
        };
      }
      const dataset = await loadDataset(params && params.refresh === true);
      if (!dataset) {
        return {
          ok: false,
          code: 'dataset_unavailable',
          message: '尚未取得已验签的日历数据集',
          state: {}
        };
      }
      const today = beijingToday();
      const snapshot = buildSnapshot(dataset, today);
      if (!snapshot) {
        return {
          ok: false,
          code: 'dataset_invalid',
          message: '日历数据集覆盖范围不合法',
          state: {}
        };
      }
      return { state: snapshot };
    }
    return {
      ok: false,
      code: 'invalid_params',
      message: '只支持 describe / snapshot',
      state: {}
    };
  },

  /** 观测点采集：输出指标，同时导出结构化数据供依赖方读取。 */
  async 'workday.collect'(params) {
    const dataset = await loadDataset(params && params.refresh === true);
    if (!dataset) {
      return {
        ok: false,
        code: 'dataset_unavailable',
        message: '尚未取得已验签的日历数据集',
        state: {}
      };
    }
    const today = beijingToday();
    const snapshot = buildSnapshot(dataset, today);
    if (!snapshot) {
      return {
        ok: false,
        code: 'dataset_invalid',
        message: '日历数据集覆盖范围不合法',
        state: {}
      };
    }
    const metrics = collectMetrics(snapshot, today);
    return {
      state: {
        metrics: metrics,
        data: {
          calendarId: snapshot.calendarId,
          title: snapshot.title,
          timezone: snapshot.timezone,
          version: snapshot.version,
          coverageStart: snapshot.coverageStart,
          coverageEnd: snapshot.coverageEnd,
          holidays: snapshot.holidays,
          workdays: snapshot.workdays
        }
      }
    };
  }
};
