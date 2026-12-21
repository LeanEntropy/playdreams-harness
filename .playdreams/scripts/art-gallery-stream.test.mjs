// Gallery video streaming (plan 2026-11-20 G5): the token-gated ticket route and the ticket-only
// stream route — ticket round-trip and refusals, Range 200/206/416, HEAD, the census size/mtime
// check with a one-time re-hash, no token on the stream route, and no path in any reply.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { utimesSync } from "node:fs";
import { join } from "node:path";
import { Writable } from "node:stream";
import { test } from "node:test";
import { handleGalleryApi } from "./art-gallery-api.mjs";
import { mintTicket, readTicket, TICKET_TTL_MS } from "./art-gallery-stream.mjs";
import { pathIdOf } from "./art-index.mjs";
import { pathKey } from "./art-registry.mjs";
import { assertNoAbsPath, gitScene, png, put } from "./lib/art-gallery-testkit.mjs";
import { request, TOKEN } from "./lib/sprite-studio-api-testkit.mjs";
import { TOKEN_HEADER } from "./sprite-studio-auth.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");
const CLIP = "art/fly.mp4";
const PID = pathIdOf(pathKey(CLIP));
const T0 = 1_800_000_000_000;
const bytes = (n, seed) => Buffer.from(Array.from({ length: n }, (_, i) => (i * 7 + seed) % 256));

class Res extends Writable {
  constructor() {
    super();
    this.chunks = [];
    this.statusCode = null;
    this.headers = null;
  }
  writeHead(c, h) {
    this.statusCode = c;
    this.headers = h;
  }
  _write(chunk, _enc, cb) {
    this.chunks.push(Buffer.from(chunk));
    cb();
  }
}

async function call(ctx, method, rest, headers = {}) {
  const r = new Res();
  const done = new Promise((ok) => r.on("finish", ok));
  const handled = await handleGalleryApi(
    request(method, `/api/art-studio/${rest}`, undefined, headers),
    r,
    ctx,
  );
  await done;
  const body = Buffer.concat(r.chunks);
  const isJson = String(r.headers?.["Content-Type"] ?? "").startsWith("application/json");
  const json = isJson && body.length ? JSON.parse(body.toString("utf8")) : null;
  return { handled, status: r.statusCode, headers: r.headers ?? {}, body, json };
}

async function scene() {
  const clip = bytes(100, 1);
  const clip2 = bytes(80, 5);
  const s = await gitScene(
    "gal-stream-",
    { [CLIP]: clip, "art/hero.png": png(2, 4, 4) },
    {
      w1: { [CLIP]: clip2 },
    },
  );
  const ctx = { ...s.ctxFor(s.home), clock: () => T0 };
  const ticketFor = async (b, c = ctx) => {
    const r = await call(c, "GET", `gallery/stream-ticket/${PID}/${sha(b)}`);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    return r;
  };
  const rest = (url) => url.slice("/api/art-studio/".length);
  return { ...s, clip, clip2, ctx, ticketFor, rest };
}

test("ticket: round-trip, expiry, tampering and another token all refuse", () => {
  const sh = "a".repeat(64);
  const t = mintTicket(TOKEN, PID, sh, T0);
  assert.deepEqual(readTicket(TOKEN, t, T0), { pathId: PID, sha: sh });
  assert.deepEqual(readTicket(TOKEN, t, T0 + TICKET_TTL_MS - 1), { pathId: PID, sha: sh });
  assert.equal(readTicket(TOKEN, t, T0 + TICKET_TTL_MS), null, "expired");
  assert.equal(readTicket("u".repeat(64), t, T0), null, "another session token");
  const [payload, sig] = t.split(".");
  const forged = Buffer.from(payload, "base64url").toString().replace(sh, "b".repeat(64));
  assert.equal(readTicket(TOKEN, `${Buffer.from(forged).toString("base64url")}.${sig}`, T0), null);
  assert.equal(readTicket(TOKEN, `${payload}.${sig.slice(0, -2)}AA`, T0), null);
  for (const bad of ["", ".", "x", `${payload}.`, `.${sig}`, `${t}.x`, TOKEN])
    assert.equal(readTicket(TOKEN, bad, T0), null, bad);
  assert.equal(readTicket("", mintTicket("", PID, sh, T0), T0), null, "no token, no ticket");
});

test("ticket route: token-gated, video only, known ids only, no path in the reply", async () => {
  const s = await scene();
  const r = await s.ticketFor(s.clip);
  assert.equal(r.json.ok, true);
  assert.match(r.json.url, /^\/api\/art-studio\/gallery\/stream\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  assert.equal(r.json.expiresAt, T0 + TICKET_TTL_MS);
  assertNoAbsPath(r, s.repo.base);
  const noTok = await call(s.ctx, "GET", `gallery/stream-ticket/${PID}/${sha(s.clip)}`, {
    [TOKEN_HEADER]: undefined,
  });
  assert.equal(noTok.status, 403);
  const png = pathIdOf(pathKey("art/hero.png"));
  for (const bad of [
    `gallery/stream-ticket/${png}/${sha(Buffer.from("x"))}`,
    `gallery/stream-ticket/${pathIdOf(pathKey("art/none.mp4"))}/${sha(s.clip)}`,
    `gallery/stream-ticket/p-zz/${sha(s.clip)}`,
    `gallery/stream-ticket/${PID}/${sha(s.clip).toUpperCase()}`,
  ]) {
    const x = await call(s.ctx, "GET", bad);
    assert.equal(x.status, 404, bad);
    assertNoAbsPath(x, s.repo.base);
  }
});

test("stream: 200 whole, 206 slice, suffix range, 416 past EOF, HEAD", async () => {
  const s = await scene();
  const url = s.rest((await s.ticketFor(s.clip)).json.url);
  const whole = await call(s.ctx, "GET", url);
  assert.equal(whole.status, 200);
  assert.ok(whole.body.equals(s.clip));
  assert.equal(whole.headers["Content-Type"], "video/mp4");
  assert.equal(whole.headers["Accept-Ranges"], "bytes");
  assert.equal(whole.headers["Content-Length"], 100);
  assert.equal(whole.headers["X-Content-Type-Options"], "nosniff");

  const part = await call(s.ctx, "GET", url, { range: "bytes=10-19" });
  assert.equal(part.status, 206);
  assert.equal(part.headers["Content-Range"], "bytes 10-19/100");
  assert.equal(part.headers["Content-Length"], 10);
  assert.ok(part.body.equals(s.clip.subarray(10, 20)));

  const open = await call(s.ctx, "GET", url, { range: "bytes=95-" });
  assert.equal(open.headers["Content-Range"], "bytes 95-99/100");
  assert.ok(open.body.equals(s.clip.subarray(95)));

  const suffix = await call(s.ctx, "GET", url, { range: "bytes=-4" });
  assert.equal(suffix.status, 206);
  assert.equal(suffix.headers["Content-Range"], "bytes 96-99/100");
  assert.ok(suffix.body.equals(s.clip.subarray(96)));

  const past = await call(s.ctx, "GET", url, { range: "bytes=100-" });
  assert.equal(past.status, 416);
  assert.equal(past.headers["Content-Range"], "bytes */100");
  assert.equal(past.body.length, 0);

  const head = await call(s.ctx, "HEAD", url);
  assert.equal(head.status, 200);
  assert.equal(head.headers["Content-Length"], 100);
  assert.equal(head.headers["Accept-Ranges"], "bytes");
  assert.equal(head.body.length, 0);
  const headPart = await call(s.ctx, "HEAD", url, { range: "bytes=0-9" });
  assert.deepEqual([headPart.status, headPart.body.length], [206, 0]);

  const wt = s.rest((await s.ticketFor(s.clip2)).json.url);
  const other = await call(s.ctx, "GET", wt, { range: "bytes=0-" });
  assert.equal(other.status, 206);
  assert.ok(other.body.equals(s.clip2), "the worktree version streams from its own checkout");
});

test("stream: expired, tampered, other-version and other-session tickets are 404", async () => {
  const s = await scene();
  const url = s.rest((await s.ticketFor(s.clip)).json.url);
  const later = { ...s.ctx, clock: () => T0 + TICKET_TTL_MS + 1 };
  const ticket = url.split("/").pop();
  const [payload, sig] = ticket.split(".");
  const flip = `${payload}.${sig[0] === "A" ? "B" : "A"}${sig.slice(1)}`;
  const nobody = mintTicket(TOKEN, PID, "c".repeat(64), T0);
  const otherSession = mintTicket("u".repeat(64), PID, sha(s.clip), T0);
  for (const [c, rest, label] of [
    [later, url, "expired"],
    [s.ctx, `gallery/stream/${flip}`, "tampered"],
    [s.ctx, `gallery/stream/${nobody}`, "a version no checkout holds"],
    [s.ctx, `gallery/stream/${otherSession}`, "minted under another session token"],
    [s.ctx, "gallery/stream/", "no ticket"],
    [s.ctx, `gallery/stream/${ticket}/x`, "extra segment"],
  ]) {
    const r = await call(c, "GET", rest);
    assert.equal(r.status, 404, label);
    assert.equal(r.body.includes(s.clip.subarray(0, 8)), false, label);
    assertNoAbsPath(r, s.repo.base);
  }
});

test("stream: ticket only — no token needed, the token itself never opens it, Host is exact", async () => {
  const s = await scene();
  const url = s.rest((await s.ticketFor(s.clip)).json.url);
  const bare = await call(s.ctx, "GET", url, { [TOKEN_HEADER]: undefined, origin: undefined });
  assert.equal(bare.status, 200, "a <video src> sends no token header");
  for (const rest of [`gallery/stream/${TOKEN}`, `gallery/stream/${TOKEN}.${TOKEN}`]) {
    const r = await call(s.ctx, "GET", rest);
    assert.equal(r.status, 404, rest);
  }
  const q = await call(s.ctx, "GET", `${url}?token=${TOKEN}`);
  assert.equal(q.status, 200, "a query string is ignored, never read as a credential");
  const host = await call(s.ctx, "GET", url, { host: "evil.example:4178" });
  assert.equal(host.status, 403);
  assert.equal(host.body.includes(s.clip.subarray(0, 8)), false);
  const post = await call(s.ctx, "POST", url);
  assert.equal(post.status, 404);
});

test("stream: census size/mtime mismatch re-hashes once; moved bytes are 409 CHANGED", async () => {
  const s = await scene();
  const url = s.rest((await s.ticketFor(s.clip2)).json.url);
  const abs = join(s.roots.w1, CLIP);
  utimesSync(abs, new Date(T0), new Date(T0));
  const same = await call(s.ctx, "GET", url, { range: "bytes=0-3" });
  assert.equal(same.status, 206, "mtime moved, bytes did not: still served");
  assert.ok(same.body.equals(s.clip2.subarray(0, 4)));
  put(s.roots.w1, CLIP, bytes(80, 9));
  const moved = await call(s.ctx, "GET", url, { range: "bytes=0-3" });
  assert.equal(moved.status, 409);
  assert.equal(moved.json.code, "CHANGED");
  assertNoAbsPath(moved, s.repo.base);
});
