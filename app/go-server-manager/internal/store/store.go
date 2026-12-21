// Package store 提供基于 SQLite 的持久化层。
package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	_ "modernc.org/sqlite"
)

// ErrNotFound 表示记录不存在。
var ErrNotFound = errors.New("store: 记录不存在")

// App 是一条托管应用记录。
type App struct {
	ID             string `json:"id"`
	Name           string `json:"name"`
	Status         string `json:"status"`
	Port           int    `json:"port"`
	CurrentVersion string `json:"currentVersion"`
	CreatedAt      string `json:"createdAt"`
	UpdatedAt      string `json:"updatedAt"`
}

// AppKey 是一个带版本的密钥记录。
type AppKey struct {
	AppID     string `json:"appId"`
	Version   int    `json:"version"`
	Key       string `json:"key"`
	CreatedAt string `json:"createdAt"`
	RevokedAt string `json:"revokedAt,omitempty"`
}

// Report 是托管应用上报的一次状态。
type Report struct {
	AppID      string `json:"appId"`
	ReportedAt string `json:"reportedAt"`
	Payload    string `json:"payload"`
}

// Store 包装 SQLite 连接。
type Store struct {
	db *sql.DB
}

// Open 打开（或创建）SQLite 数据库并完成建表。
func Open(ctx context.Context, path string) (*Store, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	s := &Store{db: db}
	if err := s.migrate(ctx); err != nil {
		_ = db.Close()
		return nil, err
	}
	return s, nil
}

func (s *Store) migrate(ctx context.Context) error {
	statements := []string{
		`PRAGMA journal_mode=WAL`,
		`PRAGMA foreign_keys=ON`,
		`CREATE TABLE IF NOT EXISTS apps (
			id TEXT PRIMARY KEY,
			name TEXT NOT NULL,
			status TEXT NOT NULL DEFAULT 'stopped',
			port INTEGER NOT NULL,
			current_version TEXT NOT NULL DEFAULT '',
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS app_keys (
			app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
			version INTEGER NOT NULL,
			key TEXT NOT NULL,
			created_at TEXT NOT NULL,
			revoked_at TEXT NOT NULL DEFAULT '',
			PRIMARY KEY (app_id, version)
		)`,
		`CREATE TABLE IF NOT EXISTS app_status (
			app_id TEXT PRIMARY KEY REFERENCES apps(id) ON DELETE CASCADE,
			reported_at TEXT NOT NULL,
			payload TEXT NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS events (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			app_id TEXT NOT NULL DEFAULT '',
			kind TEXT NOT NULL,
			message TEXT NOT NULL,
			created_at TEXT NOT NULL
		)`,
	}
	for _, statement := range statements {
		if _, err := s.db.ExecContext(ctx, statement); err != nil {
			return fmt.Errorf("migrate: %w", err)
		}
	}
	return nil
}

// Close 关闭数据库连接。
func (s *Store) Close() error {
	return s.db.Close()
}

func now() string {
	return time.Now().UTC().Format(time.RFC3339)
}

// CreateApp 写入一条应用记录。
func (s *Store) CreateApp(ctx context.Context, app App) error {
	stamp := now()
	_, err := s.db.ExecContext(ctx,
		`INSERT INTO apps (id, name, status, port, current_version, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?)`,
		app.ID, app.Name, app.Status, app.Port, app.CurrentVersion, stamp, stamp,
	)
	return err
}

// UpdateAppStatus 更新应用状态与当前版本。
func (s *Store) UpdateAppStatus(ctx context.Context, id, status, version string) error {
	result, err := s.db.ExecContext(ctx,
		`UPDATE apps SET status = ?, current_version = COALESCE(NULLIF(?, ''), current_version), updated_at = ? WHERE id = ?`,
		status, version, now(), id,
	)
	if err != nil {
		return err
	}
	affected, _ := result.RowsAffected()
	if affected == 0 {
		return ErrNotFound
	}
	return nil
}

// DeleteApp 删除应用及其密钥、状态。
func (s *Store) DeleteApp(ctx context.Context, id string) error {
	result, err := s.db.ExecContext(ctx, `DELETE FROM apps WHERE id = ?`, id)
	if err != nil {
		return err
	}
	affected, _ := result.RowsAffected()
	if affected == 0 {
		return ErrNotFound
	}
	return nil
}

// GetApp 读取一条应用记录。
func (s *Store) GetApp(ctx context.Context, id string) (App, error) {
	row := s.db.QueryRowContext(ctx,
		`SELECT id, name, status, port, current_version, created_at, updated_at FROM apps WHERE id = ?`, id)
	var app App
	if err := row.Scan(&app.ID, &app.Name, &app.Status, &app.Port, &app.CurrentVersion, &app.CreatedAt, &app.UpdatedAt); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return App{}, ErrNotFound
		}
		return App{}, err
	}
	return app, nil
}

// ListApps 列出全部应用。
func (s *Store) ListApps(ctx context.Context) ([]App, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT id, name, status, port, current_version, created_at, updated_at FROM apps ORDER BY created_at`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var apps []App
	for rows.Next() {
		var app App
		if err := rows.Scan(&app.ID, &app.Name, &app.Status, &app.Port, &app.CurrentVersion, &app.CreatedAt, &app.UpdatedAt); err != nil {
			return nil, err
		}
		apps = append(apps, app)
	}
	return apps, rows.Err()
}

// AddKey 新增一个密钥版本。
func (s *Store) AddKey(ctx context.Context, appID string, version int, key string) error {
	_, err := s.db.ExecContext(ctx,
		`INSERT INTO app_keys (app_id, version, key, created_at) VALUES (?, ?, ?, ?)`,
		appID, version, key, now())
	return err
}

// ActiveKey 读取指定版本密钥；version<=0 时读取最新未吊销版本。
func (s *Store) ActiveKey(ctx context.Context, appID string, version int) (AppKey, error) {
	query := `SELECT app_id, version, key, created_at, revoked_at FROM app_keys
		WHERE app_id = ? AND revoked_at = ''`
	args := []any{appID}
	if version > 0 {
		query += ` AND version = ?`
		args = append(args, version)
	}
	query += ` ORDER BY version DESC LIMIT 1`
	var key AppKey
	err := s.db.QueryRowContext(ctx, query, args...).
		Scan(&key.AppID, &key.Version, &key.Key, &key.CreatedAt, &key.RevokedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return AppKey{}, ErrNotFound
	}
	return key, err
}

// LatestKeyVersion 返回某应用当前最大密钥版本号。
func (s *Store) LatestKeyVersion(ctx context.Context, appID string) (int, error) {
	var version int
	err := s.db.QueryRowContext(ctx,
		`SELECT COALESCE(MAX(version), 0) FROM app_keys WHERE app_id = ?`, appID).Scan(&version)
	return version, err
}

// RevokeKey 吊销某个密钥版本。
func (s *Store) RevokeKey(ctx context.Context, appID string, version int) error {
	_, err := s.db.ExecContext(ctx,
		`UPDATE app_keys SET revoked_at = ? WHERE app_id = ? AND version = ?`, now(), appID, version)
	return err
}

// SaveReport 保存应用上报状态。
func (s *Store) SaveReport(ctx context.Context, appID, payload string) error {
	_, err := s.db.ExecContext(ctx,
		`INSERT INTO app_status (app_id, reported_at, payload) VALUES (?, ?, ?)
		 ON CONFLICT(app_id) DO UPDATE SET reported_at = excluded.reported_at, payload = excluded.payload`,
		appID, now(), payload)
	return err
}

// GetReport 读取应用上报状态。
func (s *Store) GetReport(ctx context.Context, appID string) (Report, error) {
	var report Report
	err := s.db.QueryRowContext(ctx,
		`SELECT app_id, reported_at, payload FROM app_status WHERE app_id = ?`, appID).
		Scan(&report.AppID, &report.ReportedAt, &report.Payload)
	if errors.Is(err, sql.ErrNoRows) {
		return Report{}, ErrNotFound
	}
	return report, err
}

// AddEvent 写入一条事件。
func (s *Store) AddEvent(ctx context.Context, appID, kind, message string) error {
	_, err := s.db.ExecContext(ctx,
		`INSERT INTO events (app_id, kind, message, created_at) VALUES (?, ?, ?, ?)`,
		appID, kind, message, now())
	return err
}
