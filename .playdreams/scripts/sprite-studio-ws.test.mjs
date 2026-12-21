import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import {
  acceptFor,
  connectWebSocket,
  createFrameParser,
  encodeFrame,
} from "./sprite-studio-ws.mjs";

function collect() {
  const got = [];
  return { got, push: createFrameParser({ onText: (t) => got.push(t) }) };
}

test("frames round-trip at every length class, masked and unmasked, split across chunks", () => {
  for (const len of [5, 125, 300, 65535, 70000]) {
    const text = "x".repeat(len);
    for (const mask of [null, Buffer.from([1, 2, 3, 4])]) {
      const { got, push } = collect();
      const bytes = encodeFrame(text, { mask });
      push(bytes.subarray(0, 3));
      push(bytes.subarray(3));
      assert.deepEqual(got, [text], `len ${len} mask ${Boolean(mask)}`);
    }
  }
});

test("a fragmented message is delivered once, joined", () => {
  const { got, push } = collect();
  push(
    Buffer.concat([
      encodeFrame("hel", { mask: null, fin: false }),
      encodeFrame("lo", { mask: null, opcode: 0 }),
    ]),
  );
  assert.deepEqual(got, ["hello"]);
});

function wsServer({ accept = acceptFor, onText, onPong = () => {} }) {
  const server = createServer((_req, res) => res.writeHead(404).end());
  server.on("upgrade", (req, socket) => {
    // The server socket must tear itself down when the client goes away (a peer close frame or a
    // reset), and never throw on the reset, or the suite keeps the socket — and the process — alive.
    socket.on("error", () => socket.destroy());
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept(req.headers["sec-websocket-key"])}\r\n\r\n`,
    );
    socket.on(
      "data",
      createFrameParser({
        onText: (t) => onText(t, socket),
        onPong,
        onClose: () => socket.destroy(),
      }),
    );
  });
  return new Promise((r) =>
    server.listen(0, "127.0.0.1", () =>
      r({ server, url: `ws://127.0.0.1:${server.address().port}/devtools/browser/x` }),
    ),
  );
}

test("the client handshakes, sends masked text and reads a large unmasked reply", async () => {
  const { server, url } = await wsServer({
    onText: (t, s) => s.write(encodeFrame(t.repeat(20000), { mask: null })),
  });
  try {
    const ws = await connectWebSocket(url);
    const reply = new Promise((r) => ws.onText(r));
    ws.send("ab");
    assert.equal((await reply).length, 40000);
    ws.close();
  } finally {
    server.close();
  }
});

test("a ping is answered with a pong carrying the same payload", async () => {
  let pong;
  const pongSeen = new Promise((r) => {
    pong = r;
  });
  const { server, url } = await wsServer({
    onText: (_t, s) => s.write(encodeFrame("hi", { mask: null, opcode: 9 })),
    onPong: (p) => pong(p.toString()),
  });
  try {
    const ws = await connectWebSocket(url);
    ws.send("go");
    assert.equal(await pongSeen, "hi");
    ws.close();
  } finally {
    server.close();
  }
});

test("a wrong Sec-WebSocket-Accept or a refused upgrade rejects", async () => {
  const bad = await wsServer({ accept: () => "wrong", onText: () => {} });
  await assert.rejects(connectWebSocket(bad.url), /Sec-WebSocket-Accept/);
  bad.server.close();
  const plain = createServer((_req, res) => res.writeHead(404).end());
  await new Promise((r) => plain.listen(0, "127.0.0.1", r));
  await assert.rejects(
    connectWebSocket(`ws://127.0.0.1:${plain.address().port}/x`),
    /refused the WebSocket upgrade \(404\)/,
  );
  plain.close();
});
