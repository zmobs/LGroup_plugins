// Package manage 负责托管应用的创建、删除与生命周期。
package manage

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"

	"github.com/dobuilder/go-server-manager/internal/config"
	"github.com/dobuilder/go-server-manager/internal/secure"
	"github.com/dobuilder/go-server-manager/internal/store"
	"github.com/dobuilder/go-server-manager/internal/system"
	"github.com/dobuilder/go-server-manager/internal/systemd"
)

// ManagedBinary 是模板编译产物的文件名。
const ManagedBinary = "managed-app"

var idPattern = regexp.MustCompile(`^[a-z][a-z0-9_-]{1,40}$`)

// AppConfig 是写入托管应用目录的 app.json。
type AppConfig struct {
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

// CreateResult 返回新建应用信息；Key 只在创建时返回一次。
type CreateResult struct {
	App        store.App `json:"app"`
	KeyVersion int       `json:"keyVersion"`
	Key        string    `json:"key"`
}

// RotateResult 返回轮换后的新密钥。
type RotateResult struct {
	AppID      string `json:"appId"`
	KeyVersion int    `json:"keyVersion"`
	Key        string `json:"key"`
}

// Manager 组合配置、存储与 systemd。
type Manager struct {
	Cfg   config.Config
	Store *store.Store
	Units systemd.Manager
}

// New 构造管理器。
func New(cfg config.Config, st *store.Store) *Manager {
	return &Manager{Cfg: cfg, Store: st}
}

// Env 返回机器状态。
func (m *Manager) Env() system.Info {
	return system.Collect()
}

// List 列出全部托管应用。
func (m *Manager) List(ctx context.Context) ([]store.App, error) {
	return m.Store.ListApps(ctx)
}

// Get 读取单个应用。
func (m *Manager) Get(ctx context.Context, id string) (store.App, error) {
	return m.Store.GetApp(ctx, id)
}

// CreateOptions 是创建应用的参数。
type CreateOptions struct {
	ID   string
	Name string
	Port int
}

// Create 复制模板、写入密钥、编译并启动一个新应用。
func (m *Manager) Create(ctx context.Context, opts CreateOptions) (CreateResult, error) {
	id := strings.TrimSpace(opts.ID)
	if !idPattern.MatchString(id) {
		return CreateResult{}, errors.New("应用 id 必须匹配 ^[a-z][a-z0-9_-]{1,40}$")
	}
	if _, err := m.Store.GetApp(ctx, id); err == nil {
		return CreateResult{}, fmt.Errorf("应用 %s 已存在", id)
	}
	name := strings.TrimSpace(opts.Name)
	if name == "" {
		name = id
	}
	port, err := m.pickPort(ctx, opts.Port)
	if err != nil {
		return CreateResult{}, err
	}
	key, err := secure.GenerateKey()
	if err != nil {
		return CreateResult{}, err
	}
	appDir := filepath.Join(m.Cfg.AppsDir, id)
	if err := copyTree(m.Cfg.TemplateDir, appDir); err != nil {
		return CreateResult{}, fmt.Errorf("复制应用模板失败：%w", err)
	}
	appCfg := AppConfig{
		AppID:                     id,
		Name:                      name,
		Listen:                    fmt.Sprintf("127.0.0.1:%d", port),
		DBPath:                    filepath.Join(appDir, "app.db"),
		KeyVersion:                1,
		Key:                       secure.EncodeKey(key),
		ManagerURL:                strings.TrimRight(m.Cfg.PublicURL, "/"),
		ReportInterval:            30,
		ManagerInsecureSkipVerify: true,
	}
	if err := writeJSON(filepath.Join(appDir, "app.json"), appCfg, 0o600); err != nil {
		_ = os.RemoveAll(appDir)
		return CreateResult{}, err
	}
	app := store.App{
		ID:     id,
		Name:   name,
		Status: "created",
		Port:   port,
	}
	if err := m.Store.CreateApp(ctx, app); err != nil {
		_ = os.RemoveAll(appDir)
		return CreateResult{}, err
	}
	if err := m.Store.AddKey(ctx, id, 1, appCfg.Key); err != nil {
		_ = m.Store.DeleteApp(ctx, id)
		_ = os.RemoveAll(appDir)
		return CreateResult{}, err
	}
	if m.Cfg.Runtime.Build {
		if err := m.build(appDir); err != nil {
			_ = m.Store.DeleteApp(ctx, id)
			_ = os.RemoveAll(appDir)
			return CreateResult{}, fmt.Errorf("编译应用失败：%w", err)
		}
	}
	m.chown(appDir)
	if m.Cfg.IsLinuxSystemd() {
		if err := m.Units.WriteUnit(name, id, m.Cfg.AppsDir, m.Cfg.RunUser, ManagedBinary); err != nil {
			return CreateResult{}, err
		}
		if err := m.Units.DaemonReload(); err != nil {
			return CreateResult{}, err
		}
		if err := m.Units.Start(id); err != nil {
			_ = m.Store.UpdateAppStatus(ctx, id, "error", "")
			return CreateResult{}, err
		}
	}
	_ = m.Store.UpdateAppStatus(ctx, id, "running", "1")
	_ = m.Store.AddEvent(ctx, id, "create", "应用已创建")
	app, _ = m.Store.GetApp(ctx, id)
	return CreateResult{App: app, KeyVersion: 1, Key: appCfg.Key}, nil
}

// Delete 停止、移除单元并删除应用目录。
func (m *Manager) Delete(ctx context.Context, id string, keepData bool) error {
	if _, err := m.Store.GetApp(ctx, id); err != nil {
		return err
	}
	if m.Cfg.IsLinuxSystemd() {
		_ = m.Units.Stop(id)
		_ = m.Units.RemoveUnit(id)
		_ = m.Units.DaemonReload()
	}
	if !keepData {
		_ = os.RemoveAll(filepath.Join(m.Cfg.AppsDir, id))
	}
	if err := m.Store.DeleteApp(ctx, id); err != nil {
		return err
	}
	_ = m.Store.AddEvent(ctx, id, "delete", "应用已删除")
	return nil
}

// Start 启动应用。
func (m *Manager) Start(ctx context.Context, id string) error {
	if err := m.requireApp(ctx, id); err != nil {
		return err
	}
	if m.Cfg.IsLinuxSystemd() {
		if err := m.Units.Start(id); err != nil {
			return err
		}
	}
	_ = m.Store.UpdateAppStatus(ctx, id, "running", "")
	_ = m.Store.AddEvent(ctx, id, "start", "应用已启动")
	return nil
}

// Stop 停止应用。
func (m *Manager) Stop(ctx context.Context, id string) error {
	if err := m.requireApp(ctx, id); err != nil {
		return err
	}
	if m.Cfg.IsLinuxSystemd() {
		if err := m.Units.Stop(id); err != nil {
			return err
		}
	}
	_ = m.Store.UpdateAppStatus(ctx, id, "stopped", "")
	_ = m.Store.AddEvent(ctx, id, "stop", "应用已停止")
	return nil
}

// Restart 重启应用。
func (m *Manager) Restart(ctx context.Context, id string) error {
	if err := m.requireApp(ctx, id); err != nil {
		return err
	}
	if m.Cfg.IsLinuxSystemd() {
		if err := m.Units.Restart(id); err != nil {
			return err
		}
	}
	_ = m.Store.UpdateAppStatus(ctx, id, "running", "")
	_ = m.Store.AddEvent(ctx, id, "restart", "应用已重启")
	return nil
}

// RotateKey 生成下一个版本的密钥；旧版本默认保留可用。
func (m *Manager) RotateKey(ctx context.Context, id string, revokePrevious bool) (RotateResult, error) {
	if err := m.requireApp(ctx, id); err != nil {
		return RotateResult{}, err
	}
	latest, err := m.Store.LatestKeyVersion(ctx, id)
	if err != nil {
		return RotateResult{}, err
	}
	next := latest + 1
	key, err := secure.GenerateKey()
	if err != nil {
		return RotateResult{}, err
	}
	encoded := secure.EncodeKey(key)
	if err := m.Store.AddKey(ctx, id, next, encoded); err != nil {
		return RotateResult{}, err
	}
	if revokePrevious && latest > 0 {
		_ = m.Store.RevokeKey(ctx, id, latest)
	}
	if err := m.updateAppKey(id, next, encoded); err != nil {
		return RotateResult{}, err
	}
	if m.Cfg.IsLinuxSystemd() {
		_ = m.Units.Restart(id)
	}
	_ = m.Store.AddEvent(ctx, id, "rotate", fmt.Sprintf("密钥轮换到 v%d", next))
	return RotateResult{AppID: id, KeyVersion: next, Key: encoded}, nil
}

// Report 保存托管应用上报的状态。
func (m *Manager) Report(ctx context.Context, id, payload string) error {
	if err := m.requireApp(ctx, id); err != nil {
		return err
	}
	if err := m.Store.SaveReport(ctx, id, payload); err != nil {
		return err
	}
	_ = m.Store.UpdateAppStatus(ctx, id, "running", "")
	return nil
}

// Logs 读取应用日志。
func (m *Manager) Logs(ctx context.Context, id string, lines int) (string, error) {
	if err := m.requireApp(ctx, id); err != nil {
		return "", err
	}
	if m.Cfg.IsLinuxSystemd() {
		return m.Units.Logs(id, lines)
	}
	return "", nil
}

func (m *Manager) requireApp(ctx context.Context, id string) error {
	if !idPattern.MatchString(id) {
		return errors.New("应用 id 非法")
	}
	_, err := m.Store.GetApp(ctx, id)
	return err
}

// updateAppKey 把新密钥写回托管应用的 app.json，保证加密通道立即生效。
func (m *Manager) updateAppKey(id string, version int, encoded string) error {
	path := filepath.Join(m.Cfg.AppsDir, id, "app.json")
	raw, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	var appCfg AppConfig
	if err := json.Unmarshal(raw, &appCfg); err != nil {
		return err
	}
	appCfg.KeyVersion = version
	appCfg.Key = encoded
	return writeJSON(path, appCfg, 0o600)
}

func (m *Manager) pickPort(ctx context.Context, requested int) (int, error) {
	if requested != 0 {
		if requested < 1 || requested > 65535 {
			return 0, errors.New("端口必须在 1-65535 之间")
		}
		return requested, nil
	}
	apps, err := m.Store.ListApps(ctx)
	if err != nil {
		return 0, err
	}
	used := map[int]bool{}
	for _, app := range apps {
		used[app.Port] = true
	}
	for port := m.Cfg.BasePort; port < 65535; port++ {
		if !used[port] {
			return port, nil
		}
	}
	return 0, errors.New("没有可用端口")
}

func (m *Manager) build(appDir string) error {
	binDir := filepath.Join(appDir, "bin")
	if err := os.MkdirAll(binDir, 0o755); err != nil {
		return err
	}
	target := filepath.Join(binDir, ManagedBinary)
	cmd := exec.Command(m.Cfg.Runtime.GoBinary, "build", "-trimpath", "-o", target, ".")
	cmd.Dir = appDir
	cmd.Env = append(os.Environ(), "CGO_ENABLED=0")
	output, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("%v: %s", err, strings.TrimSpace(string(output)))
	}
	return nil
}

func (m *Manager) chown(root string) {
	account, err := user.Lookup(m.Cfg.RunUser)
	if err != nil {
		return
	}
	uid, err := strconv.Atoi(account.Uid)
	if err != nil {
		return
	}
	gid, err := strconv.Atoi(account.Gid)
	if err != nil {
		return
	}
	_ = filepath.Walk(root, func(path string, info os.FileInfo, err error) error {
		if err == nil {
			_ = os.Chown(path, uid, gid)
		}
		return nil
	})
}

func writeJSON(path string, value any, mode os.FileMode) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, append(raw, '\n'), mode); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func copyTree(src, dst string) error {
	info, err := os.Stat(src)
	if err != nil {
		return fmt.Errorf("模板目录不可用：%w", err)
	}
	if !info.IsDir() {
		return fmt.Errorf("模板目录不是目录：%s", src)
	}
	return filepath.Walk(src, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		target := filepath.Join(dst, rel)
		if info.IsDir() {
			return os.MkdirAll(target, 0o755)
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return err
		}
		source, err := os.Open(path)
		if err != nil {
			return err
		}
		defer source.Close()
		out, err := os.OpenFile(target, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, info.Mode().Perm())
		if err != nil {
			return err
		}
		defer out.Close()
		_, err = io.Copy(out, source)
		return err
	})
}

// EnsureDirs 创建运行所需目录。
func EnsureDirs(cfg config.Config) error {
	if err := os.MkdirAll(cfg.DataDir, 0o750); err != nil {
		return err
	}
	if err := os.MkdirAll(cfg.AppsDir, 0o755); err != nil {
		return err
	}
	return os.MkdirAll(filepath.Dir(cfg.DBPath), 0o750)
}

// RetentionHint 返回建议的日志保留说明（占位，便于后续扩展）。
func RetentionHint() string {
	return "日志由 systemd journal 管理；应用数据默认保留到显式删除"
}
