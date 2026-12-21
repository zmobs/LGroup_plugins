// Package secure 实现 go-server-manager 的应用层加密协议。
//
// 传输层使用 TLS；载荷在 TLS 之上再做一层 AES-256-GCM 信封加密，保证：
//   - 每个应用持有独立的 appId + 密钥，密钥有版本号；
//   - 请求与响应都带方向绑定的 AAD，无法重放到相反方向；
//   - 时间戳参与 AAD，服务端可拒绝过期请求。
package secure

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"strconv"
	"strings"
)

// KeySize 是 AES-256 密钥长度。
const KeySize = 32

// NonceSize 是 GCM 标准 nonce 长度。
const NonceSize = 12

// ErrDecrypt 表示密文不合法或密钥不匹配。
var ErrDecrypt = errors.New("envelope: 解密失败")

// GenerateKey 生成 32 字节随机密钥。
func GenerateKey() ([]byte, error) {
	key := make([]byte, KeySize)
	if _, err := rand.Read(key); err != nil {
		return nil, err
	}
	return key, nil
}

// EncodeKey 把密钥编码成 base64 文本。
func EncodeKey(key []byte) string {
	return base64.StdEncoding.EncodeToString(key)
}

// DecodeKey 解析 base64 密钥。
func DecodeKey(value string) ([]byte, error) {
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(value))
	if err != nil {
		return nil, fmt.Errorf("密钥不是合法 base64：%w", err)
	}
	if len(raw) != KeySize {
		return nil, fmt.Errorf("密钥必须是 %d 字节，实际 %d", KeySize, len(raw))
	}
	return raw, nil
}

func associated(appID string, version int, timestamp int64, direction string) []byte {
	return []byte(appID + "|" + strconv.Itoa(version) + "|" +
		strconv.FormatInt(timestamp, 10) + "|" + direction)
}

// Seal 加密明文并返回 base64(nonce||ciphertext)。
func Seal(key []byte, appID string, version int, timestamp int64, direction string, plaintext []byte) (string, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	nonce := make([]byte, NonceSize)
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	sealed := gcm.Seal(nonce, nonce, plaintext, associated(appID, version, timestamp, direction))
	return base64.StdEncoding.EncodeToString(sealed), nil
}

// Open 解密 base64(nonce||ciphertext)。
func Open(key []byte, appID string, version int, timestamp int64, direction string, token string) ([]byte, error) {
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(token))
	if err != nil {
		return nil, ErrDecrypt
	}
	if len(raw) < NonceSize+16 {
		return nil, ErrDecrypt
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	nonce := raw[:NonceSize]
	ciphertext := raw[NonceSize:]
	plaintext, err := gcm.Open(nil, nonce, ciphertext, associated(appID, version, timestamp, direction))
	if err != nil {
		return nil, ErrDecrypt
	}
	return plaintext, nil
}
