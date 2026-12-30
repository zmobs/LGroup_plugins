# lg-plugin

官方插件源码 monorepo，是插件源码的唯一来源。应用仓库 `LGroup/` 只保留运行时、
宿主能力与发布脚本。

## 布局

```
lg-plugin/
  com.dobuilder.cleaner/        # 一个插件一个目录，目录名 = manifest.id
  com.dobuilder.deepseek_peak/
  com.dobuilder.hosts/
  com.dobuilder.js_console/      # JS 控制台（声明式界面 + 宿主 js_console.* 动作）
  com.dobuilder.keyboard_music/
  com.dobuilder.motto/
  com.dobuilder.music/
  com.dobuilder.network/
  com.dobuilder.opencode/
  com.dobuilder.qr_code/
  com.dobuilder.sqlite_editor/
  com.dobuilder.startup/
  com.dobuilder.system_info/
  com.dobuilder.server_manager/
  com.dobuilder.web_bookmarks/
```

- 不再维护 `index.json`；发布脚本按目录枚举，`pluginctl pack` 只收集 manifest
  引用到的运行时文件。
- 新增插件：直接在根目录建 `<manifest.id>/`；`LGroup/desktop/plugin-template` 可复制。
- 自动化测试：共享工具在 `_testkit/`，插件测试放 `<插件>/tests/*.test.mjs`；示例见
  `com.dobuilder.music/tests/`。运行 `pluginctl test <插件目录>` 或
  `pluginctl test --all --plugin-root ..\lg-plugin`。

## 发布

声明式 / QuickJS 插件默认本地直传，不需要 GitHub：

```bash
pluginctl validate ./com.dobuilder.motto
pluginctl test ./com.dobuilder.motto
pluginctl ship ./com.dobuilder.motto --version 1.0.2
```

LGroup 里的批量脚本（`desktop/scripts/publish_official_plugins.ps1`）默认读取
`LGroup` 同级的本仓库；也可以用 `-PluginRoot` 指定路径。

GitHub Release 路径下，一个仓库放多个插件时 tag 必须带插件 id：

```bash
pluginctl release ./com.dobuilder.motto --version 1.0.2
# tag: com.dobuilder.motto-v1.0.2
```

`.github/workflows/release.yml` 监听 `*-v*`：从 tag 截出插件目录，用
`scripts/package.py` 生成 3 个平台的同名 zip + `.sha256`，连同 `manifest.json`
与 `ui.json` 发到 Release（脚本 UI 没有 `ui.json` 时补 `{}`）。管理台
「插件 → 发布」的「远程构建并发布」就是走这条链路。

市场台账里的 `repo` 字段按插件登记；已登记的插件不会被 `register` 覆盖，换仓库后
继续用 `ship` 直传，或手工更新服务端 `market_plugins.repo`。

## 与 LGroup 的关系

- `LGroup/desktop/test` 里的插件用例默认读取 `../lg-plugin`；未检出时相关用例跳过。
- CI 需要把本仓库检出到工作区根目录的 `lg-plugin/`（见 LGroup 的
  `.github/workflows/ci.yaml`）。
- 宿主侧仍保留各插件对应的 Dart 动作与卡片；插件包只负责声明式/脚本 UI。

## 许可证

- 代码：[Apache License 2.0](LICENSE)，版权声明见 [NOTICE](NOTICE)。
- 商标：Apache-2.0 不授予商标权，`LGroup` / `DoBuilder` 名称与图标的使用规则见 [TRADEMARK.md](TRADEMARK.md)。
- 命名空间：`com.dobuilder.*` 为官方插件 ID 命名空间，第三方插件请用自有命名空间。
