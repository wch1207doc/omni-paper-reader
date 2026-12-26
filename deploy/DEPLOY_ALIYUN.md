# 阿里云服务器一键部署指南（Alibaba Cloud Linux 4 LTS · 2核 2GiB）

本部署方案专门针对 **2 核 2 GiB 内存 + 10 Mbps 带宽 + 已备案域名** 做了深度内存与并发优化：
- **零内存数据库**：默认启用 SQLite WAL 模式（省下 MySQL 常驻的 ~600 MB 内存），支持多用户高并发读写；
- **防 OOM 保护**：配合 4 GB Swap + 单并发 PDF 翻译排队（`MAX_TRANSLATE_WORKERS=1`），多人同时提交论文自动排队，绝不崩溃；
- **全自动 HTTPS**：Caddy 自动为你的域名申请和续期免费 SSL 证书（满足 iPhone / iPad 原生 App 强制 HTTPS 要求）。

---

## 第一步：阿里云控制台准备（2 分钟）
1. **域名解析**：在阿里云 DNS 控制台，添加一条 `A` 记录（如 `paper.你的域名.com`）指向你的 ECS 公网 IP。
2. **放行端口**：在 ECS 控制台 → 安全组 → 入方向规则，放行 **TCP `80`** 和 **TCP `443`**。

## 第二步：登录服务器初始化环境
SSH 登录到你的阿里云服务器后执行：

```bash
git clone https://github.com/wch1207doc/omni-paper-reader.git
cd omni-paper-reader

# 1. 一键配置 4GB Swap + 安装 Docker
sudo bash deploy/setup-aliyun.sh

# 2. 生成配置文件并填入域名与随机密钥
cp .env.example .env
echo "随机密钥参考：$(openssl rand -base64 36)"
nano .env
```

在 `.env` 中重点修改两行：
```env
APP_DOMAIN=paper.你的域名.com
APP_SECRET_KEY=粘贴上面生成的随机长密钥
```

## 第三步：编译前端静态资源并一键启动
> 如果你在本机 Mac 已执行过 `npm run build`，可直接把 `dist/` 上传到服务器，或在服务器上用临时 Node 容器编译：

```bash
# 使用一次性 Node 容器编译 dist/（不污染宿主机）
docker run --rm -v "$PWD":/app -w /app node:22-alpine sh -c "npm ci && npm run build"

# 构建并后台启动后端 + Caddy 自动 HTTPS
docker compose up -d --build
```

## 第四步：验证上线
1. 查看日志确认 Caddy 证书申请成功、后端健康：
   ```bash
   docker compose logs -f --tail=50
   ```
2. 在浏览器打开 `https://paper.你的域名.com/api/health`，看到 `"status": "ok", "mode": "cloud"` 即部署成功！
3. 打开 Mac / iPhone / vivo Pad 上的「**全能文献阅读工具**」，输入 `https://paper.你的域名.com` 注册登录即可全端实时同步！
