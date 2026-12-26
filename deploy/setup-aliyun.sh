#!/usr/bin/env bash
# deploy/setup-aliyun.sh — 阿里云 Alibaba Cloud Linux 4 LTS (2核2G) 环境一键初始化脚本
# 功能：
#   1. 创建 4GB Swap 虚拟内存（保护 2GiB 服务器运行 PDFMathTranslate 绝不 OOM 崩溃）
#   2. 安装 Docker Engine 与 Docker Compose 插件（使用阿里云官方软件源）
#   3. 提示放行安全组 80 / 443 端口

set -euo pipefail

echo "=== 1/3 检查并配置 4GB Swap 虚拟内存 ==="
if ! swapon --show | grep -q "/swapfile"; then
  if [ ! -f /swapfile ]; then
    fallocate -l 4G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=4096 status=progress
    chmod 600 /swapfile
    mkswap /swapfile
  fi
  swapon /swapfile
  if ! grep -q "^/swapfile " /etc/fstab; then
    echo "/swapfile none swap sw 0 0" >> /etc/fstab
  fi
  sysctl -w vm.swappiness=20 >/dev/null
  echo "✅ 4GB Swap 已启用"
else
  echo "✅ Swap 已存在，跳过"
fi

echo "=== 2/3 安装 Docker 与 Docker Compose ==="
if ! command -v docker >/dev/null 2>&1; then
  dnf install -y dnf-utils device-mapper-persistent-data lvm2
  dnf config-manager --add-repo https://mirrors.aliyun.com/docker-ce/linux/centos/docker-ce.repo || true
  dnf install -y docker-ce docker-ce-cli containerd.io docker-compose-plugin || dnf install -y docker docker-compose-plugin
  systemctl enable --now docker
  echo "✅ Docker 已安装并启动"
else
  systemctl enable --now docker
  echo "✅ Docker 已安装"
fi

echo "=== 3/3 初始化完成 ==="
free -h
docker --version
docker compose version
echo ""
echo "接下来请确认："
echo "  1. 阿里云 ECS 控制台 -> 安全组已放行 TCP 80 和 443 端口"
echo "  2. 你的域名 A 记录已解析到本服务器公网 IP"
echo "  3. 在项目根目录复制 .env.example 为 .env 并填入 APP_DOMAIN 与 APP_SECRET_KEY"
echo "  4. 执行：docker compose up -d --build"
