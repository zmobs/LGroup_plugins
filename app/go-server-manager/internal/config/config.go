package config

import (
	"encoding/json"
	"errors"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"strings"
)

// DefaultPath 是安装脚本写入的系统配置路径。
const DefaultPath = "/etc/go-server-manager/config.json"

// TLS 描述管理服务的证书来源。
type TLS struct {
	CertFile       string `json:"certFile"`
	KeyFile        string `json:"keyFile"`
	AutoSelfSigned bool   `json:"autoSelfSigned"`
}

// Admin 是面板插件使用的管理端身份。
type Admin struct {
	AppID      string `json:"appId"`
	Key        string `json:"key"`
	KeyVersion int    `json:"keyVersion"`
}

// Runtime 描述托管应用的运行方式。
type Runtime struct {
	Mode     string `json:"mode"`
	GoBinary string `json:"goBinary"`
	Build    bool   `json:"build"`
}

// Config 是 go-server-manager 的完整配置。
type Config struct {
	Listen           string  `json:"listen"`
	PublicURL        string  `json:"publicUrl"`
	DataDir          string  `json:"dataDir"`
	AppsDir          string  `json:"appsDir"`
	DBPath           string  `json:"dbPath"`
	TemplateDir      string  `json:"templateDir"`
	RunUser          string  `json:"runUser"`
	BasePort         int     `json:"basePort"`
	ClockSkewSeconds int     `json:"clockSkewSeconds"`
	TLS              TLS     `json:"tls"`
	Admin            Admin   `json:"admin"`
	Runtime          Runtime `json:"runtime"`
}

// Default 返回未提供配置文件时的默认值。
func Default() Config {
	dataDir := "/var/lib/go-server-manager"
	mode := "record"
	if runtime.GOOS == "linux" {
		mode = "systemd"
	}
	return Config{
		Listen:           ":8443",
		PublicURL:        "",
		DataDir:          dataDir,
		AppsDir:          path.Join(dataDir, "apps"),
		DBPath:           path.Join(dataDir, "state.db"),
		TemplateDir:      "/usr/local/share/go-server-manager/template/go-app",
		RunUser:          "serverapp",
		BasePort:         9200,
		ClockSkewSeconds: 300,
		TLS: TLS{
			AutoSelfSigned: true,
		},
		Admin: Admin{
			AppID:      "admin",
			KeyVersion: 1,
		},
		Runtime: Runtime{
			Mode:     mode,
			GoBinary: "go",
			Build:    true,
		},
	}
}

// ResolvePath 决定使用哪个配置文件路径。
// 优先级：显式参数 > GSM_CONFIG 环境变量 > 平台默认路径。
func ResolvePath(explicit string) string {
	if strings.TrimSpace(explicit) != "" {
		return explicit
	}
	if env := strings.TrimSpace(os.Getenv("GSM_CONFIG")); env != "" {
		return env
	}
	if runtime.GOOS == "windows" {
		if _, err := os.Stat(DefaultPath); err != nil {
			return "config.json"
		}
	}
	return DefaultPath
}

// Load 读取配置；文件不存在时返回默认值。
func Load(file string) (Config, error) {
	file = ResolvePath(file)
	raw, err := os.ReadFile(file)
	if errors.Is(err, os.ErrNotExist) {
		cfg := Default()
		cfg.normalize()
		return cfg, cfg.Validate()
	}
	if err != nil {
		return Config{}, err
	}
	cfg := Default()
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return Config{}, err
	}
	cfg.normalize()
	if err := cfg.Validate(); err != nil {
		return Config{}, err
	}
	return cfg, nil
}

// Save 原子写入配置文件。
func Save(file string, cfg Config) error {
	file = ResolvePath(file)
	if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
		return err
	}
	cfg.normalize()
	raw, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	tmp := file + ".tmp"
	if err := os.WriteFile(tmp, append(raw, '\n'), 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, file)
}

func (c *Config) normalize() {
	if strings.TrimSpace(c.Listen) == "" {
		c.Listen = ":8443"
	}
	if strings.TrimSpace(c.DataDir) == "" {
		c.DataDir = Default().DataDir
	}
	if strings.TrimSpace(c.AppsDir) == "" {
		c.AppsDir = path.Join(c.DataDir, "apps")
	}
	if strings.TrimSpace(c.DBPath) == "" {
		c.DBPath = path.Join(c.DataDir, "state.db")
	}
	if strings.TrimSpace(c.TemplateDir) == "" {
		c.TemplateDir = Default().TemplateDir
	}
	if strings.TrimSpace(c.RunUser) == "" {
		c.RunUser = Default().RunUser
	}
	if c.BasePort <= 0 || c.BasePort > 65535 {
		c.BasePort = Default().BasePort
	}
	if c.ClockSkewSeconds <= 0 {
		c.ClockSkewSeconds = Default().ClockSkewSeconds
	}
	if strings.TrimSpace(c.Admin.AppID) == "" {
		c.Admin.AppID = "admin"
	}
	if c.Admin.KeyVersion <= 0 {
		c.Admin.KeyVersion = 1
	}
	if strings.TrimSpace(c.Runtime.Mode) == "" {
		c.Runtime.Mode = Default().Runtime.Mode
	}
	if strings.TrimSpace(c.Runtime.GoBinary) == "" {
		c.Runtime.GoBinary = "go"
	}
	if strings.TrimSpace(c.PublicURL) == "" {
		c.PublicURL = defaultPublicURL(c.Listen)
	}
}

func defaultPublicURL(listen string) string {
	host := listen
	if strings.HasPrefix(host, ":") {
		host = "127.0.0.1" + host
	}
	return "https://" + host
}

// Validate 检查必填项与路径。
func (c Config) Validate() error {
	if !filepath.IsAbs(c.DataDir) && !strings.HasPrefix(c.DataDir, "/") {
		return errors.New("dataDir 必须是绝对路径")
	}
	if !filepath.IsAbs(c.AppsDir) && !strings.HasPrefix(c.AppsDir, "/") {
		return errors.New("appsDir 必须是绝对路径")
	}
	if strings.ContainsAny(c.RunUser, " \t\r\n") {
		return errors.New("runUser 不能包含空白")
	}
	switch c.Runtime.Mode {
	case "systemd", "record":
	default:
		return errors.New("runtime.mode 只能是 systemd 或 record")
	}
	return nil
}

// IsLinuxSystemd 表示是否真的调用 systemctl。
func (c Config) IsLinuxSystemd() bool {
	return c.Runtime.Mode == "systemd" && runtime.GOOS == "linux"
}
