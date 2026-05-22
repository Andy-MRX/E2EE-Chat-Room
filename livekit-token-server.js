const http = require('http');
const crypto = require('crypto');
const { AccessToken } = require('livekit-server-sdk');

const PORT = Number(process.env.PORT || 8790);
const HOST = process.env.HOST || '127.0.0.1';
const API_KEY = String(process.env.LIVEKIT_API_KEY || '').trim() || 'devkey';
const API_SECRET = String(process.env.LIVEKIT_API_SECRET || '').trim() || 'secret';
const LIVEKIT_WS_URL = String(process.env.LIVEKIT_WS_URL || 'wss://tw.saviora.space/livekit').trim();
const TOKEN_PATH = String(process.env.LIVEKIT_TOKEN_PATH || '/livekit/token').trim();
const TOKEN_TTL = String(process.env.LIVEKIT_TOKEN_TTL || '6h').trim();
const ALLOW_ORIGIN = process.env.ALLOW_ORIGIN || '*';

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': ALLOW_ORIGIN,
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  });
  res.end(JSON.stringify(payload));
}

function collectBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 1024 * 128) {
        reject(new Error('payload_too_large'));
        req.destroy();
      }
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function normalizeIdentity(value) {
  return String(value || '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64) || 'guest';
}

function randomSuffix() {
  return crypto.randomBytes(4).toString('hex');
}

function roomTokenPathMatches(pathname) {
  return pathname === TOKEN_PATH || pathname === `/ai${TOKEN_PATH}`;
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    return sendJson(res, 200, { ok: true });
  }

  const url = new URL(req.url, `http://${req.headers.host}`);

  if (url.pathname === '/health') {
    return sendJson(res, 200, {
      status: 'ok',
      service: 'livekit-token',
      tokenPath: TOKEN_PATH,
      wsUrl: LIVEKIT_WS_URL,
      host: HOST,
      port: PORT,
    });
  }

  if (!roomTokenPathMatches(url.pathname) || req.method !== 'POST') {
    return sendJson(res, 404, { error: 'not_found' });
  }

  try {
    const body = JSON.parse((await collectBody(req)) || '{}');
    const roomName = String(body.roomName || '').trim();
    const nickname = String(body.nickname || '').trim();

    if (!roomName || !nickname) {
      return sendJson(res, 400, { error: 'roomName_and_nickname_required' });
    }

    const identity = `${normalizeIdentity(nickname)}-${randomSuffix()}`;
    const token = new AccessToken(API_KEY, API_SECRET, {
      identity,
      ttl: TOKEN_TTL,
      name: nickname,
    });

    token.addGrant({
      roomJoin: true,
      room: roomName,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
    });

    return sendJson(res, 200, {
      token: await token.toJwt(),
      wsUrl: LIVEKIT_WS_URL,
      identity,
      roomName,
      nickname,
    });
  } catch (error) {
    return sendJson(res, 500, {
      error: error.message || 'token_issue_failed',
    });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`livekit token server listening on http://${HOST}:${PORT}`);
});
