#!/usr/bin/env bash
# scripts/deploy-aliyun.sh — 一键把本地最新代码同步并热更新到自建云服务器
#
# 使用方式：
#   1. 在本机 ~/.omni-paper-deploy.env 中配置 OMNI_DEPLOY_SERVER=root@你的服务器IP（仅存本机，绝不上传 GitHub）
#   2. 在项目根目录运行：bash scripts/deploy-aliyun.sh
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
[ -f "$HOME/.omni-paper-deploy.env" ] && source "$HOME/.omni-paper-deploy.env"
SERVER="${OMNI_DEPLOY_SERVER:?请先在 ~/.omni-paper-deploy.env 或环境变量中设置 OMNI_DEPLOY_SERVER=root@你的服务器IP}"
REMOTE_DIR="${OMNI_DEPLOY_DIR:-/opt/omni-paper-reader}"

echo "1/4 构建最新前端生产包 (dist/)..."
cd "$ROOT_DIR"
npm run build

echo "2/4 同步后端代码、公共词库与前端静态资源到阿里云（自动跳过本地隐私数据）..."
ssh "$SERVER" "mkdir -p $REMOTE_DIR/backend/data $REMOTE_DIR/dist $REMOTE_DIR/glossaries"

rsync -avz --delete \
  --exclude '.venv/' \
  --exclude '__pycache__/' \
  --exclude '*.pyc' \
  --exclude 'data/*.db' \
  --exclude 'data/*.db-*' \
  --exclude 'data/.secret_key' \
  --exclude 'data/server_config.json' \
  --exclude 'data/releases/' \
  --exclude 'data/outputs/' \
  --exclude 'data/uploads/' \
  "$ROOT_DIR/backend/" "$SERVER:$REMOTE_DIR/backend/"

rsync -avz --delete "$ROOT_DIR/dist/" "$SERVER:$REMOTE_DIR/dist/"
rsync -avz "$ROOT_DIR/glossaries/" "$SERVER:$REMOTE_DIR/glossaries/" 2>/dev/null || true

echo "3/4 检查依赖并平滑重启云端服务..."
ssh "$SERVER" "
set -e
chmod a+x $REMOTE_DIR && chmod -R a+rX $REMOTE_DIR/dist
if [ -d $REMOTE_DIR/backend/.venv ]; then
  $REMOTE_DIR/backend/.venv/bin/pip install -q -i https://mirrors.aliyun.com/pypi/simple/ -r $REMOTE_DIR/backend/requirements.txt
fi
systemctl restart omni-paper-backend
for i in 1 2 3 4 5 6 7 8 9 10; do
  if curl -sf http://127.0.0.1:8765/api/system/info; then
    echo ''
    break
  fi
  sleep 1
done
"

echo "4/4 ✅ 阿里云端更新完成！"
