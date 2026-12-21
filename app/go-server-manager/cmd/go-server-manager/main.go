package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"strings"
	"syscall"

	"github.com/dobuilder/go-server-manager/internal/config"
	"github.com/dobuilder/go-server-manager/internal/httpapi"
	"github.com/dobuilder/go-server-manager/internal/manage"
	"github.com/dobuilder/go-server-manager/internal/secure"
	"github.com/dobuilder/go-server-manager/internal/store"
	"github.com/dobuilder/go-server-manager/internal/system"
	"github.com/dobuilder/go-server-manager/internal/tlsutil"
)

// Version 由构建脚本通过 -ldflags 注入。
var Version = "0.1.0-dev"

func main() {
	httpapi.Version = Version
	logger := slog.New(slog.NewJSONHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelInfo}))
	slog.SetDefault(logger)

	if len(os.Args) < 2 {
		os.Exit(runServe(logger, os.Args[1:]))
	}
	switch os.Args[1] {
	case "serve", "run":
		os.Exit(runServe(logger, os.Args[2:]))
	case "init":
		os.Exit(runInit(logger, os.Args[2:]))
	case "env":
		os.Exit(runEnv(os.Args[2:]))
	case "version", "-v", "--version":
		fmt.Println(Version)
		os.Exit(0)
	case "help", "-h", "--help":
		usage()
		os.Exit(0)
	default:
		// 兼容 `go-server-manager --config x` 直接启动。
		os.Exit(runServe(logger, os.Args[1:]))
	}
}

func usage() {
	fmt.Fprintln(os.Stderr, `go-server-manager - 加密 HTTP 的 Go + SQLite 应用管理器

用法:
  go-server-manager init   [--config FILE] [--force]
  go-server-manager serve  [--config FILE]
  go-server-manager env    [--config FILE]
  go-server-manager version

环境变量:
  GSM_CONFIG   配置文件路径（默认 /etc/go-server-manager/config.json）`)
}

func runServe(logger *slog.Logger, args []string) int {
	fs := flag.NewFlagSet("serve", flag.ContinueOnError)
	cfgPath := fs.String("config", "", "配置文件路径")
	fs.SetOutput(os.Stderr)
	if err := fs.Parse(args); err != nil {
		return 2
	}
	cfg, err := config.Load(*cfgPath)
	if err != nil {
		logger.Error("读取配置失败", "error", err)
		return 1
	}
	if err := manage.EnsureDirs(cfg); err != nil {
		logger.Error("创建目录失败", "error", err)
		return 1
	}
	st, err := store.Open(context.Background(), cfg.DBPath)
	if err != nil {
		logger.Error("打开 SQLite 失败", "error", err)
		return 1
	}
	defer st.Close()
	srv, err := httpapi.New(cfg, st, manage.New(cfg, st), logger)
	if err != nil {
		logger.Error("初始化服务失败", "error", err)
		return 1
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	if err := srv.Serve(ctx); err != nil && !errors.Is(err, context.Canceled) {
		logger.Error("服务退出", "error", err)
		return 1
	}
	logger.Info("服务已停止")
	return 0
}

func runInit(logger *slog.Logger, args []string) int {
	fs := flag.NewFlagSet("init", flag.ContinueOnError)
	cfgPath := fs.String("config", "", "配置文件路径")
	force := fs.Bool("force", false, "覆盖已有配置")
	listen := fs.String("listen", "", "覆盖监听地址")
	dataDir := fs.String("data-dir", "", "覆盖数据目录")
	publicURL := fs.String("public-url", "", "覆盖对外访问地址")
	fs.SetOutput(os.Stderr)
	if err := fs.Parse(args); err != nil {
		return 2
	}
	path := config.ResolvePath(*cfgPath)
	cfg, err := config.Load(path)
	if err != nil {
		logger.Error("读取配置失败", "error", err)
		return 1
	}
	if !*force {
		if _, statErr := os.Stat(path); statErr == nil && cfg.Admin.Key != "" {
			fmt.Fprintf(os.Stderr, "配置已存在且包含管理密钥：%s（使用 --force 重新生成）\n", path)
			return 1
		}
	}
	if strings.TrimSpace(*listen) != "" {
		cfg.Listen = *listen
	}
	if strings.TrimSpace(*dataDir) != "" {
		cfg.DataDir = *dataDir
		cfg.AppsDir = cfg.DataDir + "/apps"
		cfg.DBPath = cfg.DataDir + "/state.db"
	}
	if strings.TrimSpace(*publicURL) != "" {
		cfg.PublicURL = *publicURL
	}
	if cfg.Admin.Key == "" {
		key, err := secure.GenerateKey()
		if err != nil {
			logger.Error("生成管理密钥失败", "error", err)
			return 1
		}
		cfg.Admin.Key = secure.EncodeKey(key)
	}
	if cfg.Admin.KeyVersion <= 0 {
		cfg.Admin.KeyVersion = 1
	}
	if cfg.PublicURL == "" {
		cfg.PublicURL = "https://127.0.0.1:8443"
	}
	if err := manage.EnsureDirs(cfg); err != nil {
		logger.Error("创建目录失败", "error", err)
		return 1
	}
	certFile, keyFile, err := tlsutil.Ensure(cfg)
	if err != nil {
		logger.Error("准备 TLS 证书失败", "error", err)
		return 1
	}
	cfg.TLS.CertFile = certFile
	cfg.TLS.KeyFile = keyFile
	if err := config.Save(path, cfg); err != nil {
		logger.Error("写入配置失败", "error", err)
		return 1
	}
	fmt.Print(bootstrapText(path, cfg))
	return 0
}

func bootstrapText(path string, cfg config.Config) string {
	var b strings.Builder
	b.WriteString("go-server-manager 已初始化\n\n")
	fmt.Fprintf(&b, "配置文件: %s\n", path)
	fmt.Fprintf(&b, "数据目录: %s\n", cfg.DataDir)
	fmt.Fprintf(&b, "监听地址: %s\n", cfg.Listen)
	fmt.Fprintf(&b, "对外地址: %s\n", cfg.PublicURL)
	fmt.Fprintf(&b, "TLS 证书: %s\n\n", cfg.TLS.CertFile)
	b.WriteString("把以下信息填入 go-server-manager 面板插件：\n")
	fmt.Fprintf(&b, "  服务器 URL: %s\n", cfg.PublicURL)
	fmt.Fprintf(&b, "  App ID:     %s\n", cfg.Admin.AppID)
	fmt.Fprintf(&b, "  密钥版本:   %d\n", cfg.Admin.KeyVersion)
	fmt.Fprintf(&b, "  密钥:       %s\n\n", cfg.Admin.Key)
	b.WriteString("注意：管理密钥只显示这一次，请妥善保存。\n")
	return b.String()
}

func runEnv(args []string) int {
	fs := flag.NewFlagSet("env", flag.ContinueOnError)
	cfgPath := fs.String("config", "", "配置文件路径")
	fs.SetOutput(os.Stderr)
	if err := fs.Parse(args); err != nil {
		return 2
	}
	cfg, err := config.Load(*cfgPath)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	info := system.Collect()
	encoder := json.NewEncoder(os.Stdout)
	encoder.SetEscapeHTML(false)
	encoder.SetIndent("", "  ")
	_ = encoder.Encode(map[string]any{
		"ok":      true,
		"listen":  cfg.Listen,
		"dataDir": cfg.DataDir,
		"machine": info,
	})
	return 0
}
