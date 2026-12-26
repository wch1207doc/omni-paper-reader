#!/usr/bin/env bash
# scripts/publish-release.sh — 一键打包并上传全端安装包到你自己的云服务器高速下载通道
# 用法：bash scripts/publish-release.sh
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
[ -f "$HOME/.omni-paper-deploy.env" ] && source "$HOME/.omni-paper-deploy.env"
SERVER="${OMNI_DEPLOY_SERVER:?请先在 ~/.omni-paper-deploy.env 或环境变量中设置 OMNI_DEPLOY_SERVER=root@你的服务器IP}"
REMOTE_REL="/opt/omni-paper-reader/backend/data/releases"

cd "$ROOT_DIR"
echo "1/4 部署最新云端前后端..."
bash scripts/deploy-aliyun.sh

echo "2/4 编译 Mac / Windows / Android APK 并同步 iOS..."
npm run pack:mac
npm run pack:win
npm run mobile:apk
npx cap sync ios

echo "3/4 压缩 Mac 安装包并上传三端安装包到阿里云 ($REMOTE_REL)..."
mkdir -p release/mac-arm64
MAC_ZIP="release/mac-arm64/全能文献阅读工具-mac-arm64.zip"
rm -f "$MAC_ZIP"
ditto -c -k --sequesterRsrc --keepParent "release/mac-arm64/全能文献阅读工具.app" "$MAC_ZIP"

ssh "$SERVER" "mkdir -p $REMOTE_REL"
scp "release/android/全能文献阅读工具-vivoPad.apk" "$SERVER:$REMOTE_REL/omni-paper-android.apk"
scp "$MAC_ZIP" "$SERVER:$REMOTE_REL/omni-paper-mac-arm64.zip"
scp "release/win-x64/全能文献阅读工具-win-x64.zip" "$SERVER:$REMOTE_REL/omni-paper-win-x64.zip"

echo "4/4 ✅ 全部安装包已托管至 https://aipczzcc.asia/api/app/download/{android|mac|win|auto}"
