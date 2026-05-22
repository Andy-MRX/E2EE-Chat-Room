# Optional Dumb Relay Spec

This file documents a possible future backend contract. It is not implemented here.

The relay is intentionally dumb: it stores and forwards encrypted envelopes. Encryption and decryption remain entirely in the browser.

## Envelope Shape

```json
{
  "v": 1,
  "id": "uuid",
  "roomId": "public-room-identifier",
  "senderId": "local-client-identifier",
  "sentAt": 1760000000000,
  "alg": "AES-GCM",
  "kdf": {
    "name": "PBKDF2",
    "hash": "SHA-256",
    "iterations": 310000,
    "salt": "sha256(e2ee-chat:v1:room-salt:<normalized-room-name>)"
  },
  "iv": "base64-encoded-96-bit-iv",
  "ciphertext": "base64-encoded-aes-gcm-ciphertext-and-tag"
}
```

The relay must not know the room passphrase or plaintext payload. The encrypted payload currently contains the message body, nickname, and client timestamp.

## HTTP Option

### Fetch Room Messages

```http
GET /chat-relay/rooms/{roomId}/messages?after={messageId-or-timestamp}
```

Returns:

```json
{
  "envelopes": []
}
```

### Publish Message

```http
POST /chat-relay/rooms/{roomId}/messages
Content-Type: application/json
```

Body:

```json
{
  "envelope": {}
}
```

Returns:

```json
{
  "ok": true
}
```

## WebSocket Option

Client subscribes:

```json
{
  "type": "subscribe",
  "roomId": "public-room-identifier"
}
```

Client publishes:

```json
{
  "type": "publish",
  "roomId": "public-room-identifier",
  "envelope": {}
}
```

Relay broadcasts:

```json
{
  "type": "envelope",
  "roomId": "public-room-identifier",
  "envelope": {}
}
```

## Relay Rules

- Store encrypted envelopes only.
- Do not accept passphrases, plaintext, or decrypted nicknames.
- Do not mutate `iv`, `ciphertext`, `roomId`, `id`, or KDF metadata.
- Deduplicate by `id`.
- Order by `sentAt` for convenience, but do not trust it for security decisions.
- Apply normal abuse controls such as room quotas, message size limits, rate limits, and retention windows.
