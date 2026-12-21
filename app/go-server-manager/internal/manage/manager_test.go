package manage

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/dobuilder/go-server-manager/internal/config"
	"github.com/dobuilder/go-server-manager/internal/store"
)

func testManager(t *testing.T) (*Manager, context.Context) {
	t.Helper()
	ctx := context.Background()
	dir := t.TempDir()
	st, err := store.Open(ctx, filepath.Join(dir, "state.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	templateDir, err := filepath.Abs(filepath.Join("..", "..", "template", "go-app"))
	if err != nil {
		t.Fatal(err)
	}
	cfg := config.Config{
		DataDir:     dir,
		AppsDir:     filepath.Join(dir, "apps"),
		DBPath:      filepath.Join(dir, "state.db"),
		TemplateDir: templateDir,
		PublicURL:   "https://127.0.0.1:8443",
		BasePort:    9300,
		RunUser:     "nobody",
		Runtime:     config.Runtime{Mode: "record", Build: false},
	}
	return New(cfg, st), ctx
}

func TestCreateRotateDelete(t *testing.T) {
	m, ctx := testManager(t)
	result, err := m.Create(ctx, CreateOptions{ID: "demo", Name: "Demo"})
	if err != nil {
		t.Fatal(err)
	}
	if result.KeyVersion != 1 || result.Key == "" {
		t.Fatalf("unexpected result: %+v", result)
	}
	appPath := filepath.Join(m.Cfg.AppsDir, "demo", "app.json")
	raw, err := os.ReadFile(appPath)
	if err != nil {
		t.Fatal(err)
	}
	var appCfg AppConfig
	if err := json.Unmarshal(raw, &appCfg); err != nil {
		t.Fatal(err)
	}
	if appCfg.AppID != "demo" || appCfg.Listen != "127.0.0.1:9300" || appCfg.Key != result.Key {
		t.Fatalf("unexpected app.json: %+v", appCfg)
	}
	rotated, err := m.RotateKey(ctx, "demo", true)
	if err != nil {
		t.Fatal(err)
	}
	if rotated.KeyVersion != 2 || rotated.Key == result.Key {
		t.Fatalf("unexpected rotation: %+v", rotated)
	}
	rotatedRaw, err := os.ReadFile(appPath)
	if err != nil {
		t.Fatal(err)
	}
	var rotatedCfg AppConfig
	if err := json.Unmarshal(rotatedRaw, &rotatedCfg); err != nil {
		t.Fatal(err)
	}
	if rotatedCfg.KeyVersion != 2 || rotatedCfg.Key != rotated.Key {
		t.Fatalf("app.json key not rotated: %+v", rotatedCfg)
	}
	if err := m.Delete(ctx, "demo", false); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(m.Cfg.AppsDir, "demo")); !os.IsNotExist(err) {
		t.Fatalf("app dir should be removed, err=%v", err)
	}
}

func TestCreateRejectsDuplicateAndBadID(t *testing.T) {
	m, ctx := testManager(t)
	if _, err := m.Create(ctx, CreateOptions{ID: "demo"}); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Create(ctx, CreateOptions{ID: "demo"}); err == nil {
		t.Fatal("expected duplicate error")
	}
	if _, err := m.Create(ctx, CreateOptions{ID: "Bad ID"}); err == nil {
		t.Fatal("expected invalid id error")
	}
}
