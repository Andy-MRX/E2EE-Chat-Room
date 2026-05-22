# 静态端到端加密聊天 + LiveKit 音视频

这是一个 **可独立部署** 的浏览器聊天室项目，主打两件事：

1. **E2EE 文本 / 图片 / 文件聊天**
   - 消息与附件在浏览器本地完成 AES-GCM 加密
   - 服务端只转发密文 envelope，不保存明文内容
2. **LiveKit 音视频**
   - 音频、摄像头视频统一走 LiveKit
   - 不再混用第二套视频系统
   - 前端直接在聊天页里显示音视频状态与视频画面

> 简单说：这是一个“加密聊天 + LiveKit 音视频”的一体化网页项目，可以部署到一台全新的服务器上，并通过一条安装命令完成环境搭建与上线。

---

## 适合谁用

如果你想要：

- 一个可自己部署的私密聊天室
- 文本聊天本地加密
- 自己掌控服务端
- 自己掌控音视频服务
- 不依赖现成 SaaS 聊天平台

那这个项目就是给这种场景准备的。

---

## 项目结构概览

### 文本 / 图片 / 文件聊天

- 前端：`index.html` + `app.js` + `styles.css`
- 密文 relay：`relay-server.js`
- 路由：`/ai/chat-relay/*`

Relay 只会看到：
- roomId
- envelope id
- senderId
- sentAt
- iv
- ciphertext

不会看到聊天明文内容。

### 音视频

- 前端 SDK：`vendor/livekit-client.umd.js`
- Token server：`livekit-token-server.js`
- LiveKit server：自托管 `livekit/livekit-server`
- 路由：
  - `https://your-domain.com/ai/livekit/token`
  - `wss://your-domain.com/livekit`

---

## 全新机器从零部署（中文版）

如果你拿到的是一台 **全新的 Ubuntu / Debian 服务器**，什么都没装、没有 Node、没有 Docker、没有 Caddy、没有网页环境，也可以直接部署。

### 0. 前置条件

你需要准备：

1. 一台 Linux 服务器（Ubuntu / Debian 推荐）
2. 一个已经解析到这台机器公网 IP 的域名
3. 一个可用的 sudo 账号

例如你的域名可以是：

- `chat.example.com`
- `secure.example.com`
- `room.your-domain.com`

不一定非要用 `tw.saviora.space`。

---

### 1. 把项目代码放到服务器上

如果仓库已经在 GitHub：

```bash
git clone <你的仓库地址>
cd e2ee-livekit-chat-release
```

如果还没放 GitHub，也可以先本地打包再上传。

本地打包：

```bash
tar -czf e2ee-livekit-chat-release.tar.gz e2ee-livekit-chat-release
```

服务器解压：

```bash
tar -xzf e2ee-livekit-chat-release.tar.gz
cd e2ee-livekit-chat-release
```

---

### 2. 查看服务器公网 IP

在服务器上运行：

```bash
curl -4 ifconfig.me
```

假设返回：

```text
104.199.242.73
```

---

### 3. 一键部署

直接运行：

```bash
sudo DOMAIN=chat.example.com PUBLIC_IP=104.199.242.73 bash deploy/install.sh
```

把上面的：
- `chat.example.com`
- `104.199.242.73`

换成你自己的域名和公网 IP。

如果你懒得手填公网 IP，也可以直接这样：

```bash
sudo DOMAIN=chat.example.com PUBLIC_IP=$(curl -4 -fsS ifconfig.me) bash deploy/install.sh
```

---

## 这条安装命令会自动做什么

部署脚本会自动完成：

### 安装基础依赖
- Docker
- Caddy
- Node.js

### 部署站点文件
把聊天前端复制到网站目录

### 启动后端服务
- `e2ee-chat-relay.service`
- `livekit-token.service`
- `livekit-server.service`

### 配置反向代理
自动接通：

- `https://your-domain.com/chat/`
- `https://your-domain.com/ai/chat-relay/*`
- `https://your-domain.com/ai/livekit/token`
- `wss://your-domain.com/livekit`

---

## 部署完成后的访问地址

默认情况下，聊天网页地址是：

```text
https://your-domain.com/chat/
```

如果你部署命令没改 `CHAT_PATH`，就是 `/chat/`。

---

## 服务器需要开放的端口

至少开放：

- `80/tcp`
- `443/tcp`
- `7881/udp`
- `7882/tcp`

如果是云服务器，还要同步检查云平台安全组。

---

## 部署完成后怎么检查

### 检查 relay

```bash
curl http://127.0.0.1:8789/health
```

### 检查 token server

```bash
curl http://127.0.0.1:8790/health
```

### 检查 LiveKit

```bash
curl http://127.0.0.1:7880/
```

### 检查 systemd 状态

```bash
systemctl status e2ee-chat-relay.service
systemctl status livekit-token.service
systemctl status livekit-server.service
```

---

## 常见问题

### 1. 域名解析不生效
检查：

```bash
dig +short your-domain.com
```

返回的应该是服务器公网 IP。

### 2. HTTPS 证书申请失败
通常是：
- 域名解析未生效
- 80 / 443 端口没通
- 安全组未放行

### 3. 音视频连不上
优先检查：
- `7881/udp`
- `7882/tcp`
- 云安全组
- 本机防火墙

---

## 最短部署命令（可直接复制）

```bash
git clone <repo>
cd e2ee-livekit-chat-release
sudo DOMAIN=your-domain.com PUBLIC_IP=$(curl -4 -fsS ifconfig.me) bash deploy/install.sh
```

---

## 可以改域名吗？

可以，完全可以。

### 你可以改：
- 主域名
- 子域名
- 路径前缀

例如：

```bash
sudo DOMAIN=secure.example.com PUBLIC_IP=$(curl -4 -fsS ifconfig.me) bash deploy/install.sh
```

如果你还想改聊天路径，例如从 `/chat` 改成 `/secure`：

```bash
sudo DOMAIN=secure.example.com CHAT_PATH=/secure PUBLIC_IP=$(curl -4 -fsS ifconfig.me) bash deploy/install.sh
```

最终访问地址就会变成：

```text
https://secure.example.com/secure/
```

---

## 本地开发

### 安装依赖

```bash
npm install
```

### 跑 relay

```bash
node relay-server.js
```

默认监听：

```text
http://127.0.0.1:8789
```

### 跑 token server

```bash
LIVEKIT_API_KEY=*** \
LIVEKIT_API_SECRET=*** \
LIVEKIT_WS_URL=ws://127.0.0.1:7880 \
PORT=8790 \
node livekit-token-server.js
```

### 静态托管前端

只要保证：

- `/chat/` 能访问 `index.html`
- `/chat/app.js` 能访问
- `/chat/vendor/livekit-client.umd.js` 能访问
- `/ai/chat-relay/*` 反代到 relay
- `/ai/livekit/token` 反代到 token server
- `/livekit` 反代到 LiveKit server

---

## 生产部署相关文件

- `DEPLOY.md`
- `DEPLOY_TW_SAVIORA_SPACE.md`
- `deploy/install.sh`

---

## 当前已实现能力

- 加密文本聊天
- 加密图片 / 文件发送
- LiveKit 音频加入
- 静音 / 取消静音
- 开启 / 关闭摄像头
- 聊天页内显示视频画面
- 成员在线状态显示

---

## 当前已移除的旧方案

以下逻辑不再是当前推荐方案的一部分：

- MiroTalk 前端视频入口
- `SimplePeer`
- relay websocket 上的 `voice-presence`
- relay websocket 上的 `voice-signal`
- TURN 固定账号 `chatturn/chatturnpass`
- 自写 voice SDP / ICE 协商逻辑

如果目录里还有一些旧文件，那只是历史过渡残留，不属于现在推荐部署的主线。

---

## 当前验证状态

### 已验证
- `app.js` 语法通过
- `livekit-token-server.js` 语法通过
- `relay-server.js` 语法通过
- `deploy/install.sh` shell 语法通过
- 文本/附件 E2EE 主路径保留
- Token server 可返回 LiveKit token

### 尚未 100% 实机验证
- 真正的浏览器到浏览器麦克风互通
- 真正的浏览器到浏览器摄像头视频互通
- 生产域名上的 LiveKit RTC 实流连通
- NAT / firewall 条件下的公网 UDP RTC 连通性

这些需要在真实部署后，用两台浏览器 / 两台设备进同房间做最终测试。
