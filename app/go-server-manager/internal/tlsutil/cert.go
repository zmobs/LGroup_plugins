// Package tlsutil 负责为管理服务准备 TLS 证书。
package tlsutil

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"fmt"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/dobuilder/go-server-manager/internal/config"
)

// Ensure 返回可用的证书与私钥路径；缺失时按需生成自签名证书。
func Ensure(cfg config.Config) (string, string, error) {
	if cfg.TLS.CertFile != "" && cfg.TLS.KeyFile != "" {
		if fileExists(cfg.TLS.CertFile) && fileExists(cfg.TLS.KeyFile) {
			return cfg.TLS.CertFile, cfg.TLS.KeyFile, nil
		}
	}
	if !cfg.TLS.AutoSelfSigned {
		return "", "", fmt.Errorf("TLS 证书缺失且未开启 tls.autoSelfSigned")
	}
	dir := filepath.Join(cfg.DataDir, "tls")
	certFile := filepath.Join(dir, "cert.pem")
	keyFile := filepath.Join(dir, "key.pem")
	if fileExists(certFile) && fileExists(keyFile) {
		return certFile, keyFile, nil
	}
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return "", "", err
	}
	if err := generateSelfSigned(cfg, certFile, keyFile); err != nil {
		return "", "", err
	}
	return certFile, keyFile, nil
}

func fileExists(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir()
}

func generateSelfSigned(cfg config.Config, certFile, keyFile string) error {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return err
	}
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 128))
	if err != nil {
		return err
	}
	hostname, _ := os.Hostname()
	template := x509.Certificate{
		SerialNumber:          serial,
		Subject:               pkix.Name{CommonName: "go-server-manager", Organization: []string{"DoBuilder"}},
		NotBefore:             time.Now().Add(-time.Hour),
		NotAfter:              time.Now().AddDate(10, 0, 0),
		KeyUsage:              x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment,
		ExtKeyUsage:           []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		BasicConstraintsValid: true,
		DNSNames:              []string{"localhost", "go-server-manager"},
		IPAddresses: []net.IP{
			net.ParseIP("127.0.0.1"),
			net.ParseIP("::1"),
		},
	}
	if hostname != "" {
		template.DNSNames = append(template.DNSNames, hostname)
	}
	if host := listenHost(cfg.Listen); host != "" {
		if ip := net.ParseIP(host); ip != nil {
			template.IPAddresses = append(template.IPAddresses, ip)
		} else {
			template.DNSNames = append(template.DNSNames, host)
		}
	}
	der, err := x509.CreateCertificate(rand.Reader, &template, &template, &key.PublicKey, key)
	if err != nil {
		return err
	}
	certOut, err := os.OpenFile(certFile, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return err
	}
	defer certOut.Close()
	if err := pem.Encode(certOut, &pem.Block{Type: "CERTIFICATE", Bytes: der}); err != nil {
		return err
	}
	keyBytes, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		return err
	}
	keyOut, err := os.OpenFile(keyFile, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	defer keyOut.Close()
	return pem.Encode(keyOut, &pem.Block{Type: "EC PRIVATE KEY", Bytes: keyBytes})
}

func listenHost(listen string) string {
	host := strings.TrimSpace(listen)
	if host == "" {
		return ""
	}
	if strings.HasPrefix(host, ":") {
		return ""
	}
	if idx := strings.LastIndex(host, ":"); idx >= 0 {
		return strings.Trim(host[:idx], "[]")
	}
	return host
}
