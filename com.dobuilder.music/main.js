// 音乐插件：曲目全部来自宿主资料库（library.*），歌单只保存条目地址引用。
// 播放由宿主 audio.playback.* 完成；页面通过事件源 audio.playback 接收进度。

const STORAGE_PLAYLISTS = 'playlists';
const STORAGE_SELECTED = 'selectedPlaylistId';
const STORAGE_LAST_QUEUE = 'lastQueue';
const STORAGE_LAST_URI = 'lastUri';
const STORAGE_LAST_POSITION = 'lastPositionMs';
const PLAYBACK_SOURCE = 'audio.playback';
const TRACK_PAGE_SIZE = 100;

var cachedTracks = [];
var cachedHasMore = false;
var cachedMetaUri = '';
var cachedMeta = null;
var cachedLyrics = [];
var cachedLyricSource = '';
var lastSavedUri = '';
var lastSavedPositionMs = 0;

function emptyPlayback() {
  return {
    initialized: false,
    playing: false,
    volume: 1,
    positionMs: 0,
    durationMs: 0,
    currentItemId: '',
    currentUri: '',
    playMode: 'loopAll',
    queueUris: [],
    queueLength: 0
  };
}

function normalizePlayback(raw) {
  var source = raw && typeof raw === 'object' ? raw : {};
  return {
    initialized: source.initialized === true,
    playing: source.playing === true,
    volume: typeof source.volume === 'number' ? source.volume : 1,
    positionMs: Number(source.positionMs) || 0,
    durationMs: Number(source.durationMs) || 0,
    currentItemId: typeof source.currentItemId === 'string' ? source.currentItemId : '',
    currentUri: typeof source.currentUri === 'string' ? source.currentUri : '',
    playMode: typeof source.playMode === 'string' && source.playMode
      ? source.playMode
      : 'loopAll',
    queueUris: Array.isArray(source.queueUris) ? source.queueUris : [],
    queueLength: Number(source.queueLength) || 0
  };
}

function normalizePlaylists(raw) {
  var result = [];
  if (!Array.isArray(raw)) {
    return result;
  }
  for (var i = 0; i < raw.length; i += 1) {
    var entry = raw[i];
    if (!entry || typeof entry !== 'object') {
      continue;
    }
    var id = String(entry.id || '').trim();
    if (!id) {
      continue;
    }
    var uris = [];
    if (Array.isArray(entry.uris)) {
      for (var j = 0; j < entry.uris.length; j += 1) {
        var uri = entry.uris[j];
        if (typeof uri === 'string' && uri && uris.indexOf(uri) < 0) {
          uris.push(uri);
        }
      }
    }
    result.push({
      id: id,
      name: String(entry.name || '未命名歌单'),
      uris: uris
    });
  }
  return result;
}

function findPlaylist(playlists, id) {
  for (var i = 0; i < playlists.length; i += 1) {
    if (playlists[i].id === id) {
      return playlists[i];
    }
  }
  return null;
}

// 注意：QuickJS 桥只允许「非 async 函数直接返回宿主的 Promise」，
// 在嵌套的 async 函数里直接 await plugin.call / plugin.storage 会触发 native stack overflow。
function loadPlaylists() {
  return plugin.storage.get(STORAGE_PLAYLISTS).then(normalizePlaylists);
}

function savePlaylists(playlists) {
  return plugin.storage.set(STORAGE_PLAYLISTS, playlists).then(function () {
    return true;
  });
}

function loadSelectedId() {
  return plugin.storage.get(STORAGE_SELECTED).then(function (raw) {
    return typeof raw === 'string' && raw ? raw : 'all';
  });
}

function saveSelectedId(id) {
  return plugin.storage.set(STORAGE_SELECTED, String(id || 'all')).then(
    function () {
      return true;
    }
  );
}

function callHost(action, params) {
  var pending;
  try {
    pending = plugin.call(action, params || {});
  } catch (error) {
    return Promise.resolve({ ok: false, message: String(error) });
  }
  return Promise.resolve(pending).then(
    function (result) {
      if (result && typeof result === 'object') {
        return result;
      }
      return { ok: false, message: '宿主未返回结果' };
    },
    function (error) {
      return { ok: false, message: String(error) };
    }
  );
}

function formatDuration(ms) {
  var total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  var minutes = Math.floor(total / 60);
  var seconds = total % 60;
  return minutes + ':' + (seconds < 10 ? '0' + seconds : String(seconds));
}

function parseTracksResult(result) {
  if (!result.ok) {
      return { ok: false, message: result.message || '读取插件私有空间失败' };
  }
  var state = result.state || {};
  var items = Array.isArray(state.items) ? state.items : [];
  var tracks = [];
  for (var i = 0; i < items.length; i += 1) {
    var item = items[i];
    if (!item || typeof item.uri !== 'string' || !item.uri) {
      continue;
    }
    var fileName = String(item.fileName || '未命名音频');
    var note = typeof item.note === 'string' ? item.note : '';
    var durationMs = Number(item.durationMs) || 0;
    var metaParts = [];
    if (durationMs > 0) {
      metaParts.push(formatDuration(durationMs));
    }
    if (note) {
      metaParts.push(note);
    }
    tracks.push({
      id: String(item.id || ''),
      uri: item.uri,
      fileName: fileName,
      meta: metaParts.length ? metaParts.join(' · ') : '资料库音频'
    });
  }
  return {
    ok: true,
    tracks: tracks,
    hasMore: state.hasMore === true
  };
}

function fetchTracks(offset, limit) {
  var request = {
    mediaKind: 'audio',
    scope: 'own',
    limit: limit || TRACK_PAGE_SIZE
  };
  if (offset && offset > 0) {
    request.offset = offset;
  }
  return callHost('library.items.list', request).then(parseTracksResult);
}

function fetchPlayback() {
  return callHost('audio.playback.status', {}).then(function (result) {
    if (result.ok && result.state) {
      return normalizePlayback(result.state);
    }
    return emptyPlayback();
  });
}

function normalizeLyrics(raw) {
  var result = [];
  if (!Array.isArray(raw)) {
    return result;
  }
  for (var i = 0; i < raw.length; i += 1) {
    var line = raw[i];
    if (!line || typeof line !== 'object') {
      continue;
    }
    var timeMs = Number(line.timeMs) || 0;
    result.push({
      id: 'l' + i,
      timeMs: timeMs,
      text: String(line.text || ''),
      timeLabel: timeMs > 0 ? formatDuration(timeMs) : ''
    });
  }
  return result;
}

function fetchTrackMeta(uri) {
  if (!uri) {
    return Promise.resolve({ metadata: null, lyrics: [], lyricSource: '' });
  }
  return callHost('library.item.metadata', { uri: uri }).then(function (result) {
    if (!result.ok || !result.state) {
      return { metadata: null, lyrics: [], lyricSource: '' };
    }
    var metadata = result.state.metadata || null;
    if (metadata) {
      metadata = {
        title: metadata.title || '',
        artist: metadata.artist || '',
        album: metadata.album || '',
        albumArtist: metadata.albumArtist || '',
        durationMs: Number(metadata.durationMs) || 0,
        bitrate: Number(metadata.bitrate) || 0,
        sampleRate: Number(metadata.sampleRate) || 0,
        coverUri: String(result.state.coverUri || '')
      };
    }
    return {
      metadata: metadata,
      lyrics: normalizeLyrics(result.state.lyrics),
      lyricSource: String(result.state.lyricSource || '')
    };
  });
}

function loadLastPlayback() {
  return plugin.storage.get(STORAGE_LAST_QUEUE).then(function (queue) {
    return plugin.storage.get(STORAGE_LAST_URI).then(function (uri) {
      return plugin.storage.get(STORAGE_LAST_POSITION).then(function (pos) {
        var uris = [];
        if (Array.isArray(queue)) {
          for (var i = 0; i < queue.length; i += 1) {
            if (typeof queue[i] === 'string' && queue[i]) {
              uris.push(queue[i]);
            }
          }
        }
        return {
          queue: uris,
          uri: typeof uri === 'string' ? uri : '',
          positionMs: Number(pos) || 0
        };
      });
    });
  });
}

function saveLastPlayback(queue, uri, positionMs) {
  return plugin.storage
    .set(STORAGE_LAST_QUEUE, Array.isArray(queue) ? queue : [])
    .then(function () {
      return plugin.storage.set(STORAGE_LAST_URI, String(uri || ''));
    })
    .then(function () {
      return plugin.storage.set(
        STORAGE_LAST_POSITION,
        Math.max(0, Math.floor(Number(positionMs) || 0))
      );
    })
    .then(
      function () {
        return true;
      },
      function () {
        return false;
      }
    );
}

function playlistSummaries(playlists, tracks) {
  var known = {};
  for (var i = 0; i < tracks.length; i += 1) {
    known[tracks[i].uri] = true;
  }
  var result = [];
  for (var p = 0; p < playlists.length; p += 1) {
    var playlist = playlists[p];
    var count = 0;
    for (var u = 0; u < playlist.uris.length; u += 1) {
      if (known[playlist.uris[u]]) {
        count += 1;
      }
    }
    result.push({
      id: playlist.id,
      name: playlist.name,
      trackCount: count,
      label: playlist.name + '（' + count + ' 首）'
    });
  }
  return result;
}

async function buildState(playlists, selectedId, reloadTracks) {
  var list = playlists || await loadPlaylists();
  if (reloadTracks !== false) {
    var tracksResult = await fetchTracks(0, TRACK_PAGE_SIZE);
    if (!tracksResult.ok) {
      return { ok: false, message: tracksResult.message };
    }
    cachedTracks = tracksResult.tracks;
    cachedHasMore = tracksResult.hasMore;
  }
  var selected = typeof selectedId === 'string' ? selectedId : await loadSelectedId();
  if (!findPlaylist(list, selected)) {
    selected = 'all';
  }
  var playlist = findPlaylist(list, selected);
  var playback = await fetchPlayback();
  if (playback.currentUri && playback.currentUri !== cachedMetaUri) {
    var metaResult = await fetchTrackMeta(playback.currentUri);
    cachedMetaUri = playback.currentUri;
    cachedMeta = metaResult.metadata;
    cachedLyrics = metaResult.lyrics;
    cachedLyricSource = metaResult.lyricSource;
  } else if (!playback.currentUri && cachedMetaUri) {
    cachedMetaUri = '';
    cachedMeta = null;
    cachedLyrics = [];
    cachedLyricSource = '';
  }
  var lastPlayback = await loadLastPlayback();
  var lastUri = '';
  if (lastPlayback.queue.length && lastPlayback.uri) {
    var lastTrack = null;
    for (var t = 0; t < lastPlayback.queue.length; t += 1) {
      if (lastPlayback.queue[t] === lastPlayback.uri) {
        lastTrack = lastPlayback.uri;
        break;
      }
    }
    lastUri = lastTrack || lastPlayback.queue[0];
  }
  return {
    ok: true,
    state: {
      tracks: cachedTracks,
      trackCount: cachedTracks.length,
      hasMore: cachedHasMore,
      playback: playback,
      volume: playback.volume,
      trackMeta: cachedMeta,
      coverUri: cachedMeta && cachedMeta.coverUri ? cachedMeta.coverUri : '',
      hasCover: !!(cachedMeta && cachedMeta.coverUri),
      lyrics: cachedLyrics,
      lyricSource: cachedLyricSource,
      hasLyrics: cachedLyrics.length > 0,
      hasLastPlayback: !!lastUri,
      lastPlaybackLabel: lastUri
        ? '继续上次播放（' +
          formatDuration(lastPlayback.positionMs) +
          ' 处）'
        : '继续上次播放',
      playlists: playlistSummaries(list, cachedTracks),
      selectedPlaylistId: selected,
      selectedPlaylistName: playlist ? playlist.name : '',
      selectedLabel: playlist
        ? '当前歌单：' + playlist.name + '（点击曲目的「加入歌单」会加入到这里）'
        : '当前歌单：未选择（新建或「设为当前」后，可把曲目加入歌单）',
      hasPlaylistSelected: !!playlist
    }
  };
}

async function loadMoreTracks() {
  if (!cachedHasMore) {
    return { toast: '没有更多曲目了' };
  }
  var page = await fetchTracks(cachedTracks.length, TRACK_PAGE_SIZE);
  if (!page.ok) {
    return { ok: false, message: page.message };
  }
  var known = {};
  for (var i = 0; i < cachedTracks.length; i += 1) {
    known[cachedTracks[i].uri] = true;
  }
  for (var j = 0; j < page.tracks.length; j += 1) {
    if (!known[page.tracks[j].uri]) {
      known[page.tracks[j].uri] = true;
      cachedTracks.push(page.tracks[j]);
    }
  }
  cachedHasMore = page.hasMore;
  var built = await buildState(null, null, false);
  if (!built.ok) {
    return { ok: false, message: built.message };
  }
  return { state: built.state };
}

function stateWithPlayback(built, rawPlayback) {
  var playback = normalizePlayback(rawPlayback);
  built.state.playback = playback;
  built.state.volume = playback.volume;
  if (playback.queueUris.length > 0 && playback.currentUri) {
    built.state.hasLastPlayback = true;
    lastSavedUri = playback.currentUri;
    lastSavedPositionMs = playback.positionMs;
    saveLastPlayback(playback.queueUris, playback.currentUri, playback.positionMs);
  }
  return { state: built.state, form: { volume: playback.volume } };
}

async function startPlay(uris, startIndex, positionMs) {
  if (!uris || !uris.length) {
    return { toast: '没有可播放的曲目' };
  }
  var index = Math.max(0, Math.floor(Number(startIndex) || 0));
  if (index >= uris.length) {
    index = 0;
  }
  var request = {
    items: uris,
    startIndex: index
  };
  var startMs = Math.max(0, Math.floor(Number(positionMs) || 0));
  if (startMs > 0) {
    request.positionMs = startMs;
  }
  var result = await callHost('audio.playback.play', request);
  if (!result.ok) {
    return { ok: false, message: result.message || '播放失败' };
  }
  var built = await buildState();
  if (!built.ok) {
    return { ok: false, message: built.message };
  }
  return stateWithPlayback(built, result.state);
}

async function applyPlaybackResult(result, failureText) {
  if (!result.ok) {
    return { ok: false, message: result.message || failureText };
  }
  var built = await buildState();
  if (!built.ok) {
    return { ok: false, message: built.message };
  }
  return stateWithPlayback(built, result.state);
}

// 以资料库曲目列表作为播放队列，从指定曲目开始；列表里找不到时才退化为单曲队列。
async function playFromList(uri, positionMs) {
  var uris = [];
  var index = -1;
  for (var i = 0; i < cachedTracks.length; i += 1) {
    uris.push(cachedTracks[i].uri);
    if (cachedTracks[i].uri === uri) {
      index = i;
    }
  }
  if (index < 0) {
    var fresh = await fetchTracks(0, TRACK_PAGE_SIZE);
    if (fresh.ok) {
      cachedTracks = fresh.tracks;
      cachedHasMore = fresh.hasMore;
      uris = [];
      for (var j = 0; j < cachedTracks.length; j += 1) {
        uris.push(cachedTracks[j].uri);
        if (cachedTracks[j].uri === uri) {
          index = j;
        }
      }
    }
  }
  if (index < 0) {
    return await startPlay([uri], 0, positionMs);
  }
  return await startPlay(uris, index, positionMs);
}

async function openPathAndPlay(path) {
  var normalized = typeof path === 'string' ? path.trim() : '';
  if (!normalized) {
    return { ok: false, message: '缺少文件路径' };
  }
  var imported = await callHost('library.item.import', { paths: [normalized] });
  if (!imported.ok) {
    return { ok: false, message: imported.message || '导入音频失败' };
  }
  var uri = '';
  var items = imported.state && Array.isArray(imported.state.items)
    ? imported.state.items
    : [];
  for (var i = 0; i < items.length; i += 1) {
    if (items[i] && typeof items[i].uri === 'string' && items[i].uri) {
      uri = items[i].uri;
      break;
    }
  }
  if (!uri) {
    var resolved = await callHost('library.item.resolve', { paths: [normalized] });
    var entries = resolved.ok && resolved.state && Array.isArray(resolved.state.entries)
      ? resolved.state.entries
      : [];
    for (var j = 0; j < entries.length; j += 1) {
      var item = entries[j] && entries[j].item ? entries[j].item : null;
      if (item && typeof item.uri === 'string' && item.uri) {
        uri = item.uri;
        break;
      }
    }
  }
  if (!uri) {
    return { ok: false, message: '无法在资料库中定位该音频' };
  }
  var played = await playFromList(uri, 0);
  if (!played || !played.state) {
    return { ok: false, message: (played && played.message) || '播放失败' };
  }
  return {
    ok: true,
    uri: uri,
    playback: normalizePlayback(played.state.playback)
  };
}

function dashboardMusicState(rawPlayback) {
  var playback = normalizePlayback(rawPlayback);
  if (!playback.initialized || !playback.currentUri) {
    return {
      music: {
        empty: true,
        title: '',
        artist: '',
        progress: 0,
        time: '',
        playing: false,
        playIcon: 'play'
      }
    };
  }
  var title = '';
  var artist = '';
  for (var i = 0; i < cachedTracks.length; i += 1) {
    if (cachedTracks[i].uri === playback.currentUri) {
      title = cachedTracks[i].fileName;
      break;
    }
  }
  if (cachedMeta && cachedMetaUri === playback.currentUri) {
    if (cachedMeta.title) {
      title = cachedMeta.title;
    }
    if (cachedMeta.artist) {
      artist = cachedMeta.artist;
    }
  }
  var total = Number(playback.durationMs) || 0;
  var ratio = total > 0
    ? Math.max(0, Math.min(1, (Number(playback.positionMs) || 0) / total))
    : 0;
  return {
    music: {
      empty: false,
      title: title || '正在播放',
      artist: artist || '未知歌手',
      progress: ratio,
      time:
        formatDuration(playback.positionMs) +
        ' / ' +
        formatDuration(playback.durationMs),
      playing: playback.playing,
      playIcon: playback.playing ? 'pause' : 'play'
    }
  };
}

async function dashboardStatus() {
  var playback = await fetchPlayback();
  return { state: dashboardMusicState(playback) };
}

async function dashboardControl(action, failureText) {
  var result = await callHost(action, {});
  if (!result.ok) {
    var playback = await fetchPlayback();
    if (result.code === 'not_playing') {
      return { state: dashboardMusicState(playback) };
    }
    return { ok: false, message: result.message || failureText };
  }
  var next = result.state ? normalizePlayback(result.state) : await fetchPlayback();
  return { state: dashboardMusicState(next) };
}

async function seekBy(deltaMs) {
  var playback = await fetchPlayback();
  var next = Math.max(0, (Number(playback.positionMs) || 0) + deltaMs);
  if (Number(playback.durationMs) > 0 && next > playback.durationMs) {
    next = playback.durationMs;
  }
  var result = await callHost('audio.playback.seek', {
    positionMs: Math.floor(next)
  });
  return await applyPlaybackResult(result, '定位失败');
}

async function changeVolume(delta) {
  var playback = await fetchPlayback();
  var next = Math.max(0, Math.min(1, (Number(playback.volume) || 0) + delta));
  var result = await callHost('audio.playback.set_volume', { volume: next });
  return await applyPlaybackResult(result, '设置音量失败');
}

async function controlPlayback(action, failureText) {
  var result = await callHost(action, {});
  return await applyPlaybackResult(result, failureText);
}

function playModeLabel(mode) {
  if (mode === 'sequence') {
    return '顺序播放';
  }
  if (mode === 'loopOne') {
    return '单曲循环';
  }
  if (mode === 'shuffle') {
    return '随机播放';
  }
  return '列表循环';
}

globalThis.pluginActions = {
  async refresh() {
    var built = await buildState();
    if (!built.ok) {
      return { ok: false, message: built.message };
    }
    return {
      state: built.state,
      form: { volume: normalizePlayback(built.state.playback).volume }
    };
  },

  async load_more() {
    return await loadMoreTracks();
  },

  async resume_last() {
    var last = await loadLastPlayback();
    if (!last.uri) {
      return { toast: '没有上次播放记录' };
    }
    var queue = last.queue;
    var index = queue.indexOf(last.uri);
    // 兼容旧版本保存下来的单曲队列：恢复时补成完整曲目列表。
    if (queue.length <= 1) {
      var fresh = await fetchTracks(0, TRACK_PAGE_SIZE);
      if (fresh.ok) {
        cachedTracks = fresh.tracks;
        cachedHasMore = fresh.hasMore;
        var uris = [];
        var found = -1;
        for (var i = 0; i < cachedTracks.length; i += 1) {
          uris.push(cachedTracks[i].uri);
          if (cachedTracks[i].uri === last.uri) {
            found = i;
          }
        }
        if (found >= 0) {
          queue = uris;
          index = found;
        }
      }
    }
    if (!queue.length) {
      return { toast: '没有上次播放记录' };
    }
    if (index < 0) {
      index = 0;
    }
    var result = await callHost('audio.playback.play', {
      items: queue,
      startIndex: index,
      positionMs: Math.max(0, Math.floor(Number(last.positionMs) || 0))
    });
    return await applyPlaybackResult(result, '恢复上次播放失败');
  },

  async import_audio() {
    var picked = await callHost('ui.pick_file', {
      title: '选择音频文件',
      extensions: ['mp3', 'flac', 'wav', 'ogg', 'oga', 'm4a', 'aac', 'opus', 'ncm'],
      multiple: true
    });
    if (!picked.ok) {
      return { ok: false, message: picked.message || '选择文件失败' };
    }
    var pickedState = picked.state || {};
    if (pickedState.pickedCancelled === true) {
      return { toast: '已取消导入' };
    }
    var paths = Array.isArray(pickedState.pickedPaths)
      ? pickedState.pickedPaths
      : [];
    if (!paths.length && typeof pickedState.pickedPath === 'string' && pickedState.pickedPath) {
      paths = [pickedState.pickedPath];
    }
    if (!paths.length) {
      return { toast: '没有选择文件' };
    }
    var imported = await callHost('library.item.import', { paths: paths });
    if (!imported.ok) {
      return { ok: false, message: imported.message || '导入失败' };
    }
    var built = await buildState();
    if (!built.ok) {
      return { ok: false, message: built.message };
    }
    var importedState = imported.state || {};
    return {
      state: built.state,
      toast: '导入完成：' + String(importedState.summary || '已处理')
    };
  },

  async open_file(params) {
    var path = params && typeof params.path === 'string' ? params.path : '';
    var opened = await openPathAndPlay(path);
    if (!opened.ok) {
      return { ok: false, message: opened.message || '打开音频失败' };
    }
    var built = await buildState();
    if (!built.ok) {
      return { ok: false, message: built.message };
    }
    return {
      state: built.state,
      form: { volume: normalizePlayback(built.state.playback).volume },
      toast: '正在播放：' + String(params && params.path ? params.path : '')
    };
  },

  async dashboard_status() {
    return await dashboardStatus();
  },

  async dashboard_toggle() {
    return await dashboardControl('audio.playback.toggle', '播放 / 暂停失败');
  },

  async dashboard_previous() {
    return await dashboardControl('audio.playback.previous', '切到上一首失败');
  },

  async dashboard_next() {
    return await dashboardControl('audio.playback.next', '切到下一首失败');
  },

  async play_track(params) {
    var uri = params && typeof params.uri === 'string' ? params.uri : '';
    if (!uri) {
      return { ok: false, message: '缺少曲目地址' };
    }
    return await playFromList(uri, 0);
  },

  async play_all() {
    if (!cachedTracks.length) {
        return { toast: '插件私有空间还没有音频' };
    }
    var uris = [];
    for (var i = 0; i < cachedTracks.length; i += 1) {
      uris.push(cachedTracks[i].uri);
    }
    return await startPlay(uris);
  },

  async play_playlist(params) {
    var id = params && typeof params.id === 'string' ? params.id : '';
    var playlists = await loadPlaylists();
    var target = findPlaylist(playlists, id);
    if (!target) {
      return { ok: false, message: '歌单不存在' };
    }
    if (!target.uris.length) {
      return { toast: '歌单里还没有曲目' };
    }
    return await startPlay(target.uris.slice());
  },

  async toggle_play() {
    var result = await callHost('audio.playback.toggle', {});
    return await applyPlaybackResult(result, '播放器未初始化');
  },

  async stop_play() {
    var result = await callHost('audio.playback.stop', {});
    return await applyPlaybackResult(result, '停止失败');
  },

  async next_track() {
    return await controlPlayback('audio.playback.next', '切歌失败');
  },

  async previous_track() {
    return await controlPlayback('audio.playback.previous', '切歌失败');
  },

  async cycle_play_mode() {
    return await controlPlayback('audio.playback.cycle_play_mode', '切换播放模式失败');
  },

  async seek_forward() {
    return await seekBy(10000);
  },

  async seek_backward() {
    return await seekBy(-10000);
  },

  async set_volume(params) {
    var raw = params ? params.volume : null;
    var next = Number(raw);
    if (raw === null || raw === '' || !isFinite(next)) {
      return { ok: false, message: '无效的音量值' };
    }
    next = Math.max(0, Math.min(1, next));
    var result = await callHost('audio.playback.set_volume', { volume: next });
    return await applyPlaybackResult(result, '设置音量失败');
  },

  async volume_up() {
    return await changeVolume(0.1);
  },

  async volume_down() {
    return await changeVolume(-0.1);
  },

  async create_playlist(params) {
    var name = params && typeof params.name === 'string' ? params.name.trim() : '';
    if (!name) {
      return { ok: false, message: '请输入歌单名称' };
    }
    if (name.length > 40) {
      return { ok: false, message: '歌单名称不能超过 40 个字符' };
    }
    var playlists = await loadPlaylists();
    for (var i = 0; i < playlists.length; i += 1) {
      if (playlists[i].name.toLowerCase() === name.toLowerCase()) {
        return { ok: false, message: '已有同名歌单' };
      }
    }
    var id = 'pl_' + Date.now() + '_' + Math.floor(Math.random() * 1000000);
    playlists.push({ id: id, name: name, uris: [] });
    await savePlaylists(playlists);
    await saveSelectedId(id);
    var built = await buildState(playlists, id);
    if (!built.ok) {
      return { ok: false, message: built.message };
    }
    return { state: built.state, form: { playlistName: '' }, toast: '已创建歌单' };
  },

  async select_playlist(params) {
    var id = params && typeof params.id === 'string' ? params.id : '';
    var playlists = await loadPlaylists();
    if (!findPlaylist(playlists, id)) {
      return { ok: false, message: '歌单不存在' };
    }
    await saveSelectedId(id);
    var built = await buildState(playlists, id);
    if (!built.ok) {
      return { ok: false, message: built.message };
    }
    return { state: built.state, toast: '已切换到歌单' };
  },

  async delete_playlist(params) {
    var id = params && typeof params.id === 'string' ? params.id : '';
    var playlists = await loadPlaylists();
    var next = [];
    var removed = false;
    for (var i = 0; i < playlists.length; i += 1) {
      if (playlists[i].id === id) {
        removed = true;
      } else {
        next.push(playlists[i]);
      }
    }
    if (!removed) {
      return { ok: false, message: '歌单不存在' };
    }
    await savePlaylists(next);
    var selectedId = await loadSelectedId();
    if (selectedId === id) {
      selectedId = 'all';
      await saveSelectedId(selectedId);
    }
    var built = await buildState(next, selectedId);
    if (!built.ok) {
      return { ok: false, message: built.message };
    }
    return { state: built.state, toast: '已删除歌单（音频仍保留在资料库）' };
  },

  async add_to_playlist(params) {
    var uri = params && typeof params.uri === 'string' ? params.uri : '';
    if (!uri) {
      return { ok: false, message: '缺少曲目地址' };
    }
    var selectedId = await loadSelectedId();
    var playlists = await loadPlaylists();
    var target = findPlaylist(playlists, selectedId);
    if (!target) {
      return { ok: false, message: '请先新建歌单，或把某个歌单「设为当前」' };
    }
    if (target.uris.indexOf(uri) >= 0) {
      return { toast: '已在歌单「' + target.name + '」中' };
    }
    target.uris.push(uri);
    await savePlaylists(playlists);
    var built = await buildState(playlists, selectedId);
    if (!built.ok) {
      return { ok: false, message: built.message };
    }
    return { state: built.state, toast: '已加入歌单「' + target.name + '」' };
  },

  async remove_from_playlist(params) {
    var uri = params && typeof params.uri === 'string' ? params.uri : '';
    if (!uri) {
      return { ok: false, message: '缺少曲目地址' };
    }
    var selectedId = await loadSelectedId();
    var playlists = await loadPlaylists();
    var target = findPlaylist(playlists, selectedId);
    if (!target) {
      return { ok: false, message: '请先新建歌单，或把某个歌单「设为当前」' };
    }
    var index = target.uris.indexOf(uri);
    if (index < 0) {
      return { toast: '该曲目不在当前歌单「' + target.name + '」中' };
    }
    target.uris.splice(index, 1);
    await savePlaylists(playlists);
    var built = await buildState(playlists, selectedId);
    if (!built.ok) {
      return { ok: false, message: built.message };
    }
    return { state: built.state, toast: '已从歌单「' + target.name + '」移出' };
  },

  async remove_track(params) {
    var uri = params && typeof params.uri === 'string' ? params.uri : '';
    if (!uri) {
      return { ok: false, message: '缺少曲目地址' };
    }
    var deleted = await callHost('library.item.delete', {
      uri: uri,
      confirm: true
    });
    if (!deleted.ok) {
      return { ok: false, message: deleted.message || '移除失败' };
    }
    var playlists = await loadPlaylists();
    for (var i = 0; i < playlists.length; i += 1) {
      var nextUris = [];
      for (var u = 0; u < playlists[i].uris.length; u += 1) {
        if (playlists[i].uris[u] !== uri) {
          nextUris.push(playlists[i].uris[u]);
        }
      }
      playlists[i].uris = nextUris;
    }
    await savePlaylists(playlists);
    var selectedId = await loadSelectedId();
    var built = await buildState(playlists, selectedId);
    if (!built.ok) {
      return { ok: false, message: built.message };
    }
    return { state: built.state, toast: '已从资料库移除' };
  },

  async handle_playback_event(params) {
    var envelope = params && params.event ? params.event : {};
    var data = envelope && envelope.data ? envelope.data : {};
    var playback = normalizePlayback(data);
    var update = { playback: playback };
    if (playback.currentUri && playback.queueUris.length > 0) {
      var uriChanged = playback.currentUri !== lastSavedUri;
      var movedEnough =
        Math.abs(playback.positionMs - lastSavedPositionMs) >= 5000;
      if (uriChanged || movedEnough) {
        lastSavedUri = playback.currentUri;
        lastSavedPositionMs = playback.positionMs;
        saveLastPlayback(
          playback.queueUris,
          playback.currentUri,
          playback.positionMs
        );
      }
    }
    if (playback.currentUri && playback.currentUri !== cachedMetaUri) {
      var metaResult = await fetchTrackMeta(playback.currentUri);
      cachedMetaUri = playback.currentUri;
      cachedMeta = metaResult.metadata;
      cachedLyrics = metaResult.lyrics;
      cachedLyricSource = metaResult.lyricSource;
      update.trackMeta = cachedMeta;
      update.coverUri = cachedMeta && cachedMeta.coverUri ? cachedMeta.coverUri : '';
      update.hasCover = !!(cachedMeta && cachedMeta.coverUri);
      update.lyrics = cachedLyrics;
      update.lyricSource = cachedLyricSource;
      update.hasLyrics = cachedLyrics.length > 0;
    } else if (!playback.currentUri && cachedMetaUri) {
      cachedMetaUri = '';
      cachedMeta = null;
      cachedLyrics = [];
      cachedLyricSource = '';
      update.trackMeta = null;
      update.coverUri = '';
      update.hasCover = false;
      update.lyrics = [];
      update.lyricSource = '';
      update.hasLyrics = false;
    }
    update.volume = playback.volume;
    return { state: update, form: { volume: playback.volume } };
  }
};

globalThis.pluginUi = {
  title: '音乐',

  subscriptions: [
    {
      id: 'playback',
      source: PLAYBACK_SOURCE,
      channel: 'com.dobuilder.music',
      onEvent: { action: 'handle_playback_event' }
    }
  ],

  async onLoad(ctx) {
    var meta = ctx && ctx.meta ? ctx.meta : {};
    var params = meta && meta.params ? meta.params : {};
    var openPath = typeof params.openPath === 'string' ? params.openPath : '';
    if (openPath) {
      await openPathAndPlay(openPath);
    }
    var built = await buildState();
    if (!built.ok) {
      return { ok: false, message: built.message };
    }
    var state = built.state;
    var playback = normalizePlayback(state.playback);
    return {
      state: state,
      form: { playlistName: '', volume: playback.volume }
    };
  },

  render(ctx) {
    var state = ctx && ctx.state ? ctx.state : {};
    var env = ctx && ctx.env ? ctx.env : {};
    var compact = env.viewportClass === 'xs';
    var tracks = Array.isArray(state.tracks) ? state.tracks : [];
    var playlists = Array.isArray(state.playlists) ? state.playlists : [];
    var playback = normalizePlayback(state.playback);
    var currentUri = playback.currentUri;
    var currentName = '';
    for (var i = 0; i < tracks.length; i += 1) {
      if (tracks[i].uri === currentUri) {
        currentName = tracks[i].fileName;
        break;
      }
    }
    var nowPlaying = currentName
      ? (playback.playing ? '正在播放：' : '已暂停：') + currentName
      : (playback.initialized ? '已装载播放队列' : '未播放');
    var queueLabel = playback.queueLength > 0
      ? '播放队列：' + playback.queueLength + ' 首'
      : '播放队列为空';
    var timeLabel = formatDuration(playback.positionMs) + ' / ' +
      formatDuration(playback.durationMs);
    var progressValue = playback.durationMs > 0
      ? Math.max(0, Math.min(1, playback.positionMs / playback.durationMs))
      : 0;
    var modeLabel = playModeLabel(playback.playMode);
    var selectedLabel = state.selectedLabel || '当前歌单：未选择';
    var trackMeta = state.trackMeta || null;
    var lyrics = Array.isArray(state.lyrics) ? state.lyrics : [];
    var metaLine = '';
    if (trackMeta) {
      var metaParts = [];
      if (trackMeta.title) {
        metaParts.push('《' + trackMeta.title + '》');
      }
      if (trackMeta.artist) {
        metaParts.push(trackMeta.artist);
      }
      if (trackMeta.album) {
        metaParts.push('专辑：' + trackMeta.album);
      }
      metaLine = metaParts.join(' · ');
    }
    var activeLyric = '';
    for (var ly = 0; ly < lyrics.length; ly += 1) {
      if ((Number(lyrics[ly].timeMs) || 0) <= playback.positionMs) {
        activeLyric = lyrics[ly].text;
      } else {
        break;
      }
    }
    if (!activeLyric && lyrics.length) {
      activeLyric = lyrics[0].text;
    }
    var lyricSourceLabel = state.lyricSource === 'embedded'
      ? '内嵌'
      : state.lyricSource === 'sidecar'
      ? '同名 .lrc'
      : '';

    var headerActions = ui.row({ gap: 'sm', align: 'center', wrap: true }, [
      ui.button({
        label: '刷新',
        variant: 'text',
        icon: 'refresh',
        onTap: ui.action('refresh')
      }),
      ui.button({
        label: '导入音频',
        variant: 'primary',
        icon: 'add',
        onTap: ui.action('import_audio')
      })
    ]);
    var header = compact
      ? ui.column({ gap: 'sm' }, [
          ui.text({ text: '音乐', size: 'title', weight: 'bold' }),
          headerActions
        ])
      : ui.row({ gap: 'md', align: 'center', justify: 'spaceBetween' }, [
          ui.text({ text: '音乐', size: 'title', weight: 'bold' }),
          headerActions
        ]);

    return ui.column({ gap: 'lg', padding: 'md' }, [
      header,
      ui.section({ title: '正在播放' }, [
        ui.row({ gap: 'md', align: 'center' }, [
          ui.image({
            src: { bind: 'state.coverUri' },
            width: 80,
            height: 'sm',
            fit: 'contain'
          }),
          ui.column({ gap: 'xs', flex: 1 }, [
            ui.status({
              text: nowPlaying,
              tone: playback.playing ? 'primary' : 'secondary',
              icon: playback.playing ? 'success' : 'info'
            }),
            ui.text({
              text: queueLabel,
              tone: 'secondary',
              size: 'small'
            }),
            ui.text({
              text: metaLine || '当前暂无音频标签',
              tone: 'secondary',
              size: 'small',
              maxLines: 2
            })
          ])
        ]),
        ui.progress({ value: progressValue, label: timeLabel }),
        ui.slider({
          bind: 'form.volume',
          label: '音量',
          min: 0,
          max: 1,
          step: 0.01,
          format: 'percent',
          onChange: ui.action('set_volume', { volume: '{{form.volume}}' })
        }),
        ui.row({ gap: 'sm', wrap: true, align: 'center' }, [
          ui.button({
            label: playback.playing ? '暂停' : '播放',
            variant: 'primary',
            icon: playback.playing ? 'pause' : 'play',
            onTap: ui.action('toggle_play')
          }),
          ui.button({
            label: '上一首',
            icon: 'previous',
            onTap: ui.action('previous_track')
          }),
          ui.button({
            label: '下一首',
            icon: 'next',
            onTap: ui.action('next_track')
          }),
          ui.button({
            label: '停止',
            icon: 'stop',
            onTap: ui.action('stop_play')
          }),
          ui.button({
            label: '播放模式：' + modeLabel,
            icon: 'refresh',
            onTap: ui.action('cycle_play_mode')
          }),
          ui.button({
            label: '后退 10 秒',
            onTap: ui.action('seek_backward')
          }),
          ui.button({
            label: '前进 10 秒',
            onTap: ui.action('seek_forward')
          }),
          ui.button({
            label: '播放全部',
            variant: 'secondary',
            icon: 'play',
            onTap: ui.action('play_all')
          })
        ]),
        ui.button({
          label: state.lastPlaybackLabel || '继续上次播放',
          variant: 'text',
          icon: 'play',
          visibleIf: { path: 'state.hasLastPlayback', equals: true },
          onTap: ui.action('resume_last')
        })
      ]),
      ui.section({ title: '曲目（' + tracks.length + '）' }, [
        ui.text({
          text: '音频文件保存在本插件的私有沙盒目录（资料库插件的 plugins/ 下，支持 ncm 自动解密），默认不出现在资料库；歌单只引用条目地址，不复制文件。',
          tone: 'secondary',
          size: 'small'
        }),
        ui.list({
          items: { bind: 'state.tracks' },
          keyField: 'uri',
          emptyText: '插件私有空间还没有音频，点击「导入音频」添加。',
          item: ui.column({ gap: 'sm' }, [
            ui.row({ gap: 'sm', align: 'center' }, [
              ui.column({ gap: 'xs', flex: 1 }, [
                ui.text({
                  text: { bind: 'item.fileName' },
                  weight: 'medium',
                  maxLines: 1
                }),
                ui.text({
                  text: { bind: 'item.meta' },
                  tone: 'secondary',
                  size: 'small',
                  maxLines: 1
                })
              ]),
              ui.button({
                label: '播放',
                variant: 'primary',
                icon: 'play',
                compact: true,
                onTap: ui.action('play_track', { uri: '{{item.uri}}' })
              })
            ]),
            ui.row({ gap: 'xs', align: 'center', wrap: true }, [
              ui.button({
                label: '加入歌单',
                variant: 'text',
                icon: 'add',
                compact: true,
                onTap: ui.action('add_to_playlist', { uri: '{{item.uri}}' })
              }),
              ui.button({
                label: '移出歌单',
                variant: 'text',
                compact: true,
                onTap: ui.action('remove_from_playlist', {
                  uri: '{{item.uri}}'
                })
              }),
              ui.button({
                label: '移除',
                variant: 'danger',
                icon: 'delete',
                compact: true,
                confirm: {
                  title: '移除音频',
                  message: '将从资料库移除该音频并清理歌单里的引用；被日记引用的条目会被拒绝。',
                  actionLabel: '移除'
                },
                onTap: ui.action('remove_track', { uri: '{{item.uri}}' })
              })
            ]),
            ui.divider()
          ])
        }),
        ui.row({ gap: 'sm', justify: 'center', align: 'center' }, [
          ui.button({
            label: '加载更多曲目',
            variant: 'text',
            icon: 'refresh',
            visibleIf: { path: 'state.hasMore', equals: true },
            onTap: ui.action('load_more')
          })
        ])
      ]),
      ui.section(
        {
          title: lyricSourceLabel ? '歌词（' + lyricSourceLabel + '）' : '歌词',
          visibleIf: { path: 'state.hasLyrics', equals: true }
        },
        [
          ui.text({
            text: activeLyric || '（纯音乐）',
            size: 'title',
            weight: 'medium',
            align: 'center'
          }),
          ui.list({
            items: { bind: 'state.lyrics' },
            keyField: 'id',
            emptyText: '没有歌词',
            item: ui.row({ gap: 'sm', align: 'start' }, [
              ui.text({
                text: { bind: 'item.timeLabel' },
                tone: 'secondary',
                size: 'small',
                width: 56
              }),
              ui.text({ text: { bind: 'item.text' }, flex: 1 })
            ])
          })
        ]
      ),
      ui.section({ title: '歌单' }, [
        ui.row({ gap: 'sm', align: 'end' }, [
          ui.textField({
            bind: 'form.playlistName',
            label: '新建歌单',
            placeholder: '歌单名称',
            maxLength: 40
          }),
          ui.button({
            label: '创建',
            icon: 'add',
            onTap: ui.action('create_playlist', {
              name: '{{form.playlistName}}'
            })
          })
        ]),
        ui.text({ text: selectedLabel, tone: 'secondary', size: 'small' }),
        ui.list({
          items: { bind: 'state.playlists' },
          keyField: 'id',
          emptyText: '还没有歌单；创建后可把曲目加入歌单，或直接播放歌单。',
          item: ui.row({ gap: 'sm', align: 'center', justify: 'spaceBetween' }, [
            ui.text({ text: { bind: 'item.label' }, flex: 1 }),
            ui.row({ gap: 'xs', align: 'center', wrap: true }, [
              ui.button({
                label: '播放',
                icon: 'play',
                compact: true,
                onTap: ui.action('play_playlist', { id: '{{item.id}}' })
              }),
              ui.button({
                label: '设为当前',
                compact: true,
                onTap: ui.action('select_playlist', { id: '{{item.id}}' })
              }),
              ui.button({
                label: '删除',
                variant: 'danger',
                icon: 'delete',
                compact: true,
                confirm: {
                  title: '删除歌单',
                  message: '只删除歌单分组，音频仍保留在资料库。',
                  actionLabel: '删除'
                },
                onTap: ui.action('delete_playlist', { id: '{{item.id}}' })
              })
            ])
          ])
        })
      ])
    ]);
  }
};
