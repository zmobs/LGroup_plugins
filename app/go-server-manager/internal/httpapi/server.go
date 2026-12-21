// Package httpapi 提供加密 HTTP 管理接口。
package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/dobuilder/go-server-manager/internal/config"
	"github.com/dobuilder/go-server-manager/internal/manage"
	"github.com/dobuilder/go-server-manager/internal/secure"
	"github.com/dobuilder/go-server-manager/internal/store"
	"github.com/dobuilder/go-server-manager/internal/tlsutil"
)

// Version 由 main 注入。
var Version = "0.1.0-dev"

const (
	headerAppID      = "X-GSM-App-Id"
	headerKeyVersion = "X-GSM-Key-Version"
	headerTimestamp  = "X-GSM-Timestamp"
	maxBodyBytes     = 4 << 20
)

// Server 是管理服务。
type Server struct {
	cfg      config.Config
	store    *store.Store
	mgr      *manage.Manager
	logger   *slog.Logger
	adminKey []byte
}

// New 构造管理服务。
func New(cfg config.Config, st *store.Store, mgr *manage.Manager, logger *slog.Logger) (*Server, error) {
	key, err := secure.DecodeKey(cfg.Admin.Key)
	if err != nil {
		return nil, fmt.Errorf("admin.key 无效：%w", err)
	}
	if logger == nil {
		logger = slog.Default()
	}
	return &Server{cfg: cfg, store: st, mgr: mgr, logger: logger, adminKey: key}, nil
}

type principal struct {
	AppID      string
	KeyVersion int
	Key        []byte
	Timestamp  int64
	Admin      bool
}

type apiFunc func(ctx context.Context, p principal, payload json.RawMessage) (any, error)

// Handler 返回路由。
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", s.handleHealth)
	mux.HandleFunc("/v1/info", s.handleInfo)
	mux.HandleFunc("/v1/status", s.wrap(true, s.handleStatus))
	mux.HandleFunc("/v1/apps/list", s.wrap(true, s.handleList))
	mux.HandleFunc("/v1/apps/get", s.wrap(true, s.handleGet))
	mux.HandleFunc("/v1/apps/create", s.wrap(true, s.handleCreate))
	mux.HandleFunc("/v1/apps/delete", s.wrap(true, s.handleDelete))
	mux.HandleFunc("/v1/apps/start", s.wrap(true, s.handleStart))
	mux.HandleFunc("/v1/apps/stop", s.wrap(true, s.handleStop))
	mux.HandleFunc("/v1/apps/restart", s.wrap(true, s.handleRestart))
	mux.HandleFunc("/v1/apps/rotate", s.wrap(true, s.handleRotate))
	mux.HandleFunc("/v1/apps/logs", s.wrap(true, s.handleLogs))
	mux.HandleFunc("/v1/apps/report", s.wrap(false, s.handleReport))
	return mux
}

// Serve 启动 HTTPS 服务，ctx 取消时优雅关闭。
func (s *Server) Serve(ctx context.Context) error {
	certFile, keyFile, err := tlsutil.Ensure(s.cfg)
	if err != nil {
		return err
	}
	srv := &http.Server{
		Addr:              s.cfg.Listen,
		Handler:           s.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}
	errCh := make(chan error, 1)
	go func() {
		s.logger.Info("go-server-manager 启动", "listen", s.cfg.Listen, "tls", true)
		errCh <- srv.ListenAndServeTLS(certFile, keyFile)
	}()
	select {
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		return srv.Shutdown(shutdownCtx)
	case err := <-errCh:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	}
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	writePlain(w, http.StatusOK, map[string]any{"ok": true, "service": "go-server-manager"})
}

func (s *Server) handleInfo(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	writePlain(w, http.StatusOK, map[string]any{
		"ok":         true,
		"service":    "go-server-manager",
		"version":    Version,
		"encryption": "aes-256-gcm",
		"envelope":   1,
		"tls":        true,
	})
}

func (s *Server) wrap(adminOnly bool, fn apiFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writePlain(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "code": "method_not_allowed"})
			return
		}
		p, err := s.authenticate(r)
		if err != nil {
			writePlain(w, http.StatusUnauthorized, map[string]any{"ok": false, "code": "unauthorized", "message": err.Error()})
			return
		}
		if adminOnly && !p.Admin {
			s.respondError(w, p, http.StatusForbidden, "forbidden", "该接口仅允许管理端调用")
			return
		}
		payload, err := s.decrypt(r, p)
		if err != nil {
			writePlain(w, http.StatusBadRequest, map[string]any{"ok": false, "code": "decrypt_failed", "message": err.Error()})
			return
		}
		data, err := fn(r.Context(), p, payload)
		if err != nil {
			code := "failed"
			status := http.StatusBadRequest
			if errors.Is(err, store.ErrNotFound) {
				code = "not_found"
				status = http.StatusNotFound
			}
			s.respondError(w, p, status, code, err.Error())
			return
		}
		s.respond(w, p, http.StatusOK, map[string]any{"ok": true, "data": data})
	}
}

func (s *Server) authenticate(r *http.Request) (principal, error) {
	appID := strings.TrimSpace(r.Header.Get(headerAppID))
	if appID == "" {
		return principal{}, errors.New("缺少 " + headerAppID)
	}
	version, err := strconv.Atoi(strings.TrimSpace(r.Header.Get(headerKeyVersion)))
	if err != nil || version <= 0 {
		return principal{}, errors.New("缺少或非法的 " + headerKeyVersion)
	}
	ts, err := strconv.ParseInt(strings.TrimSpace(r.Header.Get(headerTimestamp)), 10, 64)
	if err != nil {
		return principal{}, errors.New("缺少或非法的 " + headerTimestamp)
	}
	skew := int64(s.cfg.ClockSkewSeconds)
	now := time.Now().Unix()
	if ts < now-skew || ts > now+skew {
		return principal{}, errors.New("请求时间戳超出允许范围")
	}
	if appID == s.cfg.Admin.AppID {
		if version != s.cfg.Admin.KeyVersion {
			return principal{}, errors.New("管理端密钥版本不匹配")
		}
		return principal{AppID: appID, KeyVersion: version, Key: s.adminKey, Timestamp: ts, Admin: true}, nil
	}
	key, err := s.store.ActiveKey(r.Context(), appID, version)
	if err != nil {
		return principal{}, errors.New("应用或密钥版本不存在")
	}
	raw, err := secure.DecodeKey(key.Key)
	if err != nil {
		return principal{}, errors.New("密钥记录损坏")
	}
	return principal{AppID: appID, KeyVersion: version, Key: raw, Timestamp: ts}, nil
}

func (s *Server) decrypt(r *http.Request, p principal) (json.RawMessage, error) {
	body, err := io.ReadAll(io.LimitReader(r.Body, maxBodyBytes))
	if err != nil {
		return nil, err
	}
	text := strings.TrimSpace(string(body))
	if text == "" {
		return json.RawMessage(`{}`), nil
	}
	plaintext, err := secure.Open(p.Key, p.AppID, p.KeyVersion, p.Timestamp, "req", text)
	if err != nil {
		return nil, err
	}
	return json.RawMessage(plaintext), nil
}

func (s *Server) respond(w http.ResponseWriter, p principal, status int, value any) {
	raw, err := json.Marshal(value)
	if err != nil {
		writePlain(w, http.StatusInternalServerError, map[string]any{"ok": false, "code": "encode_failed"})
		return
	}
	token, err := secure.Seal(p.Key, p.AppID, p.KeyVersion, p.Timestamp, "resp", raw)
	if err != nil {
		writePlain(w, http.StatusInternalServerError, map[string]any{"ok": false, "code": "encrypt_failed"})
		return
	}
	w.Header().Set(headerAppID, p.AppID)
	w.Header().Set(headerKeyVersion, strconv.Itoa(p.KeyVersion))
	w.Header().Set(headerTimestamp, strconv.FormatInt(p.Timestamp, 10))
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.WriteHeader(status)
	_, _ = io.WriteString(w, token)
}

func (s *Server) respondError(w http.ResponseWriter, p principal, status int, code, message string) {
	s.respond(w, p, status, map[string]any{"ok": false, "code": code, "message": message})
}

func writePlain(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

// ---- handlers ----

func (s *Server) handleStatus(ctx context.Context, p principal, _ json.RawMessage) (any, error) {
	apps, err := s.mgr.List(ctx)
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"machine": s.mgr.Env(),
		"apps":    apps,
		"version": Version,
	}, nil
}

func (s *Server) handleList(ctx context.Context, _ principal, _ json.RawMessage) (any, error) {
	return s.mgr.List(ctx)
}

type idPayload struct {
	ID string `json:"id"`
}

func (s *Server) handleGet(ctx context.Context, _ principal, raw json.RawMessage) (any, error) {
	var payload idPayload
	if err := decode(raw, &payload); err != nil {
		return nil, err
	}
	return s.mgr.Get(ctx, strings.TrimSpace(payload.ID))
}

type createPayload struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Port int    `json:"port"`
}

func (s *Server) handleCreate(ctx context.Context, _ principal, raw json.RawMessage) (any, error) {
	var payload createPayload
	if err := decode(raw, &payload); err != nil {
		return nil, err
	}
	return s.mgr.Create(ctx, manage.CreateOptions{ID: payload.ID, Name: payload.Name, Port: payload.Port})
}

type deletePayload struct {
	ID       string `json:"id"`
	KeepData bool   `json:"keepData"`
}

func (s *Server) handleDelete(ctx context.Context, _ principal, raw json.RawMessage) (any, error) {
	var payload deletePayload
	if err := decode(raw, &payload); err != nil {
		return nil, err
	}
	if err := s.mgr.Delete(ctx, strings.TrimSpace(payload.ID), payload.KeepData); err != nil {
		return nil, err
	}
	return map[string]any{"deleted": payload.ID}, nil
}

func (s *Server) handleStart(ctx context.Context, _ principal, raw json.RawMessage) (any, error) {
	return s.lifecycle(ctx, raw, s.mgr.Start)
}

func (s *Server) handleStop(ctx context.Context, _ principal, raw json.RawMessage) (any, error) {
	return s.lifecycle(ctx, raw, s.mgr.Stop)
}

func (s *Server) handleRestart(ctx context.Context, _ principal, raw json.RawMessage) (any, error) {
	return s.lifecycle(ctx, raw, s.mgr.Restart)
}

func (s *Server) lifecycle(ctx context.Context, raw json.RawMessage, action func(context.Context, string) error) (any, error) {
	var payload idPayload
	if err := decode(raw, &payload); err != nil {
		return nil, err
	}
	id := strings.TrimSpace(payload.ID)
	if err := action(ctx, id); err != nil {
		return nil, err
	}
	return map[string]any{"id": id, "ok": true}, nil
}

type rotatePayload struct {
	ID             string `json:"id"`
	RevokePrevious bool   `json:"revokePrevious"`
}

func (s *Server) handleRotate(ctx context.Context, _ principal, raw json.RawMessage) (any, error) {
	var payload rotatePayload
	if err := decode(raw, &payload); err != nil {
		return nil, err
	}
	return s.mgr.RotateKey(ctx, strings.TrimSpace(payload.ID), payload.RevokePrevious)
}

type logsPayload struct {
	ID    string `json:"id"`
	Lines int    `json:"lines"`
}

func (s *Server) handleLogs(ctx context.Context, _ principal, raw json.RawMessage) (any, error) {
	var payload logsPayload
	if err := decode(raw, &payload); err != nil {
		return nil, err
	}
	output, err := s.mgr.Logs(ctx, strings.TrimSpace(payload.ID), payload.Lines)
	if err != nil {
		return nil, err
	}
	return map[string]any{"id": payload.ID, "output": output}, nil
}

type reportPayload struct {
	ID      string          `json:"id"`
	Payload json.RawMessage `json:"payload"`
}

func (s *Server) handleReport(ctx context.Context, p principal, raw json.RawMessage) (any, error) {
	var payload reportPayload
	if err := decode(raw, &payload); err != nil {
		return nil, err
	}
	id := strings.TrimSpace(payload.ID)
	if id == "" {
		id = p.AppID
	}
	if id != p.AppID {
		return nil, errors.New("只能上报自身状态")
	}
	if err := s.mgr.Report(ctx, id, string(payload.Payload)); err != nil {
		return nil, err
	}
	return map[string]any{"id": id, "accepted": true}, nil
}

func decode(raw json.RawMessage, out any) error {
	if len(strings.TrimSpace(string(raw))) == 0 {
		raw = json.RawMessage(`{}`)
	}
	return json.Unmarshal(raw, out)
}

// Addr 返回实际监听地址，便于测试。
func (s *Server) Addr() string {
	return s.cfg.Listen
}
