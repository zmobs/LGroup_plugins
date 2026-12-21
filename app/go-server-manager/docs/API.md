# go-server-manager API

所有管理接口都是 `POST`，且要求请求体为加密信封。
明文接口只有 `/healthz` 与 `/v1/info`。

## 信封格式

- 密钥：32 字节（AES-256-GCM），base64 传输。
- 请求头：
  - `X-GSM-App-Id`：应用 id；管理端为配置里的 `admin.appId`。
  - `X-GSM-Key-Version`：密钥版本号，从 1 开始。
  - `X-GSM-Timestamp`：Unix 秒；服务端默认允许 ±300 秒。
- 请求体：`base64(nonce(12) || ciphertext)`，`Content-Type: text/plain`。
- AAD：
  - 请求：`<appId>|<keyVersion>|<timestamp>|req`
  - 响应：`<appId>|<keyVersion>|<timestamp>|resp`
- 响应体同样是 `base64(nonce || ciphertext)`，响应头回显上述三个头。

解密失败、密钥版本不存在或时间戳过期时，服务端返回明文 JSON 错误（无法加密）。

## 响应形状

成功：

```json
{ "ok": true, "data": { } }
```

失败（已成功解密请求时）：

```json
{ "ok": false, "code": "not_found", "message": "store: 记录不存在" }
```

## 明文接口

### GET /healthz

```json
{ "ok": true, "service": "go-server-manager" }
```

### GET /v1/info

```json
{
  "ok": true,
  "service": "go-server-manager",
  "version": "0.1.0",
  "encryption": "aes-256-gcm",
  "envelope": 1,
  "tls": true
}
```

## 管理接口（admin）

### POST /v1/status

请求：`{}`

响应 `data`：

```json
{
  "machine": {
    "os": "linux", "arch": "amd64", "hostname": "srv",
    "cpus": 8, "memoryTotal": 0, "memoryAvailable": 0,
    "diskTotal": 0, "diskFree": 0, "ports": ["22", "8443"]
  },
  "apps": [],
  "version": "0.1.0"
}
```

### POST /v1/apps/list

请求：`{}`，返回托管应用数组。

### POST /v1/apps/get

请求：`{ "id": "billing" }`

### POST /v1/apps/create

请求：

```json
{ "id": "billing", "name": "Billing API", "port": 0 }
```

- `id`：`^[a-z][a-z0-9_-]{1,40}$`
- `port`：`0` 表示从 `basePort` 自动分配

响应 `data`（密钥只返回这一次）：

```json
{
  "app": { "id": "billing", "name": "Billing API", "status": "running", "port": 9200 },
  "keyVersion": 1,
  "key": "<base64 32 bytes>"
}
```

### POST /v1/apps/delete

请求：`{ "id": "billing", "keepData": false }`

### POST /v1/apps/start | stop | restart

请求：`{ "id": "billing" }`

### POST /v1/apps/rotate

请求：`{ "id": "billing", "revokePrevious": false }`

响应：

```json
{ "appId": "billing", "keyVersion": 2, "key": "<base64 32 bytes>" }
```

### POST /v1/apps/logs

请求：`{ "id": "billing", "lines": 200 }`

响应：`{ "id": "billing", "output": "..." }`

## 托管应用接口（应用自身密钥）

### POST /v1/apps/report

请求：

```json
{ "id": "billing", "payload": { "healthy": true } }
```

- 只能上报自身状态：`id` 必须等于请求头里的 `X-GSM-App-Id`（省略 `id` 时默认取它）。
- 服务端会写入 SQLite 的 `app_status` 与 `events`。

## 客户端示例（Go 片段）

```go
ts := time.Now().Unix()
token, _ := secure.Seal(key, appID, keyVersion, ts, "req", []byte(`{}`))
req, _ := http.NewRequest("POST", baseURL+"/v1/status", strings.NewReader(token))
req.Header.Set("X-GSM-App-Id", appID)
req.Header.Set("X-GSM-Key-Version", strconv.Itoa(keyVersion))
req.Header.Set("X-GSM-Timestamp", strconv.FormatInt(ts, 10))
resp, _ := client.Do(req)
body, _ := io.ReadAll(resp.Body)
plaintext, _ := secure.Open(key, appID, keyVersion, ts, "resp", string(body))
```
