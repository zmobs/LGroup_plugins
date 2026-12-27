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
    return { ok: false, message: result.message || '读取资料库失败' };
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
  if (playback.queueUris.length > 0 && playback.currentUri) {
    built.state.hasLastPlayback = true;
    lastSavedUri = playback.currentUri;
    lastSavedPositionMs = playback.positionMs;
    saveLastPlayback(playback.queueUris, playback.currentUri, playback.positionMs);
  }
  return { state: built.state };
}

async function startPlay(uris) {
  if (!uris || !uris.length) {
    return { toast: '没有可播放的曲目' };
  }
  var result = await callHost('audio.playback.play', {
    items: uris,
    startIndex: 0
  });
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

function uniqueStrings(values) {
  var result = [];
  var seen = {};
  if (!Array.isArray(values)) {
    return result;
  }
  for (var i = 0; i < values.length; i += 1) {
    var value = typeof values[i] === 'string' ? values[i].trim() : '';
    if (value && !seen[value]) {
      seen[value] = true;
      result.push(value);
    }
  }
  return result;
}

async function queryLegacyRows(sessionId, table, sql) {
  var opened = await callHost('sqlite.table', { id: sessionId, table: table, page: 0 });
  if (!opened.ok) {
    var code = opened.code || '';
    if (code.indexOf('sqlite') >= 0 || (opened.message || '').indexOf('no such table') >= 0) {
      return { ok: true, rows: [], missing: true };
    }
    return { ok: false, message: opened.message || '读取旧曲库表失败' };
  }
  var result = await callHost('sqlite.exec', { id: sessionId, sql: sql });
  if (!result.ok) {
    return { ok: false, message: result.message || '查询旧曲库失败' };
  }
  var state = result.state || {};
  var rows = Array.isArray(state.sqlRows) ? state.sqlRows : [];
  return { ok: true, rows: rows };
}

async function loadLegacyLibrary() {
  var dirRes = await callHost('files.data.resolve', { relativePath: 'music_data' });
  if (!dirRes.ok) {
    return { ok: false, message: dirRes.message || '读取旧曲库目录失败' };
  }
  var dirState = dirRes.state || {};
  if (dirState.exists !== true || dirState.isDirectory !== true) {
    return { ok: true, missing: true, tracks: [], playlists: [], playlistItems: [] };
  }
  var dbRes = await callHost('files.data.resolve', { relativePath: 'music_data/music.db' });
  var dbState = dbRes.ok && dbRes.state ? dbRes.state : {};
  if (dbState.exists !== true) {
    var listed = await callHost('files.data.list', { relativePath: 'music_data' });
    var entries = listed.ok && listed.state && Array.isArray(listed.state.entries)
      ? listed.state.entries
      : [];
    var fallbackPaths = [];
    for (var e = 0; e < entries.length; e += 1) {
      var entry = entries[e];
      if (entry && entry.isDirectory !== true && typeof entry.name === 'string') {
        var lower = entry.name.toLowerCase();
        var dot = lower.lastIndexOf('.');
        var ext = dot >= 0 ? lower.substring(dot + 1) : '';
        if (ext === 'mp3' || ext === 'flac' || ext === 'wav' || ext === 'ogg' ||
            ext === 'oga' || ext === 'm4a' || ext === 'aac' || ext === 'opus' || ext === 'ncm') {
          var resolvedFile = await callHost('files.data.resolve', { relativePath: entry.relativePath });
          if (resolvedFile.ok && resolvedFile.state && resolvedFile.state.exists === true) {
            fallbackPaths.push(resolvedFile.state.path);
          }
        }
      }
    }
    return {
      ok: true,
      missing: false,
      noDatabase: true,
      tracks: [],
      fallbackPaths: fallbackPaths,
      playlists: [],
      playlistItems: []
    };
  }
  var opened = await callHost('sqlite.open', { path: dbState.path });
  if (!opened.ok) {
    return { ok: false, message: opened.message || '打开旧曲库数据库失败' };
  }
  var sessionId = opened.state && typeof opened.state.sessionId === 'string'
    ? opened.state.sessionId
    : '';
  if (!sessionId) {
    return { ok: false, message: '旧曲库数据库未返回会话 id' };
  }
  try {
    var tracksRes = await queryLegacyRows(
      sessionId,
      'tracks',
      'SELECT id, file_path, title, artist, album FROM tracks'
    );
    if (!tracksRes.ok) {
      return tracksRes;
    }
    var playlistsRes = await queryLegacyRows(
      sessionId,
      'playlists',
      'SELECT id, name FROM playlists'
    );
    if (!playlistsRes.ok) {
      return playlistsRes;
    }
    var itemsRes = await queryLegacyRows(
      sessionId,
      'playlist_items',
      'SELECT playlist_id, track_id, position FROM playlist_items ORDER BY playlist_id, position'
    );
    if (!itemsRes.ok) {
      return itemsRes;
    }
    return {
      ok: true,
      missing: false,
      tracks: tracksRes.rows,
      playlists: playlistsRes.rows,
      playlistItems: itemsRes.rows
    };
  } finally {
    await callHost('sqlite.close', { id: sessionId });
  }
}

async function importLegacyPaths(paths) {
  var added = 0;
  var duplicates = 0;
  var skipped = 0;
  var failed = 0;
  var errors = [];
  for (var offset = 0; offset < paths.length; offset += 100) {
    var chunk = paths.slice(offset, offset + 100);
    var result = await callHost('library.item.import', { paths: chunk });
    if (!result.ok) {
      return { ok: false, message: result.message || '导入旧曲库音频失败' };
    }
    var state = result.state || {};
    added += Number(state.added) || 0;
    duplicates += Number(state.duplicates) || 0;
    skipped += Number(state.skipped) || 0;
    failed += Number(state.failed) || 0;
    if (Array.isArray(state.errors)) {
      for (var i = 0; i < state.errors.length; i += 1) {
        if (errors.length < 20) {
          errors.push(String(state.errors[i]));
        }
      }
    }
  }
  var summary = '新增 ' + added + ' 首，跳过重复 ' + duplicates + ' 首';
  if (skipped > 0) {
    summary += '，跳过 ' + skipped + ' 个';
  }
  if (failed > 0) {
    summary += '，失败 ' + failed + ' 个';
  }
  return {
    ok: true,
    added: added,
    duplicates: duplicates,
    skipped: skipped,
    failed: failed,
    summary: summary,
    errors: errors
  };
}

async function resolveLibraryUris(paths) {
  var uriByPath = {};
  for (var offset = 0; offset < paths.length; offset += 500) {
    var chunk = paths.slice(offset, offset + 500);
    var result = await callHost('library.item.resolve', { paths: chunk });
    if (!result.ok) {
      continue;
    }
    var entries = result.state && Array.isArray(result.state.entries)
      ? result.state.entries
      : [];
    for (var i = 0; i < entries.length; i += 1) {
      var entry = entries[i];
      if (!entry || typeof entry.path !== 'string') {
        continue;
      }
      if (entry.item && typeof entry.item.uri === 'string' && entry.item.uri) {
        uriByPath[entry.path] = entry.item.uri;
      }
    }
  }
  return uriByPath;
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
  var played = await callHost('audio.playback.play', {
    items: [uri],
    startIndex: 0
  });
  if (!played.ok) {
    return { ok: false, message: played.message || '播放失败' };
  }
  return {
    ok: true,
    uri: uri,
    playback: normalizePlayback(played.state)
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
    return { state: built.state };
  },

  async load_more() {
    return await loadMoreTracks();
  },

  async resume_last() {
    var last = await loadLastPlayback();
    if (!last.queue.length || !last.uri) {
      return { toast: '没有上次播放记录' };
    }
    var index = last.queue.indexOf(last.uri);
    if (index < 0) {
      index = 0;
    }
    var result = await callHost('audio.playback.play', {
      items: last.queue,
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

  async migrate_legacy() {
    var legacy = await loadLegacyLibrary();
    if (!legacy.ok) {
      return { ok: false, message: legacy.message || '读取旧曲库失败' };
    }
    if (legacy.missing) {
      return { toast: '没有找到旧曲库目录（music_data），无需迁移' };
    }
    var tracks = Array.isArray(legacy.tracks) ? legacy.tracks : [];
    var rawPaths = [];
    var trackPathById = {};
    for (var t = 0; t < tracks.length; t += 1) {
      var track = tracks[t];
      if (!track || typeof track.file_path !== 'string' || !track.file_path) {
        continue;
      }
      rawPaths.push(track.file_path);
      if (typeof track.id === 'string' && track.id) {
        trackPathById[track.id] = track.file_path;
      }
    }
    if (Array.isArray(legacy.fallbackPaths)) {
      for (var f = 0; f < legacy.fallbackPaths.length; f += 1) {
        rawPaths.push(legacy.fallbackPaths[f]);
      }
    }
    var paths = uniqueStrings(rawPaths);
    if (!paths.length) {
      return { toast: '旧曲库里没有可迁移的音频' };
    }
    var imported = await importLegacyPaths(paths);
    if (!imported.ok) {
      return { ok: false, message: imported.message || '迁移旧曲库失败' };
    }
    var uriByPath = await resolveLibraryUris(paths);

    var legacyTracksById = {};
    for (var i = 0; i < tracks.length; i += 1) {
      var itemTrack = tracks[i];
      if (!itemTrack || typeof itemTrack.id !== 'string') {
        continue;
      }
      legacyTracksById[itemTrack.id] =
        typeof itemTrack.file_path === 'string' ? itemTrack.file_path : '';
    }
    var rawPlaylists = Array.isArray(legacy.playlists) ? legacy.playlists : [];
    var rawItems = Array.isArray(legacy.playlistItems) ? legacy.playlistItems : [];
    var itemsByPlaylist = {};
    for (var q = 0; q < rawItems.length; q += 1) {
      var row = rawItems[q];
      if (!row || typeof row.playlist_id !== 'string' || typeof row.track_id !== 'string') {
        continue;
      }
      var trackPath = legacyTracksById[row.track_id] || '';
      var uri = trackPath ? uriByPath[trackPath] : '';
      if (!uri) {
        continue;
      }
      if (!itemsByPlaylist[row.playlist_id]) {
        itemsByPlaylist[row.playlist_id] = [];
      }
      var list = itemsByPlaylist[row.playlist_id];
      if (list.indexOf(uri) < 0) {
        list.push(uri);
      }
    }
    var legacyPlaylists = [];
    for (var p = 0; p < rawPlaylists.length; p += 1) {
      var pl = rawPlaylists[p];
      if (!pl || typeof pl.id !== 'string' || !pl.id) {
        continue;
      }
      var name = typeof pl.name === 'string' && pl.name ? pl.name : '未命名歌单';
      legacyPlaylists.push({
        id: pl.id,
        name: name,
        uris: itemsByPlaylist[pl.id] ? itemsByPlaylist[pl.id] : []
      });
    }

    var current = await loadPlaylists();
    var usedNames = {};
    var usedIds = {};
    for (var c = 0; c < current.length; c += 1) {
      usedNames[current[c].name.toLowerCase()] = true;
      usedIds[current[c].id] = true;
    }
    var addedPlaylists = 0;
    for (var lp = 0; lp < legacyPlaylists.length; lp += 1) {
      var legacyPlaylist = legacyPlaylists[lp];
      var nameKey = legacyPlaylist.name.toLowerCase();
      if (usedNames[nameKey]) {
        continue;
      }
      var id = legacyPlaylist.id;
      if (!id || usedIds[id]) {
        id = 'pl_legacy_' + Date.now() + '_' + lp;
      }
      current.push({ id: id, name: legacyPlaylist.name, uris: legacyPlaylist.uris.slice() });
      usedNames[nameKey] = true;
      usedIds[id] = true;
      addedPlaylists += 1;
    }
    await savePlaylists(current);
    var selectedId = await loadSelectedId();
    var built = await buildState(current, selectedId);
    if (!built.ok) {
      return { ok: false, message: built.message };
    }
    var suffix = addedPlaylists > 0 ? '，新增 ' + addedPlaylists + ' 个歌单' : '';
    return {
      state: built.state,
      toast: '迁移完成：' + imported.summary + suffix
    };
  },

  async archive_legacy() {
    var dirRes = await callHost('files.data.resolve', { relativePath: 'music_data' });
    var dirState = dirRes.ok && dirRes.state ? dirRes.state : {};
    if (dirState.exists !== true) {
      return { toast: '没有可归档的旧曲库' };
    }
    var legacy = await loadLegacyLibrary();
    if (!legacy.ok) {
      return { ok: false, message: legacy.message || '读取旧曲库失败' };
    }
    var tracks = Array.isArray(legacy.tracks) ? legacy.tracks : [];
    var rawPaths = [];
    for (var t = 0; t < tracks.length; t += 1) {
      if (tracks[t] && typeof tracks[t].file_path === 'string' && tracks[t].file_path) {
        rawPaths.push(tracks[t].file_path);
      }
    }
    if (Array.isArray(legacy.fallbackPaths)) {
      for (var f = 0; f < legacy.fallbackPaths.length; f += 1) {
        rawPaths.push(legacy.fallbackPaths[f]);
      }
    }
    var paths = uniqueStrings(rawPaths);
    if (paths.length) {
      var uriByPath = await resolveLibraryUris(paths);
      var missing = 0;
      for (var i = 0; i < paths.length; i += 1) {
        if (!uriByPath[paths[i]]) {
          missing += 1;
        }
      }
      if (missing > 0) {
        return {
          ok: false,
          message: '还有 ' + missing + ' 首旧曲库曲目未迁入资料库，请先执行迁移'
        };
      }
    }
    var archiveName = 'music_data.archived-' + Date.now();
    var renamed = await callHost('files.data.rename', {
      relativePath: 'music_data',
      newRelativePath: archiveName
    });
    if (!renamed.ok) {
      return { ok: false, message: renamed.message || '归档旧曲库失败' };
    }
    return {
      toast: '已归档旧曲库（' + archiveName + '），资料库曲目不受影响'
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
    return await startPlay([uri]);
  },

  async play_all() {
    if (!cachedTracks.length) {
      return { toast: '资料库还没有音频' };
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
    return { state: update };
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
    var legacy = await loadLegacyLibrary();
    var hasLegacy = false;
    if (legacy.ok && legacy.missing !== true) {
      var legacyTracks = Array.isArray(legacy.tracks) ? legacy.tracks : [];
      var legacyPlaylists = Array.isArray(legacy.playlists) ? legacy.playlists : [];
      hasLegacy =
        legacyTracks.length > 0 ||
        legacyPlaylists.length > 0 ||
        (Array.isArray(legacy.fallbackPaths) && legacy.fallbackPaths.length > 0);
    }
    var built = await buildState();
    if (!built.ok) {
      return { ok: false, message: built.message };
    }
    var state = built.state;
    state.hasLegacyLibrary = hasLegacy;
    return { state: state, form: { playlistName: '' } };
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
    var timeLabel = formatDuration(playback.positionMs) + ' / ' +
      formatDuration(playback.durationMs);
    var progressValue = playback.durationMs > 0
      ? Math.max(0, Math.min(1, playback.positionMs / playback.durationMs))
      : 0;
    var volumeLabel = '音量 ' + Math.round((Number(playback.volume) || 0) * 100) + '%';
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
      }),
      ui.button({
        label: '迁移旧曲库',
        variant: 'text',
        icon: 'refresh',
        confirm: {
          title: '迁移旧曲库',
          message: '把旧内置曲库里的音频导入资料库并迁移歌单；原 music_data 文件会保留。',
          actionLabel: '开始迁移'
        },
        onTap: ui.action('migrate_legacy')
      }),
      ui.button({
        label: '归档旧曲库',
        variant: 'text',
        confirm: {
          title: '归档旧曲库',
          message: '确认旧曲库曲目已全部迁入资料库后，把 music_data 改名为归档目录；未迁移的曲目会被拒绝归档。',
          actionLabel: '归档'
        },
        onTap: ui.action('archive_legacy')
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
        ui.image({
          src: { bind: 'state.coverUri' },
          fit: 'contain',
          visibleIf: { path: 'state.hasCover', equals: true }
        }),
        ui.status({
          text: nowPlaying,
          tone: playback.playing ? 'primary' : 'secondary',
          icon: playback.playing ? 'success' : 'info'
        }),
        ui.progress({ value: progressValue, label: timeLabel }),
        ui.text({
          text: metaLine || '当前暂无音频标签',
          tone: 'secondary',
          size: 'small',
          visibleIf: { path: 'state.trackMeta', exists: true }
        }),
        ui.text({ text: volumeLabel, tone: 'secondary', size: 'small' }),
        ui.button({
          label: state.lastPlaybackLabel || '继续上次播放',
          variant: 'secondary',
          icon: 'play',
          visibleIf: { path: 'state.hasLastPlayback', equals: true },
          onTap: ui.action('resume_last')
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
            label: '音量 -',
            onTap: ui.action('volume_down')
          }),
          ui.button({
            label: '音量 +',
            onTap: ui.action('volume_up')
          }),
          ui.button({
            label: '播放全部',
            variant: 'secondary',
            icon: 'play',
            onTap: ui.action('play_all')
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
      ui.section({ title: '曲目（' + tracks.length + '）' }, [
        ui.text({
          text: '音频文件与条目保存在资料库（支持 ncm 自动解密）；歌单只引用条目地址，不复制文件。',
          tone: 'secondary',
          size: 'small'
        }),
        ui.list({
          items: { bind: 'state.tracks' },
          keyField: 'uri',
          emptyText: '资料库还没有音频，点击「导入音频」添加。',
          item: ui.row({ gap: 'sm', align: 'center', justify: 'spaceBetween' }, [
            ui.column({ gap: 'xs', flex: 1 }, [
              ui.text({ text: { bind: 'item.fileName' }, weight: 'medium' }),
              ui.text({
                text: { bind: 'item.meta' },
                tone: 'secondary',
                size: 'small'
              })
            ]),
            ui.row({ gap: 'xs', align: 'center', wrap: true }, [
              ui.button({
                label: '播放',
                icon: 'play',
                compact: true,
                onTap: ui.action('play_track', { uri: '{{item.uri}}' })
              }),
              ui.button({
                label: '加入歌单',
                icon: 'add',
                compact: true,
                onTap: ui.action('add_to_playlist', { uri: '{{item.uri}}' })
              }),
              ui.button({
                label: '移出歌单',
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
            ])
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
