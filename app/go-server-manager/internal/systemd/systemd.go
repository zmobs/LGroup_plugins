// Package systemd 生成并管理托管应用的 systemd 单元。
package systemd

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"strconv"
	"strings"
)

// ErrUnsupported 表示当前平台不执行 systemd。
var ErrUnsupported = errors.New("systemd: 当前平台不使用 systemd")

// Runner 抽象 systemctl / journalctl，便于测试。
type Runner interface {
	Run(name string, args ...string) (string, error)
}

// ExecRunner 调用真实系统命令。
type ExecRunner struct{}

// Run 执行命令并返回合并输出。
func (ExecRunner) Run(name string, args ...string) (string, error) {
	out, err := exec.Command(name, args...).CombinedOutput()
	return string(out), err
}

// Manager 管理 gsm-<id>.service。
type Manager struct {
	Runner  Runner
	UnitDir string
}

func (m Manager) runner() Runner {
	if m.Runner != nil {
		return m.Runner
	}
	return ExecRunner{}
}

func (m Manager) unitDir() string {
	if strings.TrimSpace(m.UnitDir) != "" {
		return m.UnitDir
	}
	return "/etc/systemd/system"
}

// UnitName 返回应用对应的 systemd 单元名。
func UnitName(id string) string {
	return "gsm-" + id + ".service"
}

// UnitPath 返回单元文件路径。
func (m Manager) UnitPath(id string) string {
	return filepath.Join(m.unitDir(), UnitName(id))
}

// RenderUnit 生成托管应用单元。
func RenderUnit(name, id, appsDir, runUser, binary string) string {
	appDir := path.Join(appsDir, id)
	execStart := quoteArg(path.Join(appDir, "bin", binary))
	var b strings.Builder
	b.WriteString("[Unit]\n")
	fmt.Fprintf(&b, "Description=%s (go-server-manager)\n", name)
	b.WriteString("After=network-online.target\n")
	b.WriteString("Wants=network-online.target\n\n")
	b.WriteString("[Service]\n")
	b.WriteString("Type=simple\n")
	fmt.Fprintf(&b, "User=%s\n", runUser)
	fmt.Fprintf(&b, "WorkingDirectory=%s\n", appDir)
	fmt.Fprintf(&b, "EnvironmentFile=-%s\n", path.Join(appDir, "app.env"))
	fmt.Fprintf(&b, "ExecStart=%s -config %s\n", execStart, path.Join(appDir, "app.json"))
	b.WriteString("Restart=on-failure\n")
	b.WriteString("RestartSec=3\n")
	b.WriteString("NoNewPrivileges=true\n")
	b.WriteString("ProtectSystem=strict\n")
	b.WriteString("ProtectHome=true\n")
	b.WriteString("PrivateTmp=true\n")
	fmt.Fprintf(&b, "ReadWritePaths=%s\n\n", appDir)
	b.WriteString("[Install]\n")
	b.WriteString("WantedBy=multi-user.target\n")
	return b.String()
}

// WriteUnit 写入单元文件。
func (m Manager) WriteUnit(name, id, appsDir, runUser, binary string) error {
	if err := os.MkdirAll(m.unitDir(), 0o755); err != nil {
		return err
	}
	target := m.UnitPath(id)
	tmp := target + ".tmp"
	if err := os.WriteFile(tmp, []byte(RenderUnit(name, id, appsDir, runUser, binary)), 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, target)
}

// RemoveUnit 删除单元文件。
func (m Manager) RemoveUnit(id string) error {
	err := os.Remove(m.UnitPath(id))
	if os.IsNotExist(err) {
		return nil
	}
	return err
}

// DaemonReload 重载 systemd。
func (m Manager) DaemonReload() error {
	_, err := m.runner().Run("systemctl", "daemon-reload")
	return err
}

// Start 启动应用。
func (m Manager) Start(id string) error {
	_, err := m.runner().Run("systemctl", "start", UnitName(id))
	return err
}

// Stop 停止应用。
func (m Manager) Stop(id string) error {
	_, err := m.runner().Run("systemctl", "stop", UnitName(id))
	return err
}

// Restart 重启应用。
func (m Manager) Restart(id string) error {
	_, err := m.runner().Run("systemctl", "restart", UnitName(id))
	return err
}

// IsActive 返回 is-active 输出。
func (m Manager) IsActive(id string) (string, error) {
	return m.runner().Run("systemctl", "is-active", UnitName(id))
}

// Logs 读取 journal。
func (m Manager) Logs(id string, lines int) (string, error) {
	if lines <= 0 {
		lines = 200
	}
	if lines > 2000 {
		lines = 2000
	}
	return m.runner().Run("journalctl", "-u", UnitName(id), "-n", strconv.Itoa(lines), "--no-pager", "-o", "cat")
}

func quoteArg(value string) string {
	if value == "" {
		return `""`
	}
	if !strings.ContainsAny(value, " \t\r\n\"'\\") {
		return value
	}
	replacer := strings.NewReplacer(`\`, `\\`, `"`, `\"`)
	return `"` + replacer.Replace(value) + `"`
}
