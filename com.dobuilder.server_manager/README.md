# com.dobuilder.server_manager

go-server-manager 的标准声明式面板插件。

- 传输：HTTPS（可允许自签名证书）+ AES-256-GCM 信封；
- 配置：服务器 URL、App ID、密钥版本、base64 密钥；
- 能力：查看机器状态、应用列表、创建/删除/启停应用、密钥轮换、日志；
- 权限：`network`（由宿主 `gsm.*` 动作执行，插件不接触任意 URL）。

## 安装

1. 在远端 Linux 安装并启动 `go-server-manager`（见 `lg-plugin/app/go-server-manager`）。
2. 执行 `go-server-manager init` 获取管理端 App ID 与密钥。
3. 在 DoBuilder「插件管理 → 从文件夹安装」选择本目录。
4. 打开插件，填入 URL / App ID / 密钥版本 / 密钥，保存并测试连接。

## 与旧插件的关系

旧的 `com.dqq.server_manager`（SSH + CLI）保留但已废弃；本插件通过 HTTP 与独立的
go-server-manager 通信，不再依赖 SSH 与远端 CLI 路径。
