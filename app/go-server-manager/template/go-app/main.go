// Package main 是 go-server-manager 的 Go + SQLite 托管应用基础模板。
//
// 模板演示了托管应用的最小闭环：
//   - 读取创建时注入的 app.json（appId / 端口 / 版本化密钥）；
//   - 用标准库启动 HTTP 服务，/health 明文探活；
//   - 业务接口走 AES-256-GCM 信封加密；
//   - 定期把自身状态加密上报给 go-server-manager。
package main

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/tls"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	_ "modernc.org/sqlite"
)

const version = "0.1.0"

type appConfig struct {
	AppID                     string `json:"appId"`
	Name                      string `json:"name"`
	Listen                    string `json:"listen"`
	DBPath                    string `json:"dbPath"`
	KeyVersion                int    `json:"keyVersion"`
	Key                       string `json:"key"`
	ManagerURL                string `json:"managerUrl"`
	ReportInterval            int    `json:"reportIntervalSeconds"`
	ManagerInsecureSkipVerify bool   `json:"managerInsecureSkipVerify"`
}

type application struct {
	cfg       appConfig
	key       []byte
	db        *sql.DB
	startedAt time.Time
	logger    *slog.Logger
}

func main() {
	configPath := flag.String("config", "app.json", "app.json 路径")
	flag.Parse()

	logger := slog.New(slog.NewJSONHandler(os.Stderr, nil))
	cfg, err := loadConfig(*configPath)
	if err != nil {
		logger.Error("读取配置失败", "error", err)
		os.Exit(1)
	}
	key, err := decodeKey(cfg.Key)
	if err != nil {
		logger.Error("密钥无效", "error", err)
		os.Exit(1)
	}
	if err := os.MkdirAll(filepath.Dir(cfg.DBPath), 0o750); err != nil {
		logger.Error("创建数据目录失败", "error", err)
		os.Exit(1)
	}
	db, err := sql.Open("sqlite", cfg.DBPath)
	if err != nil {
		logger.Error("打开 SQLite 失败", "error", err)
		os.Exit(1)
	}
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(`CREATE TABLE IF NOT EXISTS reports (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		payload TEXT NOT NULL,
		created_at TEXT NOT NULL
	)`); err != nil {
		logger.Error("初始化 SQLite 失败", "error", err)
		os.Exit(1)
	}

	app := &application{cfg: cfg, key: key, db: db, startedAt: time.Now(), logger: logger}
	mux := http.NewServeMux()
	mux.HandleFunc("/health", app.handleHealth)
	mux.HandleFunc("/v1/status", app.handleStatus)
	mux.HandleFunc("/v1/echo", app.handleEcho)

	srv := &http.Server{Addr: cfg.Listen, Handler: mux, ReadHeaderTimeout: 10 * time.Second}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	go app.reportLoop(ctx)
	go func() {
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdownCtx)
	}()
	logger.Info("托管应用启动", "appId", cfg.AppID, "listen", cfg.Listen, "version", version)
	if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		logger.Error("服务退出", "error", err)
		os.Exit(1)
	}
}

func loadConfig(path string) (appConfig, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return appConfig{}, err
	}
	var cfg appConfig
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return appConfig{}, err
	}
	if cfg.Listen == "" {
		cfg.Listen = "127.0.0.1:9200"
	}
	if cfg.DBPath == "" {
		cfg.DBPath = "app.db"
	}
	if cfg.ReportInterval <= 0 {
		cfg.ReportInterval = 30
	}
	return cfg, nil
}

func (a *application) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "appId": a.cfg.AppID, "version": version})
}

func (a *application) handleStatus(w http.ResponseWriter, r *http.Request) {
	a.withEnvelope(w, r, func(_ json.RawMessage) (any, error) {
		return a.status(), nil
	})
}

func (a *application) handleEcho(w http.ResponseWriter, r *http.Request) {
	a.withEnvelope(w, r, func(payload json.RawMessage) (any, error) {
		return map[string]any{"echo": json.RawMessage(payload), "appId": a.cfg.AppID}, nil
	})
}

func (a *application) status() map[string]any {
	hostname, _ := os.Hostname()
	var reports int
	_ = a.db.QueryRow(`SELECT COUNT(1) FROM reports`).Scan(&reports)
	return map[string]any{
		"appId":      a.cfg.AppID,
		"name":       a.cfg.Name,
		"version":    version,
		"hostname":   hostname,
		"uptimeSec":  int(time.Since(a.startedAt).Seconds()),
		"reports":    reports,
		"reportedAt": time.Now().UTC().Format(time.RFC3339),
	}
}

func (a *application) withEnvelope(w http.ResponseWriter, r *http.Request, fn func(json.RawMessage) (any, error)) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "code": "method_not_allowed"})
		return
	}
	appID := strings.TrimSpace(r.Header.Get("X-GSM-App-Id"))
	verRaw := strings.TrimSpace(r.Header.Get("X-GSM-Key-Version"))
	tsRaw := strings.TrimSpace(r.Header.Get("X-GSM-Timestamp"))
	ver, err := strconv.Atoi(verRaw)
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "code": "unauthorized"})
		return
	}
	ts, err := strconv.ParseInt(tsRaw, 10, 64)
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "code": "unauthorized"})
		return
	}
	if appID != a.cfg.AppID || ver != a.cfg.KeyVersion {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "code": "unauthorized"})
		return
	}
	if d := time.Since(time.Unix(ts, 0)); d > 5*time.Minute || d < -5*time.Minute {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "code": "stale"})
		return
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, 4<<20))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "code": "read_failed"})
		return
	}
	plaintext := []byte(`{}`)
	if len(bytes.TrimSpace(body)) > 0 {
		plaintext, err = openEnvelope(a.key, appID, ver, ts, "req", string(body))
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "code": "decrypt_failed"})
			return
		}
	}
	data, err := fn(json.RawMessage(plaintext))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "code": "failed", "message": err.Error()})
		return
	}
	raw, _ := json.Marshal(map[string]any{"ok": true, "data": data})
	token, err := sealEnvelope(a.key, appID, ver, ts, "resp", raw)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "code": "encrypt_failed"})
		return
	}
	w.Header().Set("X-GSM-App-Id", appID)
	w.Header().Set("X-GSM-Key-Version", strconv.Itoa(ver))
	w.Header().Set("X-GSM-Timestamp", strconv.FormatInt(ts, 10))
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, token)
}

func (a *application) reportLoop(ctx context.Context) {
	if strings.TrimSpace(a.cfg.ManagerURL) == "" {
		return
	}
	ticker := time.NewTicker(time.Duration(a.cfg.ReportInterval) * time.Second)
	defer ticker.Stop()
	for {
		if err := a.report(ctx); err != nil {
			a.logger.Warn("上报状态失败", "error", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (a *application) report(ctx context.Context) error {
	status := a.status()
	raw, _ := json.Marshal(status)
	_, _ = a.db.Exec(`INSERT INTO reports (payload, created_at) VALUES (?, ?)`,
		string(raw), time.Now().UTC().Format(time.RFC3339))

	body, _ := json.Marshal(map[string]any{"id": a.cfg.AppID, "payload": status})
	token, err := sealEnvelope(a.key, a.cfg.AppID, a.cfg.KeyVersion, time.Now().Unix(), "req", body)
	if err != nil {
		return err
	}
	url := strings.TrimRight(a.cfg.ManagerURL, "/") + "/v1/apps/report"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, strings.NewReader(token))
	if err != nil {
		return err
	}
	req.Header.Set("X-GSM-App-Id", a.cfg.AppID)
	req.Header.Set("X-GSM-Key-Version", strconv.Itoa(a.cfg.KeyVersion))
	req.Header.Set("X-GSM-Timestamp", strconv.FormatInt(time.Now().Unix(), 10))
	req.Header.Set("Content-Type", "text/plain; charset=utf-8")
	client := &http.Client{Timeout: 15 * time.Second}
	if a.cfg.ManagerInsecureSkipVerify {
		client.Transport = &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}}
	}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		return fmt.Errorf("manager 返回 HTTP %d", resp.StatusCode)
	}
	return nil
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

// ---- 信封加密（与 go-server-manager 协议一致）----

func decodeKey(value string) ([]byte, error) {
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(value))
	if err != nil {
		return nil, err
	}
	if len(raw) != 32 {
		return nil, fmt.Errorf("密钥必须是 32 字节")
	}
	return raw, nil
}

func associated(appID string, version int, timestamp int64, direction string) []byte {
	return []byte(appID + "|" + strconv.Itoa(version) + "|" + strconv.FormatInt(timestamp, 10) + "|" + direction)
}

func sealEnvelope(key []byte, appID string, version int, timestamp int64, direction string, plaintext []byte) (string, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	sealed := gcm.Seal(nonce, nonce, plaintext, associated(appID, version, timestamp, direction))
	return base64.StdEncoding.EncodeToString(sealed), nil
}

func openEnvelope(key []byte, appID string, version int, timestamp int64, direction string, token string) ([]byte, error) {
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(token))
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	if len(raw) < gcm.NonceSize() {
		return nil, fmt.Errorf("密文过短")
	}
	nonce := raw[:gcm.NonceSize()]
	ciphertext := raw[gcm.NonceSize():]
	return gcm.Open(nil, nonce, ciphertext, associated(appID, version, timestamp, direction))
}
