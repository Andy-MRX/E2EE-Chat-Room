# 一键部署说明（E2EE 文本聊天 + LiveKit 语音）

这份说明对应当前项目的真实结构：

- **E2EE 文本 / 图片 / 文件**：继续走 `relay-server.js`
- **语音**：改为 LiveKit
- **token 签发**：`livekit-token-server.js`
- **静态站点**：挂在 `/chat`

---

## 部署目标

部署完成后你会得到：

- `https://your-domain.com/chat/` → 聊天前端
- `https://your-domain.com/ai/chat-relay/*` → 密文 relay
- `https://your-domain.com/ai/livekit/token` → LiveKit token 接口
- `wss://your-domain.com/livekit` → LiveKit RTC / WS 入口

---

## 支持环境

- Ubuntu / Debian
- root / sudo
- 域名已解析到当前服务器
- 服务器防火墙允许：
  - `80/tcp`
  - `443/tcp`
  - `7881/udp`（默认 LiveKit RTC UDP）
  - `7882/tcp`（默认 LiveKit RTC TCP fallback）

> 如果云厂商还有安全组，别忘记也要放行 7881/udp 和 7882/tcp。

---

## 一键安装

在项目目录运行：

```bash
cd E2EE-Chat-Room
sudo DOMAIN=your-domain.com PUBLIC_IP=YOUR_SERVER_PUBLIC_IP bash deploy/install.sh
```

例如：

```bash
sudo DOMAIN=tw.saviora.space PUBLIC_IP=104.199.242.73 bash deploy/install.sh
```

---

## 可选环境变量

```bash
SITE_ROOT=/var/www/E2EE-Chat-Room
CHAT_PATH=/chat
RELAY_PORT=8789
TOKEN_PORT=8790
LIVEKIT_HTTP_PORT=7880
LIVEKIT_RTC_UDP_PORT=7881
LIVEKIT_RTC_TCP_PORT=7882
LIVEKIT_API_KEY=lkdevkey
LIVEKIT_API_SECRET=<at-least-32-chars>
LIVEKIT_WS_PATH=/livekit
LIVEKIT_TOKEN_PATH=/livekit/token
HTTP_ONLY=false
ALLOW_HTTP_WITHOUT_REDIRECT=true
```

---

## 脚本会做什么

### 1. 部署静态前端

复制到：

```text
<SITE_ROOT>/chat/
```

包含：

- `index.html`
- `styles.css`
- `app.js`
- `vendor/livekit-client.umd.js`
- `README.md`
- `relay-spec.md`

### 2. 启动 E2EE relay

systemd：

```bash
e2ee-chat-relay.service
```

### 3. 启动 LiveKit token server

systemd：

```bash
livekit-token.service
```

### 4. 启动 LiveKit server

通过 Docker 启动：

```bash
livekit-server.service
```

容器名：

```bash
livekit-server
```

### 5. 写入 Caddy 路由

会自动配置：

- `/chat/*` 静态文件
- `/ai/chat-relay/*` → relay
- `/ai/livekit/token` → token server
- `/livekit*` → LiveKit server（通过 `handle_path` 去掉 `/livekit` 前缀后再转发）

---

## 部署后检查

### relay

```bash
curl http://127.0.0.1:8789/health
```

### token server

```bash
curl http://127.0.0.1:8790/health
```

### LiveKit

```bash
curl http://127.0.0.1:7880/
```

### systemd

```bash
systemctl status e2ee-chat-relay.service
systemctl status livekit-token.service
systemctl status livekit-server.service
```

### docker

```bash
docker ps | grep livekit-server
```

---

## 更新代码后如何同步

如果只是在服务器上更新这几个文件：

- `index.html`
- `styles.css`
- `app.js`
- `vendor/livekit-client.umd.js`
- `relay-server.js`
- `livekit-token-server.js`

最直接做法：

```bash
sudo rsync -av --delete ./ /opt/e2ee-chat/
sudo cp index.html /var/www/e2ee-chat-site/chat/index.html
sudo cp styles.css /var/www/e2ee-chat-site/chat/styles.css
sudo cp app.js /var/www/e2ee-chat-site/chat/app.js
sudo mkdir -p /var/www/e2ee-chat-site/chat/vendor
sudo cp vendor/livekit-client.umd.js /var/www/e2ee-chat-site/chat/vendor/livekit-client.umd.js
sudo systemctl restart e2ee-chat-relay.service
sudo systemctl restart livekit-token.service
sudo systemctl restart livekit-server.service
sudo systemctl reload caddy
```

如果懒得手动同步，直接再跑一次：

```bash
sudo DOMAIN=your-domain.com PUBLIC_IP=YOUR_SERVER_PUBLIC_IP bash deploy/install.sh
```

---

## 手动 smoke test

### 1. 打开页面

```text
https://your-domain.com/chat/
```

### 2. 两个浏览器 / 两台设备

- 同一个房间名
- 同一个共享口令
- 不同昵称

### 3. 验证文本

- 发文字
- 发图片
- 发文件
- 导出 / 导入 encrypted transcript

### 4. 验证语音

- 双方点击“加入语音”
- 检查参与者状态 pills
- 测试静音 / 取消静音
- 检查是否能互相听到声音

---

## 现在和旧版有什么不同

### 保留

- E2EE 文本 / 图片 / 文件聊天
- relay-server.js
- `/ai/chat-relay/*`

### 移除 / 废弃

- 旧 SimplePeer 前端语音逻辑
- 旧 relay-based voice signaling 前端调用
- 旧 TURN-only 自写协商方案

---

## 仍需注意

1. 文本聊天是端到端加密；**语音不是这个自研 E2EE 模型的一部分**，而是交给 LiveKit。
2. LiveKit 的公网连通高度依赖防火墙 / 安全组放行 `7881/udp`。
3. 如果 `wss://domain/livekit` 路由正常但仍没声音，优先检查：
   - 7881/udp 是否放行
   - 浏览器麦克风权限
   - 服务器公网 IP 是否正确
4. 当前部署脚本会把 LiveKit 绑定在本机 `127.0.0.1:7880`，外部通过 Caddy 走 `/livekit` 反代。
