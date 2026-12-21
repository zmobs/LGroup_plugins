package httpapi

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/dobuilder/go-server-manager/internal/config"
	"github.com/dobuilder/go-server-manager/internal/manage"
	"github.com/dobuilder/go-server-manager/internal/secure"
	"github.com/dobuilder/go-server-manager/internal/store"
)

type harness struct {
	srv   *Server
	http  *httptest.Server
	admin []byte
	cfg   config.Config
	ctx   context.Context
	store *store.Store
	mgr   *manage.Manager
}

func newHarness(t *testing.T) *harness {
	t.Helper()
	ctx := context.Background()
	dir := t.TempDir()
	key, err := secure.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	templateDir, err := filepath.Abs(filepath.Join("..", "..", "template", "go-app"))
	if err != nil {
		t.Fatal(err)
	}
	cfg := config.Config{
		Listen:           "127.0.0.1:0",
		PublicURL:        "https://127.0.0.1:8443",
		DataDir:          dir,
		AppsDir:          filepath.Join(dir, "apps"),
		DBPath:           filepath.Join(dir, "state.db"),
		TemplateDir:      templateDir,
		BasePort:         9400,
		RunUser:          "nobody",
		ClockSkewSeconds: 300,
		Admin:            config.Admin{AppID: "admin", Key: secure.EncodeKey(key), KeyVersion: 1},
		Runtime:          config.Runtime{Mode: "record", Build: false},
	}
	st, err := store.Open(ctx, cfg.DBPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	mgr := manage.New(cfg, st)
	srv, err := New(cfg, st, mgr, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(srv.Handler())
	t.Cleanup(ts.Close)
	return &harness{srv: srv, http: ts, admin: key, cfg: cfg, ctx: ctx, store: st, mgr: mgr}
}

func (h *harness) call(t *testing.T, appID string, version int, key []byte, path string, payload any) (int, map[string]any) {
	t.Helper()
	ts := time.Now().Unix()
	raw, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	token, err := secure.Seal(key, appID, version, ts, "req", raw)
	if err != nil {
		t.Fatal(err)
	}
	req, err := http.NewRequest(http.MethodPost, h.http.URL+path, strings.NewReader(token))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set(headerAppID, appID)
	req.Header.Set(headerKeyVersion, strconv.Itoa(version))
	req.Header.Set(headerTimestamp, strconv.FormatInt(ts, 10))
	req.Header.Set("Content-Type", "text/plain; charset=utf-8")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	text := strings.TrimSpace(string(body))
	if strings.HasPrefix(text, "{") {
		var plain map[string]any
		_ = json.Unmarshal(body, &plain)
		return resp.StatusCode, plain
	}
	plaintext, err := secure.Open(key, appID, version, ts, "resp", text)
	if err != nil {
		t.Fatalf("open response: %v (body=%q)", err, text)
	}
	var out map[string]any
	if err := json.Unmarshal(plaintext, &out); err != nil {
		t.Fatalf("decode response: %v (%s)", err, plaintext)
	}
	return resp.StatusCode, out
}

func TestStatusAndCreate(t *testing.T) {
	h := newHarness(t)

	status, body := h.call(t, "admin", 1, h.admin, "/v1/status", map[string]any{})
	if status != http.StatusOK || body["ok"] != true {
		t.Fatalf("status=%d body=%v", status, body)
	}

	createStatus, createBody := h.call(t, "admin", 1, h.admin, "/v1/apps/create", map[string]any{
		"id": "demo", "name": "Demo",
	})
	if createStatus != http.StatusOK {
		t.Fatalf("create status=%d body=%v", createStatus, createBody)
	}
	data, _ := createBody["data"].(map[string]any)
	if data == nil || data["key"] == "" || data["keyVersion"] != float64(1) {
		t.Fatalf("create data=%v", createBody["data"])
	}

	listStatus, listBody := h.call(t, "admin", 1, h.admin, "/v1/apps/list", map[string]any{})
	if listStatus != http.StatusOK {
		t.Fatalf("list status=%d body=%v", listStatus, listBody)
	}
}

func TestAppReportAndForbidden(t *testing.T) {
	h := newHarness(t)
	_, created := h.call(t, "admin", 1, h.admin, "/v1/apps/create", map[string]any{"id": "demo"})
	data, _ := created["data"].(map[string]any)
	appKeyText, _ := data["key"].(string)
	appKey, err := secure.DecodeKey(appKeyText)
	if err != nil {
		t.Fatal(err)
	}

	reportStatus, reportBody := h.call(t, "demo", 1, appKey, "/v1/apps/report", map[string]any{
		"id": "demo", "payload": map[string]any{"healthy": true},
	})
	if reportStatus != http.StatusOK || reportBody["ok"] != true {
		t.Fatalf("report status=%d body=%v", reportStatus, reportBody)
	}

	forbiddenStatus, forbiddenBody := h.call(t, "demo", 1, appKey, "/v1/status", map[string]any{})
	if forbiddenStatus != http.StatusForbidden || forbiddenBody["ok"] != false {
		t.Fatalf("forbidden status=%d body=%v", forbiddenStatus, forbiddenBody)
	}

	unauthorized, _ := h.call(t, "demo", 1, []byte(strings.Repeat("x", 32)), "/v1/apps/report", map[string]any{"id": "demo"})
	if unauthorized != http.StatusBadRequest {
		t.Fatalf("unauthorized status=%d", unauthorized)
	}
}
