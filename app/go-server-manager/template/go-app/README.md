# Go + SQLite 托管应用基础模板

这个模板由 `go-server-manager` 在创建应用时复制到 `<appsDir>/<id>/`，也可以手动复制用于新应用。

## 契约

- 读取 `app.json`：由管理器注入，包含 `appId`、端口、密钥版本与密钥。
- `GET /health`：明文探活。
- `POST /v1/status`：加密返回自身状态。
- `POST /v1/echo`：加密回显，便于联调。
- 每 `reportIntervalSeconds` 秒向管理器 `/v1/apps/report` 加密上报状态。

## 二次开发

1. 在 `main.go` 里增加业务接口，复用 `withEnvelope` 处理鉴权与加解密。
2. 业务数据继续使用 `modernc.org/sqlite`（纯 Go，无需 cgo）。
3. 不要把 `app.json` 提交到版本库。

## 构建

```bash
go build -o bin/managed-app .
./bin/managed-app -config app.json
```
