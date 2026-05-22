const http = require('http');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT || 8789);
const MAX_ENVELOPES_PER_ROOM = 500;
const rooms = new Map();
const roomSockets = new Map();
const roomClientSockets = new Map();

function isEnvelope(value) {
  return Boolean(
    value &&
    value.v === 1 &&
    typeof value.id === 'string' &&
    typeof value.roomId === 'string' &&
    typeof value.senderId === 'string' &&
    typeof value.sentAt === 'number' &&
    typeof value.iv === 'string' &&
    typeof value.ciphertext === 'string'
  );
}

function getRoomStore(roomId) {
  if (!rooms.has(roomId)) rooms.set(roomId, []);
  return rooms.get(roomId);
}

function getRoomSockets(roomId) {
  if (!roomSockets.has(roomId)) roomSockets.set(roomId, new Set());
  return roomSockets.get(roomId);
}

function getRoomClientSockets(roomId) {
  if (!roomClientSockets.has(roomId)) roomClientSockets.set(roomId, new Map());
  return roomClientSockets.get(roomId);
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  });
  res.end(JSON.stringify(payload));
}

function notFound(res) {
  sendJson(res, 404, { error: 'not_found' });
}

function collectBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', chunk => {
      data += chunk;
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    return sendJson(res, 200, { ok: true });
  }

  const url = new URL(req.url, `http://${req.headers.host}`);

  if (url.pathname === '/health') {
    return sendJson(res, 200, { status: 'ok', transport: 'relay', rooms: rooms.size });
  }

  const roomMatch = url.pathname.match(/^\/chat-relay\/rooms\/([^/]+)\/messages$/);
  if (!roomMatch) return notFound(res);

  const roomId = decodeURIComponent(roomMatch[1]);

  if (req.method === 'GET') {
    const after = Number(url.searchParams.get('after') || 0);
    const envelopes = getRoomStore(roomId).filter(item => item.sentAt > after);
    return sendJson(res, 200, { envelopes });
  }

  if (req.method === 'POST') {
    try {
      const raw = await collectBody(req);
      const parsed = JSON.parse(raw || '{}');
      const envelope = parsed.envelope;
      if (!isEnvelope(envelope) || envelope.roomId !== roomId) {
        return sendJson(res, 400, { error: 'invalid_envelope' });
      }

      const store = getRoomStore(roomId);
      if (!store.some(item => item.id === envelope.id)) {
        store.push(envelope);
        store.sort((a, b) => a.sentAt - b.sentAt);
        if (store.length > MAX_ENVELOPES_PER_ROOM) {
          store.splice(0, store.length - MAX_ENVELOPES_PER_ROOM);
        }
      }

      const payload = JSON.stringify({ type: 'envelope', roomId, envelope });
      for (const ws of getRoomSockets(roomId)) {
        if (ws.readyState === 1) ws.send(payload);
      }

      return sendJson(res, 200, { ok: true });
    } catch (error) {
      return sendJson(res, 400, { error: error.message || 'bad_request' });
    }
  }

  return notFound(res);
});

const wss = new WebSocketServer({ server, path: '/chat-relay/ws' });

wss.on('connection', ws => {
  let subscribedRoomId = null;
  let subscribedClientId = null;

  ws.on('message', raw => {
    try {
      const data = JSON.parse(String(raw));
      if (data.type === 'subscribe' && typeof data.roomId === 'string') {
        if (subscribedRoomId) {
          getRoomSockets(subscribedRoomId).delete(ws);
          if (subscribedClientId) getRoomClientSockets(subscribedRoomId).delete(subscribedClientId);
        }
        subscribedRoomId = data.roomId;
        subscribedClientId = typeof data.clientId === 'string' ? data.clientId : null;
        getRoomSockets(subscribedRoomId).add(ws);
        if (subscribedClientId) getRoomClientSockets(subscribedRoomId).set(subscribedClientId, ws);
        ws.send(JSON.stringify({
          type: 'snapshot',
          roomId: subscribedRoomId,
          envelopes: getRoomStore(subscribedRoomId)
        }));
        return;
      }

      if (data.type === 'publish' && isEnvelope(data.envelope)) {
        const envelope = data.envelope;
        const roomId = envelope.roomId;
        const store = getRoomStore(roomId);
        if (!store.some(item => item.id === envelope.id)) {
          store.push(envelope);
          store.sort((a, b) => a.sentAt - b.sentAt);
          if (store.length > MAX_ENVELOPES_PER_ROOM) {
            store.splice(0, store.length - MAX_ENVELOPES_PER_ROOM);
          }
        }
        const payload = JSON.stringify({ type: 'envelope', roomId, envelope });
        for (const client of getRoomSockets(roomId)) {
          if (client.readyState === 1) client.send(payload);
        }
        return;
      }

      if (data.type === 'signal' && typeof data.roomId === 'string' && data.signal) {
        const roomId = data.roomId;
        const payload = JSON.stringify({ type: 'signal', roomId, signal: data.signal });
        if (data.signal.to && typeof data.signal.to === 'string') {
          const target = getRoomClientSockets(roomId).get(data.signal.to);
          if (target && target.readyState === 1) {
            target.send(payload);
          }
        } else {
          for (const client of getRoomSockets(roomId)) {
            if (client.readyState === 1) client.send(payload);
          }
        }
      }
    } catch {
      ws.send(JSON.stringify({ type: 'error', error: 'invalid_message' }));
    }
  });

  ws.on('close', () => {
    if (subscribedRoomId) {
      getRoomSockets(subscribedRoomId).delete(ws);
      if (subscribedClientId) getRoomClientSockets(subscribedRoomId).delete(subscribedClientId);
    }
  });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`relay listening on http://127.0.0.1:${PORT}`);
});
