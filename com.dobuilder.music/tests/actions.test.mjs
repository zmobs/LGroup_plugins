import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createAudioPlaybackHost,
  createFilePickerHost,
  createLibraryHost,
  createPluginHarness,
  findByType,
  mergeHostActions,
} from '../../_testkit/index.mjs';

const MUSIC_DIR = new URL('../', import.meta.url);

function createFixture() {
  const audio = createAudioPlaybackHost();
  const library = createLibraryHost({
    tracks: [
      {
        id: 'song-1',
        fileName: '晚风.mp3',
        durationMs: 180000,
        note: '测试曲目一',
      },
      {
        id: 'song-2',
        fileName: '晴天.mp3',
        durationMs: 200000,
        note: '测试曲目二',
      },
    ],
    metadata: {
      'library://item/song-1': {
        title: '晚风',
        artist: '歌手甲',
        album: '专辑一',
        durationMs: 180000,
        coverUri: 'data:image/png;base64,AA==',
      },
      'library://item/song-2': {
        title: '晴天',
        artist: '歌手乙',
        album: '专辑二',
        durationMs: 200000,
      },
    },
    lyrics: {
      'library://item/song-1': [
        { timeMs: 0, text: '第一句歌词' },
        { timeMs: 30000, text: '第二句歌词' },
      ],
    },
    lyricSources: {
      'library://item/song-1': 'embedded',
    },
  });
  const picker = createFilePickerHost({ paths: ['C:/tmp/new.mp3'] });
  return { audio, library, picker, hostActions: mergeHostActions(audio, library, picker) };
}

async function openHarness() {
  const fixture = createFixture();
  const harness = await createPluginHarness({
    pluginDir: MUSIC_DIR,
    hostActions: fixture.hostActions,
    meta: { params: {} },
  });
  await harness.onLoad();
  return { harness, ...fixture };
}

test('onLoad 加载资料库曲目并初始化音量表单', async () => {
  const { harness } = await openHarness();
  assert.equal(harness.state.tracks.length, 2);
  assert.equal(harness.state.tracks[0].fileName, '晚风.mp3');
  assert.equal(harness.state.tracks[1].uri, 'library://item/song-2');
  assert.equal(harness.form.volume, 1);
  assert.deepEqual(harness.unsupportedHostCalls, []);
});

test('点击单曲播放时以整个曲目列表入队，并从点击项开始', async () => {
  const { harness, audio } = await openHarness();
  const result = await harness.dispatchAction('play_track', {
    uri: 'library://item/song-2',
  });
  assert.equal(result.ok, true);
  assert.equal(result.state.playback.currentUri, 'library://item/song-2');
  assert.equal(result.state.playback.queueLength, 2);
  assert.deepEqual(audio.queue(), [
    'library://item/song-1',
    'library://item/song-2',
  ]);
  const playCall = harness.hostCalls.find(
    (call) => call.action === 'audio.playback.play',
  );
  assert.deepEqual(playCall.params.items, [
    'library://item/song-1',
    'library://item/song-2',
  ]);
  assert.equal(playCall.params.startIndex, 1);
  assert.deepEqual(harness.unsupportedHostCalls, []);
});

test('播放全部后自动切歌事件会刷新当前曲目与歌词', async () => {
  const { harness, audio, library } = await openHarness();
  const started = await harness.dispatchAction('play_all');
  assert.equal(started.ok, true);
  assert.equal(started.state.playback.currentUri, 'library://item/song-1');
  assert.equal(started.state.trackMeta.title, '晚风');
  assert.equal(started.state.hasLyrics, true);

  const nextState = audio.advanceToNext();
  assert.equal(nextState.currentUri, 'library://item/song-2');
  const eventResult = await harness.emitEvent('playback', nextState);
  assert.equal(eventResult.ok, true);
  assert.equal(eventResult.state.playback.currentUri, 'library://item/song-2');
  assert.equal(eventResult.state.trackMeta.title, '晴天');
  assert.equal(eventResult.state.hasLyrics, false);

  audio.setPosition(15000);
  const progress = audio.state();
  await harness.emitEvent('playback', progress);
  const tree = await harness.render();
  const status = findByType(tree, 'status')[0];
  assert.match(status.text, /正在播放：晴天\.mp3/);
  assert.ok(library.items().some((item) => item.uri === nextState.currentUri));
});

test('播放结束后事件会把界面状态切换为已暂停', async () => {
  const { harness, audio } = await openHarness();
  await harness.dispatchAction('play_all');
  const finished = audio.finishPlayback();
  const result = await harness.emitEvent('playback', finished);
  assert.equal(result.state.playback.playing, false);
  const tree = await harness.render();
  const status = findByType(tree, 'status')[0];
  assert.match(status.text, /已暂停：晚风\.mp3/);
});

test('从外部打开单首音频时以完整曲目列表入队并从该曲目开始', async () => {
  const { harness, audio } = await openHarness();
  const result = await harness.dispatchAction('open_file', {
    path: 'C:/library/song-2.mp3',
  });
  assert.equal(result.ok, true);
  assert.deepEqual(audio.queue(), [
    'library://item/song-1',
    'library://item/song-2',
  ]);
  const playCall = harness.hostCalls
    .filter((call) => call.action === 'audio.playback.play')
    .pop();
  assert.equal(playCall.params.startIndex, 1);
  assert.equal(result.state.playback.queueLength, 2);
});

test('继续上次播放时把旧版单曲队列补成完整曲目列表', async () => {
  const fixture = createFixture();
  const harness = await createPluginHarness({
    pluginDir: MUSIC_DIR,
    hostActions: fixture.hostActions,
    meta: { params: {} },
    storage: {
      lastQueue: ['library://item/song-2'],
      lastUri: 'library://item/song-2',
      lastPositionMs: 1234,
    },
  });
  await harness.onLoad();
  const result = await harness.dispatchAction('resume_last');
  assert.equal(result.ok, true);
  assert.deepEqual(fixture.audio.queue(), [
    'library://item/song-1',
    'library://item/song-2',
  ]);
  const playCall = harness.hostCalls
    .filter((call) => call.action === 'audio.playback.play')
    .pop();
  assert.equal(playCall.params.startIndex, 1);
  assert.equal(playCall.params.positionMs, 1234);
});

test('未开始播放时设置音量仍会调用宿主动作并同步表单', async () => {
  const { harness, audio } = await openHarness();
  assert.equal(audio.state().initialized, false);
  const result = await harness.dispatchAction('set_volume', { volume: 0.4 });
  assert.equal(result.ok, true);
  assert.equal(result.form.volume, 0.4);
  assert.equal(result.state.playback.volume, 0.4);
  assert.equal(audio.state().volume, 0.4);
  const call = harness.hostCalls.find(
    (entry) => entry.action === 'audio.playback.set_volume',
  );
  assert.equal(call.params.volume, 0.4);

  const invalid = await harness.dispatchAction('set_volume', { volume: 'abc' });
  assert.equal(invalid.ok, false);
  assert.match(invalid.message, /无效的音量值/);
});

test('歌单创建、加入与播放使用歌单曲目队列', async () => {
  const { harness, audio } = await openHarness();
  const created = await harness.dispatchAction('create_playlist', {
    name: '通勤',
  });
  assert.equal(created.ok, true);
  const playlist = created.state.playlists[0];
  assert.equal(playlist.name, '通勤');
  assert.equal(created.form.playlistName, '');

  const added = await harness.dispatchAction('add_to_playlist', {
    uri: 'library://item/song-1',
  });
  assert.equal(added.state.playlists[0].trackCount, 1);
  assert.equal(added.state.selectedPlaylistId, playlist.id);

  const played = await harness.dispatchAction('play_playlist', {
    id: playlist.id,
  });
  assert.equal(played.ok, true);
  assert.deepEqual(audio.queue(), ['library://item/song-1']);
  assert.equal(played.state.playback.currentUri, 'library://item/song-1');
});

test('旧曲库迁移能力与宿主调用已移除', async () => {
  const { harness } = await openHarness();
  const actions = Object.keys(harness.pluginActions).sort();
  assert.equal(actions.includes('migrate_legacy'), false);
  assert.equal(actions.includes('archive_legacy'), false);
  assert.equal(actions.includes('set_volume'), true);

  const manifestActions = harness.manifest.actions || [];
  assert.equal(manifestActions.includes('migrate_legacy'), false);
  assert.equal(manifestActions.includes('archive_legacy'), false);
  const uses = harness.manifest.uses || [];
  assert.equal(uses.some((item) => item.startsWith('sqlite.')), false);
  assert.equal(uses.some((item) => item.startsWith('files.data.')), false);
  assert.equal(/migrate_legacy|archive_legacy|loadLegacyLibrary/.test(harness.source), false);
  assert.deepEqual(harness.unsupportedHostCalls, []);
});
