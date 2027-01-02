// A WebSocket client for one peer: a local Chrome's DevTools endpoint. Node 20 has no WebSocket
// global, so the handshake is an http upgrade and RFC 6455 framing is done here: masked client
// frames, server frames of any length, fragmentation, ping answered with pong, close. No TLS, no
// extensions, no subprotocols — DevTools needs none.
import { createHash, randomBytes } from "node:crypto";
import { request } from "node:http";

export const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
export const OP = Object.freeze({
  continuation: 0,
  text: 1,
  binary: 2,
  close: 8,
  ping: 9,
  pong: 10,
});
export const acceptFor = (key) => createHash("sha1").update(`${key}${WS_GUID}`).digest("base64");

export function encodeFrame(payload, { opcode = OP.text, mask = randomBytes(4), fin = true } = {}) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), "utf8");
  const len = body.length;
  const ext = len < 126 ? 0 : len <= 0xffff ? 2 : 8;
  const head = Buffer.alloc(2 + ext + (mask ? 4 : 0));
  head[0] = (fin ? 0x80 : 0) | opcode;
  head[1] = (mask ? 0x80 : 0) | (ext === 0 ? len : ext === 2 ? 126 : 127);
  if (ext === 2) head.writeUInt16BE(len, 2);
  if (ext === 8) head.writeBigUInt64BE(BigInt(len), 2);
  if (!mask) return Buffer.concat([head, body]);
  mask.copy(head, 2 + ext);
  const out = Buffer.alloc(len);
  for (let i = 0; i < len; i++) out[i] = body[i] ^ mask[i % 4];
  return Buffer.concat([head, out]);
}

/** Returns `push(chunk)`; complete messages go to `onText`, control frames to their callbacks. */
export function createFrameParser({
  onText,
  onPing = () => {},
  onPong = () => {},
  onClose = () => {},
}) {
  let buf = Buffer.alloc(0);
  let parts = [];
  return function push(chunk) {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      const fin = (buf[0] & 0x80) !== 0;
      const opcode = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f;
      let at = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        at = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2));
        at = 10;
      }
      const maskAt = at;
      if (masked) at += 4;
      if (buf.length < at + len) return;
      const payload = Buffer.from(buf.subarray(at, at + len));
      if (masked) for (let i = 0; i < len; i++) payload[i] ^= buf[maskAt + (i % 4)];
      buf = buf.subarray(at + len);
      if (opcode === OP.ping) onPing(payload);
      else if (opcode === OP.pong) onPong(payload);
      else if (opcode === OP.close) onClose();
      else {
        parts.push(payload);
        if (fin) {
          const whole = Buffer.concat(parts);
          parts = [];
          onText(whole.toString("utf8"));
        }
      }
    }
  };
}

export function connectWebSocket(url, { timeoutMs = 10000 } = {}) {
  const { hostname, port, pathname, search } = new URL(url);
  const key = randomBytes(16).toString("base64");
  return new Promise((resolve, reject) => {
    const req = request({
      host: hostname,
      port,
      path: `${pathname}${search}`,
      // No connection pooling: a refused upgrade (a plain HTTP response) would otherwise leave the
      // socket parked in the global agent's keep-alive pool, holding the event loop open so the
      // process never exits on its own.
      agent: false,
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": key,
      },
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error("the WebSocket handshake timed out")));
    req.on("error", reject);
    req.on("response", (res) => {
      res.resume();
      reject(new Error(`the server refused the WebSocket upgrade (${res.statusCode})`));
    });
    req.on("upgrade", (res, socket, head) => {
      req.setTimeout(0);
      if (res.headers["sec-websocket-accept"] !== acceptFor(key)) {
        socket.destroy();
        reject(new Error("the server answered with a wrong Sec-WebSocket-Accept"));
        return;
      }
      const listeners = [];
      const push = createFrameParser({
        onText: (text) => {
          for (const fn of listeners) fn(text);
        },
        onPing: (p) => socket.write(encodeFrame(p, { opcode: OP.pong })),
        // A peer close ends the connection for good: destroy the socket so nothing stays half-open
        // keeping the event loop alive.
        onClose: () => socket.destroy(),
      });
      socket.on("data", push);
      socket.on("error", () => socket.destroy());
      if (head?.length) push(head);
      resolve({
        send: (text) => socket.write(encodeFrame(text)),
        onText: (fn) => listeners.push(fn),
        // Best-effort close frame, then a hard teardown: a server that never answers the close
        // handshake must not be able to hold this socket (and the process) open.
        close() {
          if (socket.destroyed) return;
          socket.write(encodeFrame(Buffer.alloc(0), { opcode: OP.close }));
          socket.destroy();
        },
      });
    });
    req.end();
  });
}
