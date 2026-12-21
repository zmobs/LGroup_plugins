# go-server-manager

运行在远端 Linux 上的独立应用：一个 **Go + SQLite** 的服务端管理程序，对外提供
**TLS + AES-256-GCM 双层加密** 的 HTTP 接口，用来：

- 上报机器设备状态（CPU、内存、磁盘、端口、负载等）；
- 托管同一个 Go + SQLite 应用的多个实例（创建 / 删除 / 启停 / 日志 / 状态上报）；
- 为每个被托管应用分配 **appId + 带版本的密钥**，并提供统一的加密通道；
- 作为后续新应用的 **Go + SQLite 基础模板**（`template/go-app`）。

配套插件：`lg-plugin/com.dobuilder.server_manager`（面板），通过服务器 URL 连接本服务。

> 旧的 SSH 版 `lg-server/server_manager` 与 `LGroup/desktop/plugins/com.dqq.server_manager`
> 保留但已标记废弃，不再演进。

## 架构

```text
面板插件 (declarative ui.json + 宿主 server_manager.* 动作)
   │  HTTPS（自签名或自有证书）
   ▼
go-server-manager
   │  AES-256-GCM 信封（appId + keyVersion + timestamp + 方向）
   ├── SQLite: apps / app_keys / app_status / events
   ├── 机器状态采集
   └── systemd: gsm-<id>.service
          │
          ▼
   托管应用（template/go-app 生成，serverapp 非 root 运行）
          └── 定时用自身密钥把状态加密上报回 /v1/apps/report
```

## 目录

```text
go-server-manager/
  cmd/go-server-manager/     入口（init / serve / env / version）
  internal/config            配置
  internal/secure            AES-256-GCM 信封协议
  internal/store             SQLite 持久化
  internal/system            机器状态采集
  internal/systemd           systemd 单元
  internal/manage            应用创建/删除/启停/密钥轮换
  internal/httpapi           加密 HTTP 接口
  internal/tlsutil           自签名证书
  template/go-app            Go + SQLite 托管应用基础模板
  deploy/                    install.sh / service / 配置示例
  docs/API.md                协议与接口
```

## 快速开始

```bash
# 1. 构建（Linux amd64）
make build-linux

# 2. 安装到远端 Debian/Ubuntu
scp bin/go-server-manager-linux-amd64 user@host:/tmp/
ssh user@host 'sudo bash /path/to/deploy/install.sh /tmp/go-server-manager-linux-amd64'
```

`install.sh` 会：

- 安装 `/usr/local/bin/go-server-manager`；
- 安装模板到 `/usr/local/share/go-server-manager/template/go-app`；
- 创建 `serverapp` 运行用户；
- 生成 `/etc/go-server-manager/config.json`、管理密钥与自签名 TLS 证书；
- 注册并启动 `go-server-manager.service`。

初始化时终端会打印一次管理端凭据（服务器 URL / appId / 密钥版本 / 密钥），
把它们填入面板插件即可。

本地开发（record 模式，不调用 systemd）：

```bash
go run ./cmd/go-server-manager init --config ./config.dev.json --data-dir ./data
go run ./cmd/go-server-manager serve --config ./config.dev.json
```

## 加密协议

传输层为 HTTPS；载荷再套一层 AES-256-GCM 信封：

- 密钥：32 字节（AES-256），每个 appId 独立，带 `keyVersion`；
- 请求头：`X-GSM-App-Id`、`X-GSM-Key-Version`、`X-GSM-Timestamp`；
- 请求体：`base64(nonce || ciphertext)`；
- AAD：`appId|keyVersion|timestamp|req`；响应方向为 `resp`；
- 时间戳默认允许 ±300 秒偏移，拒绝过期请求。

完整说明与接口列表见 [docs/API.md](docs/API.md)。

## 托管应用模板

`template/go-app` 是一个可直接编译的 Go 模块：

- `GET /health`：明文探活；
- `POST /v1/status`、`POST /v1/echo`：加密业务接口；
- 启动后每 30 秒把自身状态加密上报给管理器；
- 使用 SQLite 保存上报历史。

创建应用时管理器会：

1. 复制模板到 `<appsDir>/<id>/`；
2. 写入 `app.json`（appId、端口、密钥版本、密钥、管理器地址）；
3. 执行 `go build -o bin/managed-app .`；
4. 生成并启动 `gsm-<id>.service`。

> 服务器需要安装 Go 工具链，并能在编译时拉取 `modernc.org/sqlite`
> （纯 Go 驱动，无需 cgo）。也可以设置 `runtime.build=false`，
> 先只登记与生成 `app.json`。

## 配置

见 `deploy/config.example.json`。关键项：

| 字段 | 说明 |
| --- | --- |
| `listen` | HTTPS 监听地址，默认 `:8443` |
| `publicUrl` | 面板与托管应用访问的对外地址 |
| `dataDir` / `appsDir` / `dbPath` | 数据目录、应用目录、SQLite 路径 |
| `templateDir` | 托管应用模板目录 |
| `runUser` | 托管应用的运行用户，默认 `serverapp` |
| `runtime.mode` | `systemd`（Linux）或 `record`（仅登记） |
| `runtime.build` | 创建时是否执行 `go build` |
| `admin` | 面板使用的管理端 appId / 密钥 / 版本 |
| `tls.autoSelfSigned` | 证书缺失时自动生成自签名证书 |

## 安全边界

- 管理端与每个应用使用不同密钥，密钥有版本，可轮换；
- 载荷在 TLS 之上再做 AES-GCM，防篡改、防重放（时间戳 + 方向 AAD）；
- 托管应用以非 root 的 `serverapp` 运行，systemd 单元限制权限；
- 管理服务不提供任意 shell / 任意 SQL，仅提供固定接口；
- 管理密钥只在 `init` 时输出一次，写入 `config.json`（0600）。

## 构建与测试

```bash
go mod tidy
go test ./...
make build-linux
cd template/go-app && go build ./...
```
