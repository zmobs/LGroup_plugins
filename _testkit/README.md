# 插件测试工具包（_testkit）

供 `lg-plugin` 内各插件在 `tests/*.test.mjs` 中复用，不随插件打包发布。

## 基本用法

```js
import { createPluginHarness } from '../../_testkit/index.mjs';

const harness = await createPluginHarness({
  pluginDir: new URL('../', import.meta.url),
  hostActions: {
    'audio.playback.play': (params) => ({
      ok: true,
      state: { playing: true },
      form: {},
    }),
  },
});

await harness.onLoad();
const tree = await harness.render();
await harness.dispatchAction('refresh', {});
await harness.emitEvent('playback', { playing: true });
```

常用入口：

- `createPluginHarness(options)`：在 `node:vm` 沙箱里加载 `manifest.runtime.entry`，提供
  `onLoad` / `render` / `dispatchAction` / `dispatchActionRef` / `emitEvent` / `tap` /
  `setForm`，并记录 `hostCalls` 与 `unsupportedHostCalls`。
- `createAudioPlaybackHost()` / `createLibraryHost()` / `createBrowserHost()` / `createFilePickerHost()` / `mergeHostActions()`
  ：常用能力域的 fake host action；测试未提供的宿主动作会记入 `unsupportedHostCalls`。
- `findByType` / `findByText` / `findByTestKey` / `findNodes` / `collectActionIds` /
  `assertNoActions`：组件树查询与动作断言。
- `assertMatchesSnapshot(tree, new URL('./snapshots/main.snap.json', import.meta.url))`
  ：树快照断言；运行 `UPDATE_SNAPSHOTS=1 node --test tests` 或 `pluginctl test <目录> --update-snapshots`
  生成/更新。
- `UI_TYPES`：与宿主 `kPluginComponents` 对齐的组件白名单，render 会校验未知组件。
- `node _testkit/run_all.mjs`：枚举仓库内所有插件的 `tests/*.test.mjs` 并统一运行（CI 用）。

## 约束

- 测试必须使用真实的 `main.js`，不要复制一份业务逻辑。
- 测试文件命名 `tests/*.test.mjs`，使用 Node 内置 `node:test` 与 `node:assert/strict`，不引入额外 npm 依赖。
- 宿主调用要由显式 fake 覆盖，测试结束可断言 `unsupportedHostCalls` 为空。
- 快照只保存规范化后的组件树，随插件源码提交；`pluginctl test` / `pluginctl ship` 会随包前统一执行。
