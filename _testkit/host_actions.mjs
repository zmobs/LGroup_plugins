import { clone } from './harness.mjs';

function failure(code, message) {
  return { ok: false, code, message, state: {}, form: {} };
}

function success(state, extra = {}) {
  return { ok: true, state, form: {}, ...extra };
}

const PLAY_MODE_CYCLE = ['sequence', 'loopAll', 'loopOne', 'shuffle'];

function nextPlayMode(mode) {
  const index = PLAY_MODE_CYCLE.indexOf(mode);
  if (index < 0) {
    return 'loopAll';
  }
  return PLAY_MODE_CYCLE[(index + 1) % PLAY_MODE_CYCLE.length];
}

function currentIndexBounds(index, length) {
  if (!length) {
    return 0;
  }
  return ((index % length) + length) % length;
}

export function createAudioPlaybackHost(options = {}) {
  let initialized = false;
  let playing = false;
  let volume = typeof options.volume === 'number' ? options.volume : 1;
  let playMode = options.playMode || 'loopAll';
  let positionMs = 0;
  let durationMs = options.durationMs ?? 180000;
  let queue = [];
  let index = 0;

  const currentUri = () =>
    queue.length && index >= 0 && index < queue.length ? queue[index] : '';

  const state = () => ({
    initialized,
    playing,
    volume,
    positionMs,
    durationMs,
    currentItemId: currentUri(),
    currentUri: currentUri(),
    playMode,
    queueUris: clone(queue) || [],
    queueLength: queue.length,
  });

  const result = (extraState = {}) => ({
    ok: true,
    state: { ...state(), ...extraState },
    form: {},
  });

  const actions = {
    'audio.playback.status': () => result(),
    'audio.playback.play': (params) => {
      if (!Array.isArray(params.items) || !params.items.length) {
        return failure('bad_params', 'items 必须是非空条目数组');
      }
      const start = Number(params.startIndex ?? 0);
      if (!Number.isInteger(start) || start < 0 || start >= params.items.length) {
        return failure('bad_params', 'startIndex 超出队列范围');
      }
      const startPosition = Number(params.positionMs ?? 0);
      if (!Number.isFinite(startPosition) || startPosition < 0) {
        return failure('bad_params', 'positionMs 必须是非负整数');
      }
      initialized = true;
      playing = true;
      queue = clone(params.items);
      index = start;
      positionMs = Math.floor(startPosition);
      return result();
    },
    'audio.playback.toggle': () => {
      if (!initialized) {
        return failure('not_playing', '当前没有可暂停的播放队列');
      }
      playing = !playing;
      return result();
    },
    'audio.playback.stop': () => {
      if (!initialized) {
        return failure('not_playing', '当前没有可暂停的播放队列');
      }
      playing = false;
      positionMs = 0;
      return result();
    },
    'audio.playback.seek': (params) => {
      const position = Number(params.positionMs);
      if (!Number.isFinite(position) || position < 0) {
        return failure('bad_params', 'positionMs 必须是非负整数');
      }
      if (!initialized) {
        return failure('not_playing', '当前没有可定位的播放队列');
      }
      positionMs = Math.floor(position);
      return result();
    },
    'audio.playback.set_volume': (params) => {
      const next = Number(params.volume);
      if (!Number.isFinite(next) || next < 0 || next > 1) {
        return failure('bad_params', 'volume 需在 0~1 之间');
      }
      initialized = true;
      volume = next;
      return result();
    },
    'audio.playback.next': () => {
      if (!initialized) {
        return failure('not_playing', '当前没有可切换的播放队列');
      }
      if (queue.length) {
        index = currentIndexBounds(index + 1, queue.length);
        positionMs = 0;
      }
      return result();
    },
    'audio.playback.previous': () => {
      if (!initialized) {
        return failure('not_playing', '当前没有可切换的播放队列');
      }
      if (queue.length) {
        index = currentIndexBounds(index - 1, queue.length);
        positionMs = 0;
      }
      return result();
    },
    'audio.playback.cycle_play_mode': () => {
      if (!initialized) {
        return failure('not_playing', '当前没有正在使用的播放器');
      }
      playMode = nextPlayMode(playMode);
      return result();
    },
  };

  return {
    actions,
    state,
    currentUri,
    queue: () => clone(queue),
    advanceToNext() {
      if (!queue.length) {
        return state();
      }
      index = currentIndexBounds(index + 1, queue.length);
      positionMs = 0;
      return state();
    },
    setPosition(ms) {
      positionMs = Math.max(0, Math.floor(Number(ms) || 0));
      return state();
    },
    finishPlayback() {
      playing = false;
      return state();
    },
    setInitialized(value) {
      initialized = Boolean(value);
    },
  };
}

export function createLibraryHost(options = {}) {
  let nextId = options.startId ?? 1;
  const items = [];
  const metadataByUri = new Map(
    Object.entries(clone(options.metadata) || {}),
  );
  const lyricsByUri = new Map(Object.entries(clone(options.lyrics) || {}));
  const lyricSources = options.lyricSources || {};

  function addTrack(track) {
    const id = track.id || `item_${nextId++}`;
    const uri =
      track.uri ||
      `library://item/${id}`;
    const entry = {
      id,
      uri,
      fileName: track.fileName || `${id}.mp3`,
      note: track.note || '',
      durationMs: Number(track.durationMs) || 0,
      sizeBytes: Number(track.sizeBytes) || 1024,
      importedAt: Number(track.importedAt) || 1000,
      mediaKind: 'audio',
      filePath: track.filePath || `C:/library/${id}.mp3`,
    };
    items.push(entry);
    return entry;
  }

  for (const track of options.tracks || []) {
    addTrack(track);
  }

  const findItem = (ref) => {
    const raw = String(ref || '');
    const id = raw.startsWith('library://item/')
      ? raw.slice('library://item/'.length)
      : raw;
    return items.find((entry) => entry.id === id || entry.uri === raw);
  };

  const actions = {
    'library.items.list': (params) => {
      const limit = Number(params.limit) || 100;
      const offset = Number(params.offset) || 0;
      const page = items.slice(offset, offset + limit);
      return success({
        items: clone(page),
        hasMore: offset + page.length < items.length,
        total: items.length,
      });
    },
    'library.item.metadata': (params) => {
      const raw = String(params.uri || '');
      const item = findItem(raw);
      const metadata =
        metadataByUri.get(raw) ||
        (item && metadataByUri.get(item.uri)) ||
        (item && metadataByUri.get(item.id)) ||
        null;
      return success({
        metadata: metadata ? clone(metadata) : null,
        coverUri: metadata && metadata.coverUri ? metadata.coverUri : '',
        lyrics: clone(
          lyricsByUri.get(raw) ||
            (item && lyricsByUri.get(item.uri)) ||
            [],
        ),
        lyricSource:
          lyricSources[raw] ||
          (item && lyricSources[item.uri]) ||
          '',
      });
    },
    'library.item.import': (params) => {
      const paths = Array.isArray(params.paths) ? params.paths : [];
      const added = [];
      let duplicates = 0;
      for (const path of paths) {
        const existing = items.find((entry) => entry.filePath === path);
        if (existing) {
          duplicates += 1;
          added.push(clone(existing));
          continue;
        }
        const name = String(path).split(/[\\/]/).pop() || 'audio.mp3';
        added.push(clone(addTrack({ fileName: name, filePath: path })));
      }
      return success({
        added: paths.length - duplicates,
        duplicates,
        skipped: 0,
        failed: 0,
        errors: [],
        items: added,
        summary: `新增 ${paths.length - duplicates} 首，跳过重复 ${duplicates} 首`,
      });
    },
    'library.item.resolve': (params) => {
      const paths = Array.isArray(params.paths) ? params.paths : [];
      return success({
        entries: paths.map((path) => {
          const item = items.find((entry) => entry.filePath === path);
          return { path, item: item ? clone(item) : null };
        }),
      });
    },
    'library.item.delete': (params) => {
      const item = findItem(params.uri);
      if (!item) {
        return failure('not_found', '条目不存在');
      }
      const position = items.indexOf(item);
      items.splice(position, 1);
      return success({ deleted: item.id });
    },
  };

  return {
    actions,
    items: () => clone(items),
    addTrack,
    findItem,
  };
}

export function createFilePickerHost(options = {}) {
  return {
    actions: {
      'ui.pick_file': (params) => {
        if (options.cancelled) {
          return success({ pickedCancelled: true });
        }
        if (Array.isArray(options.paths)) {
          return success({ pickedPaths: clone(options.paths) });
        }
        if (typeof params.path === 'string' && params.path) {
          return success({ pickedPath: params.path });
        }
        return failure('unsupported_test_action', '文件选择器未配置测试路径');
      },
    },
  };
}

export function createBrowserHost(options = {}) {
  let opened = false;
  let url = '';
  let title = '';
  let isLoading = false;
  let canGoBack = false;
  let canGoForward = false;
  let engine = options.engine || 'CEF';
  let cefAvailable = options.cefAvailable !== false;

  const state = () => ({
    opened,
    url,
    title,
    isLoading,
    canGoBack,
    canGoForward,
  });

  const result = (extraState = {}) => ({
    ok: true,
    state: { ...state(), ...extraState },
    form: {},
  });

  const actions = {
    'browser.status': () => ({
      ok: true,
      state: {
        engine,
        cefAvailable,
        cefComponentInstalled: cefAvailable,
        cefSupported: cefAvailable,
      },
      form: {},
    }),
    'browser.state': () => result(),
    'browser.open': (params) => {
      if (!params || typeof params.url !== 'string' || !params.url.trim()) {
        return failure('bad_params', '缺少 url');
      }
      opened = true;
      url = params.url.trim();
      title = typeof params.title === 'string' ? params.title : '';
      isLoading = true;
      canGoBack = false;
      canGoForward = false;
      return result();
    },
    'browser.navigate': (params) => {
      if (!opened) {
        return failure('browser_not_open', '浏览器尚未打开');
      }
      if (!params || typeof params.url !== 'string' || !params.url.trim()) {
        return failure('bad_params', '缺少 url');
      }
      url = params.url.trim();
      isLoading = true;
      canGoForward = false;
      return result();
    },
    'browser.close': () => {
      opened = false;
      isLoading = false;
      canGoBack = false;
      canGoForward = false;
      return result();
    },
    'browser.history': (params) => {
      if (!opened) {
        return failure('browser_not_open', '浏览器尚未打开');
      }
      const op = params && params.op;
      if (op !== 'back' && op !== 'forward' && op !== 'reload') {
        return failure('bad_params', 'op 只支持 back / forward / reload');
      }
      if (op === 'reload') {
        isLoading = true;
      }
      return result({ historyOp: op });
    },
  };

  return {
    actions,
    state,
    setLoading(value) {
      isLoading = Boolean(value);
      return state();
    },
    setTitle(value) {
      title = String(value || '');
      return state();
    },
    setHistory({ back, forward } = {}) {
      if (typeof back === 'boolean') {
        canGoBack = back;
      }
      if (typeof forward === 'boolean') {
        canGoForward = forward;
      }
      return state();
    },
    simulateClosed() {
      opened = false;
      isLoading = false;
      canGoBack = false;
      canGoForward = false;
      return state();
    },
  };
}

export function mergeHostActions(...sources) {
  const merged = {};
  for (const source of sources) {
    if (!source) {
      continue;
    }
    const actions = source.actions || source;
    for (const [key, handler] of Object.entries(actions)) {
      merged[key] = handler;
    }
  }
  return merged;
}
