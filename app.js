(() => {
  "use strict";

  const APP_VERSION = 1;
  const KDF_ITERATIONS = 310000;
  const KDF_HASH = "SHA-256";
  const RELAY_HTTP_PREFIX = "/ai/chat-relay/rooms";
  const RELAY_WS_PATH = "/ai/chat-relay/ws";
  const SESSION_KEY = "e2ee-chat:v1:session";
  const LOCAL_ENVELOPE_PREFIX = "e2ee-chat:v1:envelopes:";
  const TEXT_ENCODER = new TextEncoder();
  const TEXT_DECODER = new TextDecoder();

  const state = {
    roomName: "",
    roomId: "",
    nickname: "",
    clientId: loadOrCreateClientId(),
    key: null,
    transport: null,
    seen: new Set(),
    rendered: new Set(),
    messages: [],
    pendingAttachment: null,
    objectUrls: new Set(),
    voice: {
      enabled: false,
      muted: false,
      cameraEnabled: false,
      room: null,
      joining: false,
      participantAudioEls: new Map(),
      participantVideoEls: new Map(),
      participants: new Map(),
      localIdentity: "",
      localName: ""
    },
  };

  const elements = {
    joinPanel: document.querySelector("#joinPanel"),
    chatPanel: document.querySelector("#chatPanel"),
    joinForm: document.querySelector("#joinForm"),
    roomInput: document.querySelector("#roomInput"),
    passphraseInput: document.querySelector("#passphraseInput"),
    nicknameInput: document.querySelector("#nicknameInput"),
    roomTitle: document.querySelector("#roomTitle"),
    roomMeta: document.querySelector("#roomMeta"),
    voiceStatus: document.querySelector("#voiceStatus"),
    statusBar: document.querySelector("#statusBar"),
    messageList: document.querySelector("#messageList"),
    messageTemplate: document.querySelector("#messageTemplate"),
    messageForm: document.querySelector("#messageForm"),
    messageInput: document.querySelector("#messageInput"),
    attachmentInput: document.querySelector("#attachmentInput"),
    attachmentMeta: document.querySelector("#attachmentMeta"),
    copyLinkButton: document.querySelector("#copyLinkButton"),
    exportButton: document.querySelector("#exportButton"),
    importInput: document.querySelector("#importInput"),
    voiceJoinButton: document.querySelector("#voiceJoinButton"),
    voiceMuteButton: document.querySelector("#voiceMuteButton"),
    cameraToggleButton: document.querySelector("#cameraToggleButton"),
    voiceParticipantList: document.querySelector("#voiceParticipantList"),
    mediaStage: document.querySelector("#mediaStage"),
    mediaVideoGrid: document.querySelector("#mediaVideoGrid"),
    leaveButton: document.querySelector("#leaveButton")
  };

  class RelayTransport {
    constructor(roomId, onEnvelope, onConnectionChange) {
      this.roomId = roomId;
      this.onEnvelope = onEnvelope;
      this.onConnectionChange = onConnectionChange;
      this.ws = null;
      this.connected = false;
      this.reconnectTimer = null;
      this.manuallyClosed = false;
    }

    async connect() {
      await this.openSocket();
    }

    async openSocket() {
      return new Promise((resolve, reject) => {
        const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
        const wsUrl = `${protocol}//${window.location.host}${RELAY_WS_PATH}`;
        const ws = new WebSocket(wsUrl);
        this.ws = ws;

        const timeout = setTimeout(() => {
          try { ws.close(); } catch {}
          reject(new Error("连接已断开：加密中继连接超时。"));
        }, 6000);

        ws.addEventListener("open", () => {
          clearTimeout(timeout);
          this.connected = true;
          this.onConnectionChange(true);
          ws.send(JSON.stringify({ type: "subscribe", roomId: this.roomId, clientId: state.clientId }));
          resolve();
        }, { once: true });

        ws.addEventListener("message", (event) => {
          try {
            const payload = JSON.parse(event.data);
            if (payload.type === "snapshot" && Array.isArray(payload.envelopes)) {
              for (const envelope of payload.envelopes) this.onEnvelope(envelope);
            } else if (payload.type === "envelope" && payload.envelope) {
              this.onEnvelope(payload.envelope);
            }
          } catch {}
        });

        ws.addEventListener("error", () => {
          clearTimeout(timeout);
          if (!this.connected) {
            reject(new Error("连接已断开：无法连接加密中继。"));
          }
        }, { once: true });

        ws.addEventListener("close", () => {
          clearTimeout(timeout);
          const wasConnected = this.connected;
          this.connected = false;
          this.onConnectionChange(false);
          if (!this.manuallyClosed && wasConnected) {
            this.scheduleReconnect();
          }
        });
      });
    }

    scheduleReconnect() {
      if (this.reconnectTimer || this.manuallyClosed) return;
      this.reconnectTimer = setTimeout(async () => {
        this.reconnectTimer = null;
        try {
          await this.openSocket();
          setStatus("已重新连接到远程加密中继。 ");
        } catch {
          setStatus("连接已断开", true);
          this.scheduleReconnect();
        }
      }, 2000);
    }

    async load() {
      const res = await fetch(`${RELAY_HTTP_PREFIX}/${encodeURIComponent(this.roomId)}/messages`, {
        method: "GET"
      });
      if (!res.ok) throw new Error("无法读取中继消息记录。 ");
      const data = await res.json();
      return Array.isArray(data.envelopes) ? data.envelopes.filter(isEnvelope) : [];
    }

    async publish(envelope) {
      const res = await fetch(`${RELAY_HTTP_PREFIX}/${encodeURIComponent(this.roomId)}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ envelope })
      });
      if (!res.ok) throw new Error("无法发送到加密中继。 ");
      this.onEnvelope(envelope);
    }

    async import(envelopes) {
      for (const envelope of envelopes) {
        if (isEnvelope(envelope) && envelope.roomId === this.roomId) {
          await this.publish(envelope);
        }
      }
    }

    async export() {
      return this.load();
    }

    close() {
      this.manuallyClosed = true;
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      try { this.ws?.close(); } catch {}
    }
  }

  initialize();

  function initialize() {
    const params = new URLSearchParams(window.location.search);
    const room = params.get("room");
    const lastNick = localStorage.getItem("e2ee-chat:v1:nickname");
    const savedSession = loadSavedSession();

    if (room) elements.roomInput.value = room;
    if (lastNick) elements.nicknameInput.value = lastNick;
    if (savedSession?.roomName) elements.roomInput.value = savedSession.roomName;
    if (savedSession?.nickname) elements.nicknameInput.value = savedSession.nickname;
    if (savedSession?.passphrase) elements.passphraseInput.value = savedSession.passphrase;

    elements.joinForm.addEventListener("submit", handleJoin);
    elements.messageForm.addEventListener("submit", handleSend);
    elements.messageForm.addEventListener("dragover", handleComposerDragOver);
    elements.messageForm.addEventListener("dragleave", handleComposerDragLeave);
    elements.messageForm.addEventListener("drop", handleComposerDrop);
    elements.messageInput.addEventListener("input", resizeComposer);
    elements.messageInput.addEventListener("keydown", handleComposerKeydown);
    elements.messageInput.addEventListener("paste", handleComposerPaste);
    elements.attachmentInput.addEventListener("change", handleAttachmentChange);
    elements.copyLinkButton.addEventListener("click", copyRoomLink);
    elements.exportButton.addEventListener("click", exportTranscript);
    elements.importInput.addEventListener("change", importTranscript);
    elements.voiceJoinButton.addEventListener("click", joinVoice);
    elements.voiceMuteButton.addEventListener("click", toggleMute);
    elements.cameraToggleButton.addEventListener("click", toggleCamera);
    elements.leaveButton.addEventListener("click", leaveRoom);

    if (savedSession?.roomName && savedSession?.nickname && savedSession?.passphrase) {
      handleJoin();
    }
  }

  async function handleJoin(event) {
    if (event) event.preventDefault();
    setStatus("正在派生加密密钥……");

    const roomName = elements.roomInput.value.trim();
    const passphrase = elements.passphraseInput.value;
    const nickname = elements.nicknameInput.value.trim();

    if (!roomName || !passphrase || !nickname) return;

    try {
      const roomId = await roomIdentifier(roomName);
      const key = await deriveRoomKey(passphrase, roomName);

      state.roomName = roomName;
      state.roomId = roomId;
      state.nickname = nickname;
      state.key = key;
      state.seen.clear();
      state.rendered.clear();
      state.messages = [];
      localStorage.setItem("e2ee-chat:v1:nickname", nickname);
      saveSession({ roomName, passphrase, nickname });

      state.transport?.close();
      cleanupVoice();
      const relayTransport = new RelayTransport(roomId, receiveEnvelope, handleConnectionChange);
      await relayTransport.connect();
      state.transport = relayTransport;

      elements.roomTitle.textContent = roomName;
      elements.roomMeta.textContent = `昵称：${nickname} · 房间 ID：${roomId.slice(0, 14)}... · 传输：远程密文中继`;
      elements.messageList.textContent = "";
      elements.joinPanel.classList.add("hidden");
      elements.chatPanel.classList.remove("hidden");
      elements.messageInput.focus();

      addSystemNotice("已加入房间，正在载入已有的加密消息。 ");
      for (const envelope of loadLocalEnvelopes(state.roomId)) receiveEnvelope(envelope);
      for (const envelope of await state.transport.load()) receiveEnvelope(envelope);
      setStatus("已连接远程加密中继。 ");
      updateUrlRoom(roomName);
    } catch (error) {
      setStatus(error.message || "连接已断开", true);
    }
  }

  async function handleSend(event) {
    event.preventDefault();
    const body = elements.messageInput.value.trim();
    const attachment = state.pendingAttachment;
    if ((!body && !attachment) || !state.key || !state.transport) return;

    elements.messageInput.value = "";
    resizeComposer();

    try {
      const envelope = await encryptMessage(body, attachment);
      await state.transport.publish(envelope);
      clearPendingAttachment();
      setStatus("已发送加密消息信封。 ");
    } catch (error) {
      setStatus(error.message || "无法加密并发送消息。", true);
    }
  }

  async function encryptMessage(body, attachment) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const payload = {
      body,
      nickname: state.nickname,
      clientTs: Date.now(),
      attachment: attachment ? {
        name: attachment.name,
        mimeType: attachment.mimeType,
        size: attachment.size,
        data: attachment.data
      } : null
    };
    const aad = TEXT_ENCODER.encode(`${APP_VERSION}.${state.roomId}`);
    const ciphertext = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: aad },
      state.key,
      TEXT_ENCODER.encode(JSON.stringify(payload))
    );

    return {
      v: APP_VERSION,
      id: crypto.randomUUID(),
      roomId: state.roomId,
      senderId: state.clientId,
      sentAt: payload.clientTs,
      alg: "AES-GCM",
      kdf: {
        name: "PBKDF2",
        hash: KDF_HASH,
        iterations: KDF_ITERATIONS,
        salt: "sha256(e2ee-chat:v1:room-salt:<normalized-room-name>)"
      },
      iv: bytesToBase64(iv),
      ciphertext: bytesToBase64(new Uint8Array(ciphertext))
    };
  }

  async function handleAttachmentChange(event) {
    const file = event.target.files?.[0];
    if (!file) {
      clearPendingAttachment();
      return;
    }

    try {
      await setPendingAttachmentFromFile(file, "附件已加入待发送队列。 ");
    } catch (error) {
      clearPendingAttachment();
      setStatus(error.message || "无法读取附件。", true);
    }
  }

  async function setPendingAttachmentFromFile(file, statusText) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    state.pendingAttachment = {
      name: file.name,
      mimeType: file.type || "application/octet-stream",
      size: file.size,
      data: bytesToBase64(bytes)
    };
    elements.attachmentMeta.textContent = `已选择附件：${file.name}（${formatBytes(file.size)}）`;
    elements.attachmentMeta.classList.remove("hidden");
    setStatus(statusText);
  }

  function clearPendingAttachment() {
    state.pendingAttachment = null;
    elements.attachmentInput.value = "";
    elements.attachmentMeta.textContent = "";
    elements.attachmentMeta.classList.add("hidden");
  }

  function handleComposerDragOver(event) {
    if (!event.dataTransfer?.files?.length) return;
    event.preventDefault();
    elements.messageForm.classList.add("dragover");
  }

  function handleComposerDragLeave(event) {
    if (!elements.messageForm.contains(event.relatedTarget)) {
      elements.messageForm.classList.remove("dragover");
    }
  }

  async function handleComposerDrop(event) {
    const file = event.dataTransfer?.files?.[0];
    elements.messageForm.classList.remove("dragover");
    if (!file) return;
    event.preventDefault();

    try {
      await setPendingAttachmentFromFile(file, "已通过拖拽加入附件。 ");
    } catch (error) {
      clearPendingAttachment();
      setStatus(error.message || "无法读取拖拽附件。", true);
    }
  }

  async function handleComposerPaste(event) {
    const items = Array.from(event.clipboardData?.items || []);
    const imageItem = items.find((item) => item.type && item.type.startsWith("image/"));
    if (!imageItem) return;

    const file = imageItem.getAsFile();
    if (!file) return;

    event.preventDefault();
    const extension = mimeToExtension(file.type);
    const stampedName = `pasted-image-${Date.now()}${extension}`;
    const normalizedFile = new File([file], stampedName, { type: file.type || "image/png" });

    try {
      await setPendingAttachmentFromFile(normalizedFile, "已从剪贴板加入图片附件。 ");
    } catch (error) {
      clearPendingAttachment();
      setStatus(error.message || "无法读取剪贴板图片。", true);
    }
  }

  async function receiveEnvelope(envelope) {
    if (!isEnvelope(envelope) || envelope.roomId !== state.roomId || state.seen.has(envelope.id)) return;
    saveLocalEnvelope(envelope);
    state.seen.add(envelope.id);

    try {
      const aad = TEXT_ENCODER.encode(`${APP_VERSION}.${state.roomId}`);
      const plaintext = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: base64ToBytes(envelope.iv), additionalData: aad },
        state.key,
        base64ToBytes(envelope.ciphertext)
      );
      const payload = JSON.parse(TEXT_DECODER.decode(plaintext));
      const messageNickname = String(payload.nickname || "未知");
      renderMessage({
        id: envelope.id,
        own: isOwnNickname(messageNickname),
        system: false,
        nickname: messageNickname,
        body: String(payload.body || ""),
        attachment: payload.attachment || null,
        sentAt: Number(payload.clientTs || envelope.sentAt)
      });
    } catch {
      renderMessage({
        id: envelope.id,
        own: false,
        system: true,
        nickname: "系统",
        body: "有一条加密信封无法解密，房间名或共享口令可能不一致。",
        sentAt: Number(envelope.sentAt || Date.now())
      });
      setStatus("有一条消息无法解密。", true);
    }
  }

  function renderMessage(message) {
    if (state.rendered.has(message.id)) return;
    state.rendered.add(message.id);
    state.messages.push(message);
    state.messages.sort((a, b) => a.sentAt - b.sentAt);

    elements.messageList.textContent = "";
    for (const item of state.messages) {
      const node = elements.messageTemplate.content.firstElementChild.cloneNode(true);
      node.classList.toggle("own", item.own);
      node.classList.toggle("system", item.system);
      node.querySelector(".message-name").textContent = item.nickname;
      node.querySelector(".message-text").textContent = item.body || "";

      const attachmentWrap = node.querySelector(".message-attachment");
      const attachmentImage = node.querySelector(".attachment-image");
      const attachmentDownload = node.querySelector(".attachment-download");
      if (item.attachment && item.attachment.data) {
        attachmentWrap.classList.remove("hidden");
        const blob = base64ToBlob(item.attachment.data, item.attachment.mimeType || "application/octet-stream");
        const objectUrl = URL.createObjectURL(blob);
        state.objectUrls.add(objectUrl);
        const isImage = String(item.attachment.mimeType || "").startsWith("image/");
        if (isImage) {
          attachmentImage.src = objectUrl;
          attachmentImage.alt = item.attachment.name || "图片";
          attachmentImage.classList.remove("hidden");
        }
        attachmentDownload.href = objectUrl;
        attachmentDownload.download = item.attachment.name || "attachment";
        attachmentDownload.textContent = isImage
          ? `下载原图：${item.attachment.name || "图片"}`
          : `下载附件：${item.attachment.name || "文件"}`;
        attachmentDownload.classList.remove("hidden");
      }

      const time = node.querySelector(".message-time");
      time.textContent = formatTime(item.sentAt);
      time.dateTime = new Date(item.sentAt).toISOString();
      elements.messageList.append(node);
    }
    elements.messageList.scrollTop = elements.messageList.scrollHeight;
  }

  function addSystemNotice(body) {
    renderMessage({
      id: `system:${crypto.randomUUID()}`,
      own: false,
      system: true,
      nickname: "系统",
      body,
      sentAt: Date.now()
    });
  }

  async function joinVoice() {
    if (!state.roomName || !state.nickname) {
      setStatus("请先进入房间后再加入音视频。", true);
      return;
    }
    if (state.voice.enabled) {
      cleanupVoice();
      setStatus("已离开 LiveKit 音视频房间。");
      return;
    }
    if (state.voice.joining) return;
    if (!window.isSecureContext) {
      setStatus("音视频通话需要在 HTTPS 或 localhost 环境下使用。", true);
      return;
    }
    if (!window.LivekitClient) {
      setStatus("LiveKit 客户端未加载，无法加入音视频。", true);
      return;
    }

    const { Room, RoomEvent, Track, ConnectionState } = window.LivekitClient;

    state.voice.joining = true;
    elements.voiceJoinButton.disabled = true;
    elements.voiceJoinButton.textContent = "连接中…";
    elements.voiceStatus.textContent = "正在申请 LiveKit 音视频接入…";
    renderVoiceParticipants();

    try {
      const tokenResponse = await fetchLiveKitToken(state.roomName, state.nickname);
      const room = new Room({
        adaptiveStream: true,
        dynacast: true,
        stopLocalTrackOnUnpublish: true,
      });

      bindLiveKitRoom(room, { RoomEvent, Track, ConnectionState });
      await room.prepareConnection?.(tokenResponse.wsUrl, tokenResponse.token);
      await room.connect(tokenResponse.wsUrl, tokenResponse.token, {
        autoSubscribe: true,
      });
      await room.startAudio();
      await room.localParticipant.setMicrophoneEnabled(true);
      await room.localParticipant.setCameraEnabled(false);

      state.voice.room = room;
      state.voice.enabled = true;
      state.voice.muted = false;
      state.voice.cameraEnabled = false;
      state.voice.localIdentity = room.localParticipant?.identity || "";
      state.voice.localName = room.localParticipant?.name || state.nickname;
      upsertVoiceParticipant({
        identity: state.voice.localIdentity || `local:${state.nickname}`,
        name: state.voice.localName,
        isLocal: true,
        joined: true,
        audioSubscribed: true,
        videoSubscribed: false,
        cameraEnabled: false,
        muted: false,
        speaking: false,
      });
      syncLiveKitParticipants(room);

      elements.voiceJoinButton.disabled = false;
      elements.voiceJoinButton.textContent = "离开音视频";
      elements.voiceMuteButton.classList.remove("hidden");
      elements.voiceMuteButton.textContent = "静音";
      elements.cameraToggleButton.classList.remove("hidden");
      elements.cameraToggleButton.textContent = "开启摄像头";
      elements.voiceStatus.textContent = describeVoiceStatus(ConnectionState.Connected);
      renderVoiceParticipants();
      renderVideoGrid();
      setStatus("已接入 LiveKit 音视频房间。 ");
    } catch (error) {
      cleanupVoice();
      const message = liveKitErrorMessage(error);
      setStatus(message, true);
      elements.voiceStatus.textContent = message;
    } finally {
      state.voice.joining = false;
      if (!state.voice.enabled) {
        elements.voiceJoinButton.disabled = false;
        elements.voiceJoinButton.textContent = "加入音视频";
        renderVoiceParticipants();
      }
    }
  }

  async function toggleMute() {
    const room = state.voice.room;
    if (!room?.localParticipant) return;

    try {
      const nextMuted = !state.voice.muted;
      await room.localParticipant.setMicrophoneEnabled(!nextMuted);
      state.voice.muted = nextMuted;
      elements.voiceMuteButton.textContent = nextMuted ? "取消静音" : "静音";
      const localIdentity = state.voice.localIdentity || room.localParticipant.identity || `local:${state.nickname}`;
      const existing = state.voice.participants.get(localIdentity) || {};
      upsertVoiceParticipant({
        ...existing,
        identity: localIdentity,
        name: state.voice.localName || room.localParticipant.name || state.nickname,
        isLocal: true,
        joined: true,
        audioSubscribed: true,
        muted: nextMuted,
      });
      elements.voiceStatus.textContent = nextMuted ? "语音已静音（LiveKit）" : describeVoiceStatus(room.state);
      setStatus(nextMuted ? "已静音麦克风。" : "已恢复麦克风。");
    } catch (error) {
      setStatus(liveKitErrorMessage(error), true);
    }
  }

  async function toggleCamera() {
    const room = state.voice.room;
    if (!room?.localParticipant) return;

    try {
      const nextEnabled = !state.voice.cameraEnabled;
      await room.localParticipant.setCameraEnabled(nextEnabled);
      state.voice.cameraEnabled = nextEnabled;
      elements.cameraToggleButton.textContent = nextEnabled ? "关闭摄像头" : "开启摄像头";
      const localIdentity = state.voice.localIdentity || room.localParticipant.identity || `local:${state.nickname}`;
      const existing = state.voice.participants.get(localIdentity) || {};
      upsertVoiceParticipant({
        ...existing,
        identity: localIdentity,
        name: state.voice.localName || room.localParticipant.name || state.nickname,
        isLocal: true,
        joined: true,
        videoSubscribed: nextEnabled,
        cameraEnabled: nextEnabled,
      });
      syncParticipantVideo(room.localParticipant);
      renderVoiceParticipants();
      renderVideoGrid();
      setStatus(nextEnabled ? "已开启摄像头。" : "已关闭摄像头。");
    } catch (error) {
      setStatus(liveKitErrorMessage(error), true);
    }
  }

  async function fetchLiveKitToken(roomName, nickname) {
    const response = await fetch("/ai/livekit/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ roomName, nickname })
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(payload.error || payload.message || "无法获取 LiveKit token。 ");
    }
    const token = String(payload.token || "").trim();
    const wsUrl = String(payload.wsUrl || "").trim();
    if (!token || !wsUrl) {
      throw new Error("LiveKit token 服务返回不完整。 ");
    }
    return { token, wsUrl };
  }

  function bindLiveKitRoom(room, deps) {
    const { RoomEvent, Track, ConnectionState } = deps;

    room
      .on(RoomEvent.Connected, () => {
        elements.voiceStatus.textContent = describeVoiceStatus(ConnectionState.Connected);
        syncLiveKitParticipants(room);
        renderVoiceParticipants();
      })
      .on(RoomEvent.Reconnecting, () => {
        elements.voiceStatus.textContent = describeVoiceStatus(ConnectionState.Reconnecting);
      })
      .on(RoomEvent.SignalReconnecting, () => {
        elements.voiceStatus.textContent = describeVoiceStatus(ConnectionState.SignalReconnecting);
      })
      .on(RoomEvent.Reconnected, () => {
        elements.voiceStatus.textContent = describeVoiceStatus(ConnectionState.Connected);
        syncLiveKitParticipants(room);
        renderVoiceParticipants();
      })
      .on(RoomEvent.Disconnected, () => {
        if (state.voice.room === room) {
          cleanupVoice({ keepStatus: true });
          elements.voiceStatus.textContent = "语音已断开（LiveKit）";
        }
      })
      .on(RoomEvent.ConnectionStateChanged, (connectionState) => {
        elements.voiceStatus.textContent = describeVoiceStatus(connectionState);
      })
      .on(RoomEvent.ParticipantConnected, (participant) => {
        updateParticipantFromLiveKit(participant);
        renderVoiceParticipants();
      })
      .on(RoomEvent.ParticipantDisconnected, (participant) => {
        removeVoiceParticipant(participant.identity);
        removeParticipantAudio(participant.identity);
        removeParticipantVideo(participant.identity);
        renderVoiceParticipants();
        renderVideoGrid();
      })
      .on(RoomEvent.TrackSubscribed, (track, publication, participant) => {
        if (track.kind === Track.Kind.Audio) {
          attachRemoteAudio(track, participant.identity);
          updateParticipantFromLiveKit(participant, { audioSubscribed: true, muted: publication?.isMuted || false });
        }
        if (track.kind === Track.Kind.Video) {
          attachParticipantVideo(track, participant);
          updateParticipantFromLiveKit(participant, { videoSubscribed: true, cameraEnabled: !publication?.isMuted });
        }
        renderVoiceParticipants();
        renderVideoGrid();
      })
      .on(RoomEvent.TrackUnsubscribed, (track, publication, participant) => {
        if (track.kind === Track.Kind.Audio) {
          removeParticipantAudio(participant.identity);
          updateParticipantFromLiveKit(participant, { audioSubscribed: false, muted: publication?.isMuted || false });
        }
        if (track.kind === Track.Kind.Video) {
          removeParticipantVideo(participant.identity);
          updateParticipantFromLiveKit(participant, { videoSubscribed: false, cameraEnabled: false });
        }
        renderVoiceParticipants();
        renderVideoGrid();
      })
      .on(RoomEvent.TrackMuted, (publication, participant) => {
        if (publication?.kind === Track.Kind.Video) {
          updateParticipantFromLiveKit(participant, { cameraEnabled: false, videoSubscribed: publication?.isSubscribed ?? true });
          removeParticipantVideo(participant.identity);
        } else {
          updateParticipantFromLiveKit(participant, { muted: true, audioSubscribed: publication?.isSubscribed ?? true });
        }
        renderVoiceParticipants();
        renderVideoGrid();
      })
      .on(RoomEvent.TrackUnmuted, (publication, participant) => {
        if (publication?.kind === Track.Kind.Video) {
          updateParticipantFromLiveKit(participant, { cameraEnabled: true, videoSubscribed: publication?.isSubscribed ?? true });
          syncParticipantVideo(participant);
        } else {
          updateParticipantFromLiveKit(participant, { muted: false, audioSubscribed: publication?.isSubscribed ?? true });
        }
        renderVoiceParticipants();
        renderVideoGrid();
      })
      .on(RoomEvent.ActiveSpeakersChanged, (speakers) => {
        const active = new Set(speakers.map((item) => item.identity));
        for (const participant of state.voice.participants.values()) {
          participant.speaking = active.has(participant.identity);
        }
        renderVoiceParticipants();
      })
      .on(RoomEvent.AudioPlaybackStatusChanged, (canPlaybackAudio) => {
        if (!canPlaybackAudio) {
          setStatus("浏览器阻止了远端音频自动播放，请再次点击页面或重新加入语音。", true);
        }
      });

    room
      .on(RoomEvent.LocalTrackPublished, (publication, participant) => {
        if (publication?.kind === Track.Kind.Video) {
          state.voice.cameraEnabled = true;
          syncParticipantVideo(participant);
          updateParticipantFromLiveKit(participant, { videoSubscribed: true, cameraEnabled: true });
          renderVideoGrid();
        }
      })
      .on(RoomEvent.LocalTrackUnpublished, (publication, participant) => {
        if (publication?.kind === Track.Kind.Video) {
          state.voice.cameraEnabled = false;
          removeParticipantVideo(participant.identity);
          updateParticipantFromLiveKit(participant, { videoSubscribed: false, cameraEnabled: false });
          renderVideoGrid();
        }
      });
  }

  function syncLiveKitParticipants(room) {
    state.voice.participants.clear();
    const localIdentity = room.localParticipant?.identity || state.voice.localIdentity || `local:${state.nickname}`;
    state.voice.localIdentity = localIdentity;
    state.voice.localName = room.localParticipant?.name || state.nickname;
    upsertVoiceParticipant({
      identity: localIdentity,
      name: state.voice.localName,
      isLocal: true,
      joined: true,
      muted: state.voice.muted,
      audioSubscribed: true,
      videoSubscribed: state.voice.cameraEnabled,
      cameraEnabled: state.voice.cameraEnabled,
      speaking: false,
    });
    syncParticipantVideo(room.localParticipant);

    for (const participant of room.remoteParticipants.values()) {
      updateParticipantFromLiveKit(participant);
      for (const publication of participant.audioTrackPublications.values()) {
        if (publication.track) {
          attachRemoteAudio(publication.track, participant.identity);
          updateParticipantFromLiveKit(participant, {
            audioSubscribed: true,
            muted: publication.isMuted || false,
          });
        }
      }
      syncParticipantVideo(participant);
    }
  }

  function updateParticipantFromLiveKit(participant, overrides = {}) {
    if (!participant) return;
    const audioPublications = participant.audioTrackPublications
      ? Array.from(participant.audioTrackPublications.values())
      : [];
    const hasSubscribedAudio = audioPublications.some((publication) => publication.track);
    const anyMuted = audioPublications.length ? audioPublications.every((publication) => publication.isMuted) : false;
    const videoPublications = participant.videoTrackPublications
      ? Array.from(participant.videoTrackPublications.values())
      : [];
    const hasSubscribedVideo = videoPublications.some((publication) => publication.track);
    const cameraEnabled = videoPublications.length ? videoPublications.some((publication) => !publication.isMuted) : false;
    upsertVoiceParticipant({
      identity: participant.identity,
      name: participant.name || participant.identity || "匿名成员",
      isLocal: Boolean(participant.isLocal),
      joined: true,
      audioSubscribed: hasSubscribedAudio,
      videoSubscribed: hasSubscribedVideo,
      cameraEnabled,
      muted: anyMuted,
      speaking: Boolean(participant.isSpeaking),
      ...overrides,
    });
  }

  function upsertVoiceParticipant(participant) {
    if (!participant?.identity) return;
    const previous = state.voice.participants.get(participant.identity) || {};
    state.voice.participants.set(participant.identity, {
      identity: participant.identity,
      name: participant.name || previous.name || participant.identity,
      isLocal: Boolean(participant.isLocal ?? previous.isLocal),
      joined: participant.joined ?? previous.joined ?? true,
      audioSubscribed: Boolean(participant.audioSubscribed ?? previous.audioSubscribed),
      videoSubscribed: Boolean(participant.videoSubscribed ?? previous.videoSubscribed),
      cameraEnabled: Boolean(participant.cameraEnabled ?? previous.cameraEnabled),
      muted: Boolean(participant.muted ?? previous.muted),
      speaking: Boolean(participant.speaking ?? previous.speaking),
    });
  }

  function removeVoiceParticipant(identity) {
    if (!identity) return;
    state.voice.participants.delete(identity);
  }

  async function attachRemoteAudio(track, participantIdentity) {
    if (!track || !participantIdentity) return;
    let audio = state.voice.participantAudioEls.get(participantIdentity);
    if (!audio) {
      audio = document.createElement("audio");
      audio.autoplay = true;
      audio.playsInline = true;
      audio.controls = false;
      audio.style.display = "none";
      document.body.appendChild(audio);
      state.voice.participantAudioEls.set(participantIdentity, audio);
    }
    track.attach(audio);
    try {
      await audio.play();
    } catch {
      // LiveKit 会通过 AudioPlaybackStatusChanged 告知阻止情况
    }
  }

  function removeParticipantAudio(participantIdentity) {
    const audio = state.voice.participantAudioEls.get(participantIdentity);
    if (!audio) return;
    try {
      audio.srcObject = null;
      audio.removeAttribute("src");
      audio.load();
      audio.remove();
    } catch {}
    state.voice.participantAudioEls.delete(participantIdentity);
  }

  function syncParticipantVideo(participant) {
    if (!participant?.identity) return;
    let attached = false;
    const publications = participant.videoTrackPublications
      ? Array.from(participant.videoTrackPublications.values())
      : [];

    for (const publication of publications) {
      if (publication?.track) {
        attachParticipantVideo(publication.track, participant);
        attached = true;
        break;
      }
    }

    if (!attached) {
      removeParticipantVideo(participant.identity);
    }
  }

  function attachParticipantVideo(track, participant) {
    if (!track || !participant?.identity) return;
    const videoEl = document.createElement("video");
    videoEl.autoplay = true;
    videoEl.playsInline = true;
    videoEl.muted = Boolean(participant.isLocal);
    track.attach(videoEl);
    state.voice.participantVideoEls.set(participant.identity, videoEl);
  }

  function removeParticipantVideo(identity) {
    const video = state.voice.participantVideoEls.get(identity);
    if (!video) return;
    try {
      video.srcObject = null;
      video.removeAttribute("src");
      video.load();
      video.remove();
    } catch {}
    state.voice.participantVideoEls.delete(identity);
  }

  function renderVideoGrid() {
    const grid = elements.mediaVideoGrid;
    const stage = elements.mediaStage;
    if (!grid || !stage) return;

    const participants = Array.from(state.voice.participants.values()).filter(
      (participant) => participant.videoSubscribed || participant.cameraEnabled || state.voice.participantVideoEls.has(participant.identity)
    );

    if (!participants.length) {
      grid.innerHTML = "";
      stage.classList.add("hidden");
      return;
    }

    stage.classList.remove("hidden");
    grid.innerHTML = "";

    for (const participant of participants) {
      const tile = document.createElement("div");
      tile.className = `video-tile${participant.cameraEnabled ? "" : " camera-off"}`;

      const existingVideo = state.voice.participantVideoEls.get(participant.identity);
      if (existingVideo) {
        tile.appendChild(existingVideo);
      } else {
        const placeholder = document.createElement("div");
        placeholder.className = "video-placeholder";
        placeholder.textContent = `${participant.name || "成员"} 未开启摄像头`;
        tile.appendChild(placeholder);
      }

      const meta = document.createElement("div");
      meta.className = "video-meta";
      const name = document.createElement("span");
      name.textContent = participant.isLocal ? `${participant.name}（你）` : participant.name;
      const stateTag = document.createElement("span");
      stateTag.textContent = participant.cameraEnabled ? "视频中" : "摄像头关闭";
      meta.append(name, stateTag);
      tile.appendChild(meta);
      grid.appendChild(tile);
    }
  }

  function renderVoiceParticipants() {
    const wrap = elements.voiceParticipantList;
    if (!wrap) return;
    const participants = Array.from(state.voice.participants.values());
    if (!participants.length) {
      wrap.innerHTML = '<span class="voice-pill muted">当前无语音成员</span>';
      return;
    }
    participants.sort((a, b) => {
      if (a.isLocal && !b.isLocal) return -1;
      if (!a.isLocal && b.isLocal) return 1;
      return a.name.localeCompare(b.name, "zh-CN");
    });
    wrap.innerHTML = participants.map((participant) => {
      const classes = ["voice-pill"];
      if (participant.muted) classes.push("muted");
      if (participant.speaking) classes.push("speaking");
      const status = participant.muted
        ? "静音"
        : participant.audioSubscribed
          ? "在线"
          : "已加入";
      const localTag = participant.isLocal ? "（你）" : "";
      return `<span class="${classes.join(" ")}">${escapeHtml(participant.name)}${localTag} · ${status}</span>`;
    }).join("");
  }

  function describeVoiceStatus(connectionState) {
    switch (connectionState) {
      case "connected":
        return state.voice.muted ? "语音已连接（已静音 / LiveKit）" : "语音已连接（LiveKit）";
      case "connecting":
        return "语音连接中（LiveKit）";
      case "reconnecting":
        return "语音重连中（LiveKit）";
      case "signalReconnecting":
        return "语音信令重连中（LiveKit）";
      case "disconnected":
      default:
        return "语音未加入（LiveKit）";
    }
  }

  function liveKitErrorMessage(error) {
    const message = String(error?.message || "");
    if (error?.name === "NotAllowedError") {
      return "麦克风权限被拒绝，请允许浏览器使用麦克风。";
    }
    if (error?.name === "NotFoundError") {
      return "没有检测到可用麦克风设备。";
    }
    if (/Permission denied|permission denied|NotAllowedError/i.test(message)) {
      return "麦克风权限被拒绝，请允许浏览器使用麦克风。";
    }
    if (/device not found|NotFoundError/i.test(message)) {
      return "没有检测到可用麦克风设备。";
    }
    if (/failed to fetch|networkerror/i.test(message)) {
      return "无法连接 LiveKit token 服务。";
    }
    return message || "无法加入 LiveKit 语音。";
  }

  function cleanupVoice(options = {}) {
    const { keepStatus = false } = options;
    try {
      state.voice.room?.disconnect?.(true);
    } catch {}
    for (const identity of Array.from(state.voice.participantAudioEls.keys())) {
      removeParticipantAudio(identity);
    }
    state.voice.participantAudioEls.clear();
    state.voice.participants.clear();
    state.voice.room = null;
    state.voice.enabled = false;
    state.voice.muted = false;
    state.voice.joining = false;
    state.voice.localIdentity = "";
    state.voice.localName = "";
    elements.voiceJoinButton.disabled = false;
    elements.voiceJoinButton.textContent = "加入语音";
    elements.voiceMuteButton.textContent = "静音";
    elements.voiceMuteButton.classList.add("hidden");
    if (!keepStatus) {
      elements.voiceStatus.textContent = "语音未加入（LiveKit）";
    }
    renderVoiceParticipants();
  }

  async function deriveRoomKey(passphrase, roomName) {
    if (!crypto.subtle) {
      throw new Error("当前浏览器不支持 Web Crypto，请使用现代浏览器并通过 HTTPS 访问。 ");
    }
    const keyMaterial = await crypto.subtle.importKey(
      "raw",
      TEXT_ENCODER.encode(passphrase),
      "PBKDF2",
      false,
      ["deriveKey"]
    );
    return crypto.subtle.deriveKey(
      {
        name: "PBKDF2",
        salt: await roomSalt(roomName),
        iterations: KDF_ITERATIONS,
        hash: KDF_HASH
      },
      keyMaterial,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    );
  }

  async function roomSalt(roomName) {
    return crypto.subtle.digest(
      "SHA-256",
      TEXT_ENCODER.encode(`e2ee-chat:v1:room-salt:${normalizeRoom(roomName)}`)
    );
  }

  async function roomIdentifier(roomName) {
    const digest = await crypto.subtle.digest(
      "SHA-256",
      TEXT_ENCODER.encode(`e2ee-chat:v1:room-id:${normalizeRoom(roomName)}`)
    );
    return bytesToBase64Url(new Uint8Array(digest));
  }

  function normalizeRoom(roomName) {
    return roomName.trim().toLowerCase().replace(/\s+/g, " ");
  }

  async function copyRoomLink() {
    const value = roomLink(state.roomName);
    try {
      await navigator.clipboard.writeText(value);
      setStatus("已复制房间链接，请通过其他安全渠道单独分享共享口令。 ");
    } catch {
      setStatus(`房间链接：${value}`, true);
    }
  }

  async function exportTranscript() {
    if (!state.transport) return;
    try {
      const localEnvelopes = loadLocalEnvelopes(state.roomId);
      const remoteEnvelopes = await state.transport.export();
      const envelopes = mergeEnvelopes(localEnvelopes, remoteEnvelopes);
      const blob = new Blob([
        JSON.stringify({
          type: "e2ee-chat.encrypted-transcript",
          version: APP_VERSION,
          roomId: state.roomId,
          exportedAt: new Date().toISOString(),
          envelopes
        }, null, 2)
      ], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `encrypted-chat-${safeFilePart(state.roomName)}.json`;
      link.click();
      URL.revokeObjectURL(url);
      setStatus(`已导出 ${envelopes.length} 条加密消息信封。`);
    } catch (error) {
      setStatus(error.message || "无法导出聊天记录。", true);
    }
  }

  async function importTranscript(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !state.transport) return;

    try {
      const parsed = JSON.parse(await file.text());
      const envelopes = Array.isArray(parsed) ? parsed : parsed.envelopes;
      if (!Array.isArray(envelopes)) {
        throw new Error("导入文件中没有找到加密信封数据。 ");
      }
      const valid = envelopes.filter((envelope) => isEnvelope(envelope) && envelope.roomId === state.roomId);
      await state.transport.import(valid);
      setStatus(`已导入 ${valid.length} 条加密消息信封。`);
    } catch (error) {
      setStatus(error.message || "无法导入聊天记录。", true);
    }
  }

  function leaveRoom() {
    clearSavedSession();
    cleanupVoice();
    closeVideoMeeting({ keepStatus: true });
    state.transport?.close();
    state.transport = null;
    for (const url of state.objectUrls) URL.revokeObjectURL(url);
    state.objectUrls.clear();
    state.key = null;
    state.roomName = "";
    state.roomId = "";
    state.seen.clear();
    state.rendered.clear();
    state.messages = [];
    elements.passphraseInput.value = "";
    elements.messageList.textContent = "";
    elements.chatPanel.classList.add("hidden");
    elements.joinPanel.classList.remove("hidden");
    setStatus("");
    elements.passphraseInput.focus();
  }

  function handleConnectionChange(isConnected) {
    if (isConnected) {
      setStatus("已连接远程加密中继。 ");
      return;
    }
    setStatus("连接已断开", true);
  }

  function updateUrlRoom(roomName) {
    const url = new URL(window.location.href);
    url.searchParams.set("room", roomName);
    window.history.replaceState({}, "", url);
  }

  function roomLink(roomName) {
    const url = new URL(window.location.href);
    url.search = "";
    url.hash = "";
    url.searchParams.set("room", roomName);
    return url.toString();
  }

  function resizeComposer() {
    elements.messageInput.style.height = "auto";
    elements.messageInput.style.height = `${elements.messageInput.scrollHeight}px`;
  }

  function handleComposerKeydown(event) {
    if (event.key !== "Enter") return;
    if (event.shiftKey) return;
    if (event.isComposing) return;
    event.preventDefault();
    elements.messageForm.requestSubmit();
  }

  function setStatus(text, isError = false) {
    elements.statusBar.textContent = text;
    elements.statusBar.classList.toggle("error", isError);
  }

  function isEnvelope(value) {
    return Boolean(
      value &&
      value.v === APP_VERSION &&
      typeof value.id === "string" &&
      typeof value.roomId === "string" &&
      typeof value.senderId === "string" &&
      typeof value.sentAt === "number" &&
      typeof value.iv === "string" &&
      typeof value.ciphertext === "string"
    );
  }

  function loadOrCreateClientId() {
    const key = "e2ee-chat:v1:session-client-id";
    const existing = sessionStorage.getItem(key);
    if (existing) return existing;
    const created = crypto.randomUUID();
    sessionStorage.setItem(key, created);
    return created;
  }

  function localEnvelopeKey(roomId) {
    return `${LOCAL_ENVELOPE_PREFIX}${roomId}`;
  }

  function loadLocalEnvelopes(roomId) {
    try {
      const parsed = JSON.parse(localStorage.getItem(localEnvelopeKey(roomId)) || "[]");
      return Array.isArray(parsed) ? parsed.filter(isEnvelope) : [];
    } catch {
      return [];
    }
  }

  function saveLocalEnvelope(envelope) {
    const all = loadLocalEnvelopes(envelope.roomId);
    if (all.some(item => item.id === envelope.id)) return;
    all.push(envelope);
    all.sort((a, b) => a.sentAt - b.sentAt);
    localStorage.setItem(localEnvelopeKey(envelope.roomId), JSON.stringify(all));
  }

  function mergeEnvelopes(a, b) {
    const map = new Map();
    for (const item of [...a, ...b]) {
      if (isEnvelope(item)) map.set(item.id, item);
    }
    return Array.from(map.values()).sort((x, y) => x.sentAt - y.sentAt);
  }

  function saveSession(session) {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
  }

  function loadSavedSession() {
    try {
      return JSON.parse(sessionStorage.getItem(SESSION_KEY) || "null");
    } catch {
      return null;
    }
  }

  function clearSavedSession() {
    sessionStorage.removeItem(SESSION_KEY);
  }

  function formatTime(ms) {
    return new Intl.DateTimeFormat(undefined, {
      hour: "2-digit",
      minute: "2-digit",
      month: "short",
      day: "numeric"
    }).format(new Date(ms));
  }

  function isOwnNickname(name) {
    return normalizeNickname(name) === normalizeNickname(state.nickname);
  }

  function normalizeNickname(name) {
    return String(name || "").trim().toLowerCase();
  }

  function escapeHtml(value) {
    return String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function safeFilePart(value) {
    return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "room";
  }

  function formatBytes(bytes) {
    const units = ["B", "KB", "MB", "GB"];
    let size = Number(bytes || 0);
    let unitIndex = 0;
    while (size >= 1024 && unitIndex < units.length - 1) {
      size /= 1024;
      unitIndex += 1;
    }
    return `${size.toFixed(size >= 10 || unitIndex === 0 ? 0 : 1)} ${units[unitIndex]}`;
  }

  function mimeToExtension(mimeType) {
    const map = {
      "image/png": ".png",
      "image/jpeg": ".jpg",
      "image/webp": ".webp",
      "image/gif": ".gif",
      "image/heic": ".heic"
    };
    return map[mimeType] || ".bin";
  }

  function bytesToBase64(bytes) {
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  }

  function base64ToBytes(base64) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  }

  function base64ToBlob(base64, mimeType) {
    const bytes = base64ToBytes(base64);
    return new Blob([bytes], { type: mimeType || "application/octet-stream" });
  }

  function bytesToBase64Url(bytes) {
    return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  }
})();
