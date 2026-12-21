package store

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
)

func newTestStore(t *testing.T) (*Store, context.Context) {
	t.Helper()
	ctx := context.Background()
	st, err := Open(ctx, filepath.Join(t.TempDir(), "state.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st, ctx
}

func TestAppLifecycle(t *testing.T) {
	st, ctx := newTestStore(t)
	app := App{ID: "billing", Name: "Billing", Status: "created", Port: 9201}
	if err := st.CreateApp(ctx, app); err != nil {
		t.Fatal(err)
	}
	got, err := st.GetApp(ctx, "billing")
	if err != nil {
		t.Fatal(err)
	}
	if got.Name != "Billing" || got.Port != 9201 {
		t.Fatalf("unexpected app: %+v", got)
	}
	if err := st.UpdateAppStatus(ctx, "billing", "running", "2"); err != nil {
		t.Fatal(err)
	}
	got, _ = st.GetApp(ctx, "billing")
	if got.Status != "running" || got.CurrentVersion != "2" {
		t.Fatalf("status not updated: %+v", got)
	}
	apps, err := st.ListApps(ctx)
	if err != nil || len(apps) != 1 {
		t.Fatalf("list = %v, %v", apps, err)
	}
	if err := st.DeleteApp(ctx, "billing"); err != nil {
		t.Fatal(err)
	}
	if _, err := st.GetApp(ctx, "billing"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("want ErrNotFound, got %v", err)
	}
}

func TestKeys(t *testing.T) {
	st, ctx := newTestStore(t)
	if err := st.CreateApp(ctx, App{ID: "api", Port: 9202}); err != nil {
		t.Fatal(err)
	}
	if err := st.AddKey(ctx, "api", 1, "one"); err != nil {
		t.Fatal(err)
	}
	if err := st.AddKey(ctx, "api", 2, "two"); err != nil {
		t.Fatal(err)
	}
	latest, err := st.ActiveKey(ctx, "api", 0)
	if err != nil {
		t.Fatal(err)
	}
	if latest.Version != 2 || latest.Key != "two" {
		t.Fatalf("latest = %+v", latest)
	}
	if err := st.RevokeKey(ctx, "api", 2); err != nil {
		t.Fatal(err)
	}
	latest, err = st.ActiveKey(ctx, "api", 0)
	if err != nil {
		t.Fatal(err)
	}
	if latest.Version != 1 {
		t.Fatalf("after revoke latest = %+v", latest)
	}
	version, err := st.LatestKeyVersion(ctx, "api")
	if err != nil || version != 2 {
		t.Fatalf("latest version = %d, %v", version, err)
	}
}

func TestReports(t *testing.T) {
	st, ctx := newTestStore(t)
	_ = st.CreateApp(ctx, App{ID: "api", Port: 9202})
	if err := st.SaveReport(ctx, "api", `{"ok":true}`); err != nil {
		t.Fatal(err)
	}
	report, err := st.GetReport(ctx, "api")
	if err != nil || report.Payload != `{"ok":true}` {
		t.Fatalf("report = %+v, %v", report, err)
	}
}
