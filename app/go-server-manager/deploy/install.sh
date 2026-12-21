#!/usr/bin/env bash
# go-server-manager 安装脚本（Debian / Ubuntu）。
# 用法：
#   sudo bash deploy/install.sh ./bin/go-server-manager-linux-amd64
set -euo pipefail

if [[ "${EUID}" -ne 0 ]]; then
  echo "请用 root 执行：sudo bash deploy/install.sh <binary>" >&2
  exit 1
fi

BINARY="${1:-}"
if [[ -z "${BINARY}" || ! -f "${BINARY}" ]]; then
  echo "用法：sudo bash deploy/install.sh <go-server-manager-linux-amd64>" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TEMPLATE_SRC="${SCRIPT_DIR}/../template/go-app"
CONFIG_DIR="/etc/go-server-manager"
CONFIG_FILE="${CONFIG_DIR}/config.json"
DATA_DIR="/var/lib/go-server-manager"
SHARE_DIR="/usr/local/share/go-server-manager"

echo "==> 创建系统用户"
id -u serverapp >/dev/null 2>&1 || useradd --system --create-home --shell /usr/sbin/nologin serverapp
id -u go-server-manager >/dev/null 2>&1 || useradd --system --shell /usr/sbin/nologin go-server-manager

echo "==> 安装二进制"
install -m 0755 "${BINARY}" /usr/local/bin/go-server-manager

echo "==> 安装模板"
mkdir -p "${SHARE_DIR}/template"
rm -rf "${SHARE_DIR}/template/go-app"
cp -R "${TEMPLATE_SRC}" "${SHARE_DIR}/template/go-app"
chown -R root:root "${SHARE_DIR}"

echo "==> 准备目录"
mkdir -p "${CONFIG_DIR}" "${DATA_DIR}/apps"
chmod 0750 "${CONFIG_DIR}" "${DATA_DIR}"
chmod 0755 "${DATA_DIR}/apps"

echo "==> 初始化配置"
if [[ -f "${CONFIG_FILE}" ]] && grep -q '"key"[[:space:]]*:[[:space:]]*"[^"]' "${CONFIG_FILE}"; then
  echo "配置已存在，跳过 init：${CONFIG_FILE}"
else
  /usr/local/bin/go-server-manager init --config "${CONFIG_FILE}"
fi

echo "==> 安装 systemd 服务"
install -m 0644 "${SCRIPT_DIR}/go-server-manager.service" /etc/systemd/system/go-server-manager.service
systemctl daemon-reload
systemctl enable --now go-server-manager.service

echo
echo "==> 完成"
systemctl --no-pager --full status go-server-manager.service || true
echo
echo "如果上面没有显示管理密钥，请重新执行："
echo "  sudo /usr/local/bin/go-server-manager init --config ${CONFIG_FILE} --force"
