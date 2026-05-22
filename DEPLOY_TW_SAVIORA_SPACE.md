# 在 `tw.saviora.space` + `call.tw.saviora.space` 上部署聊天页、LiveKit、MiroTalk

当前建议结构：

- 站点：`https://tw.saviora.space/chat/`
- E2EE relay：`https://tw.saviora.space/ai/chat-relay/*`
- LiveKit token：`https://tw.saviora.space/ai/livekit/token`
- LiveKit RTC / WS：`wss://tw.saviora.space/livekit`
- MiroTalk join bridge：`https://tw.saviora.space/ai/mirotalk/join`
- MiroTalk P2P：`https://call.tw.saviora.space/`

---

## 目标服务器要开放的端口

- `80/tcp`
- `443/tcp`
- `7881/udp`
- `7882/tcp`
- `3000/tcp` 不需要公网开放，只需本机回环或本机 reverse proxy 能访问

如果是云主机，还要检查安全组。

---

## 直接部署命令

```bash
cd /path/to/e2ee-chat-site
sudo DOMAIN=tw.saviora.space CALL_DOMAIN=call.tw.saviora.space PUBLIC_IP=你的服务器公网IP bash deploy/install.sh
```

---

## 新增的关键路由

- `/ai/chat-relay/*` → `127.0.0.1:8789`
- `/ai/livekit/token` → `127.0.0.1:8790`
- `/ai/mirotalk/join` → `127.0.0.1:8791`
- `/livekit*` → `127.0.0.1:7880`（注意 strip `/livekit` 前缀）
- `call.tw.saviora.space` → `127.0.0.1:3000`

---

## 建议的 Caddy 逻辑

见：

- `Caddyfile.tw-saviora.space`

---

## 更新后需要重启的服务

```bash
sudo systemctl restart e2ee-chat-relay.service
sudo systemctl restart livekit-token.service
sudo systemctl restart mirotalk-join.service
sudo systemctl restart mirotalk-p2p.service
sudo systemctl restart livekit-server.service
sudo systemctl reload caddy
```

---

## 上线后最小检查

```bash
curl http://127.0.0.1:8789/health
curl http://127.0.0.1:8790/health
curl http://127.0.0.1:8791/health
curl http://127.0.0.1:3000/
```

然后浏览器打开：

```text
https://tw.saviora.space/chat/
```

测试：

1. 文本消息是否互通
2. 图片 / 文件是否还能发
3. 两端点击“加入语音”后是否能互听
4. 打开视频会议后 iframe 是否正常显示 MiroTalk
5. 小窗模式是否正常
6. 全屏是否正常
