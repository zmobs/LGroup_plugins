import assert from 'node:assert/strict';
import test from 'node:test';

import {
  assertMatchesSnapshot,
  assertNoActions,
  collectActionIds,
  createAudioPlaybackHost,
  createFilePickerHost,
  createLibraryHost,
  createPluginHarness,
  findByTestKey,
  findByText,
  findByType,
  mergeHostActions,
} from '../../_testkit/index.mjs';

const MUSIC_DIR = new URL('../', import.meta.url);
const SNAPSHOTS = new URL('./snapshots/', import.meta.url);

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
    lyricSources: { 'library://item/song-1': 'embedded' },
  });
  const picker = createFilePickerHost();
  return { audio, library, hostActions: mergeHostActions(audio, library, picker) };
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

test('主界面渲染：音量滑杆绑定 form.volume 并由 set_volume 提交', async () => {
  const { harness } = await openHarness();
  const tree = await harness.render();

  const sliders = findByType(tree, 'slider');
  assert.equal(sliders.length, 1);
  assert.equal(sliders[0].bind, 'form.volume');
  assert.equal(sliders[0].label, '音量');
  assert.equal(sliders[0].min, 0);
  assert.equal(sliders[0].max, 1);
  assert.equal(sliders[0].format, 'percent');
  assert.equal(sliders[0].onChange.action, 'set_volume');
  assert.deepEqual(sliders[0].onChange.params, {
    volume: '{{form.volume}}',
  });

  const actions = collectActionIds(tree);
  assert.equal(actions.includes('migrate_legacy'), false);
  assert.equal(actions.includes('archive_legacy'), false);
  assertNoActions(tree, ['migrate_legacy', 'archive_legacy']);
  assert.equal(actions.includes('set_volume'), true);

  await assertMatchesSnapshot(tree, new URL('main.snap.json', SNAPSHOTS));
});

test('曲目列表模板包含播放主按钮与次级操作，且不再出现迁移按钮', async () => {
  const { harness } = await openHarness();
  const tree = await harness.render();
  const trackList = findByType(tree, 'list').find(
    (node) => node.items && node.items.bind === 'state.tracks',
  );
  assert.ok(trackList, '找不到曲目列表');
  assert.equal(trackList.keyField, 'uri');
  assert.equal(trackList.item.type, 'column');

  const itemActions = collectActionIds(trackList.item);
  assert.deepEqual(itemActions.sort(), [
    'add_to_playlist',
    'play_track',
    'remove_from_playlist',
    'remove_track',
  ]);

  const buttons = findByType(trackList.item, 'button');
  const playButton = buttons.find((node) => node.label === '播放');
  assert.ok(playButton);
  assert.equal(playButton.variant, 'primary');
  assert.equal(playButton.compact, true);
});

test('交互：点击「播放全部」后界面切到正在播放状态并更新快照', async () => {
  const { harness } = await openHarness();
  const initial = await harness.render();
  const playAll = findByText(initial, '播放全部');
  assert.ok(playAll, '找不到播放全部按钮');
  const result = await harness.tap(playAll);
  assert.equal(result.ok, true);
  assert.equal(result.state.playback.playing, true);

  const playing = await harness.render();
  const status = findByType(playing, 'status')[0];
  assert.match(status.text, /正在播放：晚风\.mp3/);
  assert.equal(status.tone, 'primary');
  assert.ok(findByType(playing, 'slider').length === 1);
  await assertMatchesSnapshot(
    playing,
    new URL('playing.snap.json', SNAPSHOTS),
  );
});

test('窄屏 env.viewportClass=xs 使用紧凑头部布局', async () => {
  const { harness } = await openHarness();
  const tree = await harness.render({ env: { viewportClass: 'xs' } });
  const header = tree.children[0];
  assert.equal(header.type, 'column');
  const headerText = findByText(header, '音乐');
  assert.ok(headerText);
  await assertMatchesSnapshot(
    tree,
    new URL('compact.snap.json', SNAPSHOTS),
  );
});

test('快照：自动切歌后的歌词与封面区域', async () => {
  const { harness, audio } = await openHarness();
  await harness.dispatchAction('play_all');
  audio.setPosition(31000);
  await harness.emitEvent('playback', audio.state());
  const tree = await harness.render();
  assert.ok(findByTestKey(tree, 'never-used') === null);
  await assertMatchesSnapshot(
    tree,
    new URL('lyrics.snap.json', SNAPSHOTS),
  );
});
