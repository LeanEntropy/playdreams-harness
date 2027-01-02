// The wiring test. Everything below Task 27 is a component; this file is where the system
// property "everything under the private prefixes is token-gated, except the shell bootstrap"
// either holds or does not.
//
// A 404 and a 403 look alike in a test and mean opposite things about security, so every
// near-miss below is walked through the REAL server twice — once with no token and once with a
// valid one — and BOTH answers are asserted. A refusal that does not change when a valid token
// is supplied is not a token gate, it is a coincidence, and a mutant that hardcodes 403 would
// survive a suite that only checked the first half.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { isAbsolute, join, resolve } from "node:path";
import { test } from "node:test";
import { createCompanionServer, spriteStudioContext } from "./companion-serve.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const STORE_DEPS = { exec: () => ({ status: 0 }) };

// `fetch` RESOLVES dot-segments in the URL before it opens a socket, so
// `fetch("/art-studio/assets/../../../etc/passwd")` puts `/etc/passwd` on the wire and a suite
// built on it would be testing a target the server never receives — a probe that lies in the
// implementation's favour. `http.request({ path })` sends the target verbatim, so the RAW form
// reaches the routing that claims to read raw forms.
function raw(port, path, { method = "GET", headers = {}, body } = {}) {
  return new Promise((res, rej) => {
    const req = httpRequest(
      { host: "127.0.0.1", port, method, path, headers: { host: `127.0.0.1:${port}`, ...headers } },
      (r) => {
        let text = "";
        r.setEncoding("utf8");
        r.on("data", (c) => {
          text += c;
        });
        r.on("end", () => res({ status: r.statusCode, headers: r.headers, text }));
      },
    );
    req.on("error", rej);
    req.end(body);
  });
}

function makeRepo(prefix) {
  const repo = makeTempDir(prefix);
  mkdirSync(join(repo, ".playdreams/var/jen/sprite-studio"), { recursive: true });
  mkdirSync(join(repo, "docs/companion"), { recursive: true });
  writeFileSync(join(repo, "docs/companion/index.html"), "<h1>companion</h1>");
  return repo;
}

// Start the real server with a real mount and hand back fetchers. The port is stamped back onto
// the context AFTER the bind, exactly as the startup block does: `checkRequest` and `handleShell`
// both refuse a context with no usable port, so a mount that never learns its port is BAD_CONFIG
// rather than open.
async function withServer(repo, { spriteStudio = undefined } = {}) {
  const ss =
    spriteStudio === undefined
      ? spriteStudioContext({ root: repo, port: 0, env: {}, storeDeps: STORE_DEPS })
      : spriteStudio;
  const server = createCompanionServer({ root: repo, spriteStudio: ss });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  if (ss) ss.port = port;
  const url = (p) => `http://127.0.0.1:${port}${p}`;
  const auth = ss ? { "X-Sprite-Studio-Token": ss.token } : {};
  return {
    ss,
    port,
    url,
    server,
    anon: (p, init) => fetch(url(p), init),
    authed: (p, init) => fetch(url(p), { ...init, headers: { ...auth, ...(init?.headers ?? {}) } }),
    // The raw pair, for targets whose exact spelling is the point.
    rawAnon: (p, init) => raw(port, p, init),
    rawAuthed: (p, init) =>
      raw(port, p, { ...init, headers: { ...auth, ...(init?.headers ?? {}) } }),
    close: () => server.close(),
  };
}

// A studio handler always stamps the shared security headers; the Companion's own static 403
// stamps none. That is how a refusal is attributed to the mount rather than to `safePath`.
const HEADER = (res, name) =>
  typeof res.headers.get === "function" ? res.headers.get(name) : res.headers[name];

function fromStudio(res) {
  return (
    HEADER(res, "x-content-type-options") === "nosniff" &&
    HEADER(res, "cache-control") === "no-store"
  );
}

test("spriteStudioContext initializes the store and mints a per-process token", () => {
  const repo = makeRepo("companion-ss-ctx-");
  const ctx = spriteStudioContext({ root: repo, port: 4178, env: {}, storeDeps: STORE_DEPS });
  assert.match(ctx.token, /^[0-9a-f]{64}$/);
  assert.equal(ctx.port, 4178);
  assert.ok(ctx.root.endsWith(join("jen", "sprite-studio")));
  // The absolute root is a security property, not a style choice: safeMessage's guarantee that
  // no rejection carries a filesystem path is weaker with a relative one, and `repoRoot: "."` is
  // the known unsafe caller shape. Both roots the handlers read must be absolute.
  assert.ok(isAbsolute(ctx.root), "store root is absolute");
  assert.ok(isAbsolute(ctx.repoRoot), "repo root is absolute");
  assert.equal(ctx.repoRoot, resolve(repo));
});

// The mount must stay absolute even when the CALLER is relative — the one shape Task 23's review
// named. Passing a relative root through unchanged is the defect, so it is pinned here.
test("spriteStudioContext absolutizes a relative root rather than passing it through", () => {
  const ctx = spriteStudioContext({ root: ".", port: 4178, env: {}, storeDeps: STORE_DEPS });
  assert.ok(isAbsolute(ctx.repoRoot), "a relative caller must not produce a relative repoRoot");
  assert.ok(isAbsolute(ctx.root), "a relative caller must not produce a relative store root");
});

test("spriteStudioContext refuses when the store is not gitignored", () => {
  const repo = makeRepo("companion-ss-notignored-");
  assert.throws(
    () =>
      spriteStudioContext({
        root: repo,
        port: 4178,
        env: {},
        storeDeps: { exec: () => ({ status: 1 }) },
      }),
    /STORE_NOT_IGNORED|not gitignored/,
  );
});

test("the server mounts the four Art Studio branches and leaves every other route alone", async () => {
  const repo = makeRepo("companion-ss-mount-");
  const s = await withServer(repo);
  try {
    // The ONE exemption: the bootstrap GET carries its token in a fragment, so it arrives with
    // no header and must still be served.
    assert.equal((await s.anon("/art-studio")).status, 200);
    // Images and Settings are declared shells now (their page modules exist), served the same way.
    assert.equal((await s.anon("/art-studio/images")).status, 200);
    assert.equal((await s.anon("/art-studio/settings")).status, 200);
    // The Image library route stays withdrawn (C2: its page module was never written, so the shell
    // would serve a 200 page whose <script> 404'd): an unclaimed shape under the private prefix,
    // refused anonymously by the token gate (403), the studio's own 404 with a token.
    assert.equal((await s.anon("/art-studio/library")).status, 403);
    assert.equal((await s.authed("/art-studio/library")).status, 404);
    assert.equal((await s.anon("/art-studio/assets/sprite-studio.css")).status, 200);

    const lib = await s.authed("/api/art-studio/library");
    assert.equal(lib.status, 200);
    assert.equal((await lib.json()).ok, true);
    assert.equal((await s.authed("/api/art-studio/images/backends")).status, 200);
    assert.equal((await s.anon("/api/art-studio/library")).status, 403, "no token, no API");
    assert.equal((await s.authed("/media/art-studio/goblin/reference/1.png")).status, 404);
    assert.equal((await s.anon("/media/art-studio/goblin/reference/1.png")).status, 403);

    // Every pre-existing route behaves exactly as before.
    const page = await s.anon("/docs/companion/index.html");
    assert.equal(page.status, 200);
    assert.match(await page.text(), /companion/);
    // The reply endpoint is write-guarded (companion-serve-write-guard.test.mjs): anonymous is
    // refused; the served page's Origin + Companion token reaches the handler as before.
    assert.equal((await s.anon("/api/reply", { method: "POST", body: "{not json" })).status, 403);
    const asPage = { Origin: s.url(""), "X-Companion-Token": s.server.companionToken };
    const bad = await s.anon("/api/reply", { method: "POST", body: "{not json", headers: asPage });
    assert.equal(bad.status, 400);
    const rootRes = await s.rawAnon("/");
    assert.equal(rootRes.status, 302, "the / redirect is untouched");
    assert.match(rootRes.headers.location, /index\.html$/);
  } finally {
    s.close();
  }
});

// THE BINDING OBLIGATION. `handleShell` returns false for these; nothing in Task 25 could prove
// where they land. Each is walked through the real server: anonymously it must be refused BY THE
// TOKEN GATE (403, studio headers), and with a valid token it must reach the studio's own 404 —
// never the project tree's static handler.
//
// WHICH handler refuses each is asserted too, not just that something did. The three refusers
// are distinguishable on the wire — `handleMedia` answers text/plain, the API routers and the
// mount's own terminus answer a JSON envelope with a machine code — and pinning it is what makes
// the media prefix guard a control the suite can kill: without the guard, `handleMedia` becomes
// the terminus for every unclaimed path and the envelope changes shape.
const TERMINUS = "terminus"; // the mount's own checkRequest, JSON envelope
const API = "api"; // handleApi / handleImageApi, JSON envelope
const MEDIA = "media"; // handleMedia, text/plain
const NEAR_MISSES = [
  ["/art-studio/", TERMINUS],
  ["/art-studio/images/", TERMINUS],
  ["/art-studio/library/", TERMINUS],
  ["/art-studio/nope", TERMINUS],
  ["/art-studio/assets", TERMINUS],
  ["/art-studio/assetsX/", TERMINUS],
  ["/art-studio/../sprite-studio/nope", TERMINUS],
  ["/SPRITE-STUDIO", TERMINUS],
  // The bare prefixes: neither router claims one without its trailing separator, so the terminus
  // is the only thing standing between them and the static handler.
  ["/api/art-studio", TERMINUS],
  ["/media/art-studio", TERMINUS],
  ["/api/art-studio/", API],
  ["/api/art-studio/nope", API],
  ["/media/art-studio/", MEDIA],
  ["/media/art-studio/nope", MEDIA],
  // The store is not a route at all — it is ordinary files under the repo root, which the
  // static handler would otherwise serve, session token included.
  ["/.playdreams/var/jen/sprite-studio/session-token", TERMINUS],
  ["/.playdreams/var/jen/sprite-studio/library.json", TERMINUS],
  // The encoded spellings that AIM at the store rather than merely looking odd: a doubly-encoded
  // separator, a traversal out of the shell's asset prefix and back down into the store, and the
  // 8.3 alias. Each normalises onto the same directory, and the deny is what makes the mount's
  // claim total rather than prefix-shaped.
  ["/.playdreams/var/jen/sprite-studio%2fsession-token", TERMINUS],
  ["/art-studio/assets/..%2f..%2f.playdreams/var/jen/sprite-studio/session-token", TERMINUS],
  ["/PLAYDR~1/var/jen/SPRITE~1/session-token", TERMINUS],
  // An underflowing `..`, which `normalizeTarget` refuses rather than guesses at. It is spelled
  // inside the shell's asset prefix, so it also pins that the exemption yields to the store rule.
  ["/art-studio/assets/../../../etc/passwd", TERMINUS],
];

test("every unclaimed shape under the private prefixes is refused by the token gate, not 404'd by the static handler", async () => {
  const repo = makeRepo("companion-ss-nearmiss-");
  // Plant a real file at a near-miss path AND at the store's token so a static fallback would
  // answer 200 and be unmistakable. Without this the test could pass because the file merely
  // does not exist, which proves nothing about who refused it.
  mkdirSync(join(repo, "sprite-studio"), { recursive: true });
  writeFileSync(join(repo, "sprite-studio/nope"), "LEAKED");
  const s = await withServer(repo);
  writeFileSync(join(s.ss.root, "session-token"), "LEAKED-TOKEN\n");
  try {
    for (const [path, refuser] of NEAR_MISSES) {
      const anon = await s.rawAnon(path);
      assert.equal(anon.status, 403, `${path} must be refused, got ${anon.status}`);
      assert.ok(fromStudio(anon), `${path} was refused by the static handler, not the gate`);
      assert.doesNotMatch(anon.text, /LEAKED/, `${path} leaked content`);

      const ct = anon.headers["content-type"] ?? "";
      if (refuser === MEDIA) {
        assert.ok(ct.startsWith("text/plain"), `${path} should be handleMedia's, got ${ct}`);
      } else {
        assert.ok(
          ct.startsWith("application/json"),
          `${path} should be a JSON envelope, got ${ct}`,
        );
        assert.equal(JSON.parse(anon.text).code, "BAD_TOKEN", `${path} must name the gate's code`);
      }

      // The same request WITH the token: the refusal must be token-CONDITIONED. A handler that
      // simply always answers 403 is not a gate, and this half is what kills that mutant.
      const ok = await s.rawAuthed(path);
      assert.equal(ok.status, 404, `${path} with a token must reach the studio's own 404`);
      // WHO answered matters on this half too: a static-handler 404 satisfies the status check and
      // means the opposite thing about who is in control.
      assert.ok(fromStudio(ok), `${path} with a token was answered by the static handler`);
      assert.doesNotMatch(ok.text, /LEAKED/, `${path} leaked content to a holder`);
    }
  } finally {
    s.close();
  }
});

// THE UNDER-CLAIM DIRECTION — the converse of the table above, and the half that depends on
// another module's invariant. A raw target spelled inside the shell's asset prefix whose
// NORMALISED form leaves the private space is deliberately not claimed, and the static handler
// serves it. That is safe ONLY because Task 26's totality invariant guarantees the normaliser that
// DECIDED it is not private and the `resolve` that FETCHES it name the same file. This test pins
// the consequence — same bytes as the normalised spelling — so a future weakening of that
// invariant fails HERE, in the file whose boundary it would reopen, and not only in the router's
// differential test.
test("an unclaimed target under the asset prefix serves exactly what its normalised spelling would", async () => {
  const repo = makeRepo("companion-ss-underclaim-");
  writeFileSync(join(repo, "canary.txt"), "CANARY-BODY");
  const s = await withServer(repo);
  try {
    const spelled = await s.rawAnon("/art-studio/assets/../../canary.txt");
    const plain = await s.rawAnon("/canary.txt");
    assert.equal(plain.status, 200, "the normalised spelling is an ordinary Companion file");
    assert.equal(spelled.status, plain.status, "the two spellings must not diverge in status");
    assert.equal(spelled.text, plain.text, "the two spellings must name the same bytes");
    assert.equal(spelled.text, "CANARY-BODY");
    // And it really is the Companion answering, not a studio handler that happened to 200.
    assert.ok(!fromStudio(spelled), "an unclaimed target belongs to the static handler");

    // The same shape aimed INTO the store is a different question and is claimed — it is a row in
    // NEAR_MISSES. Restated here so the two directions are readable side by side: the boundary is
    // "where does this target normalise to", never "how is it spelled".
    const intoStore = await s.rawAnon(
      "/art-studio/assets/../../.playdreams/var/jen/sprite-studio/session-token",
    );
    assert.equal(intoStore.status, 403);
    assert.ok(fromStudio(intoStore));
  } finally {
    s.close();
  }
});

test("a near-miss under the asset prefix is refused by the shell's allowlist, never by a filesystem read", async () => {
  const repo = makeRepo("companion-ss-asset-");
  const s = await withServer(repo);
  try {
    // Inside the shell's declared surface, so `handleShell` owns them; the URL is a lookup key,
    // never a path fragment, so both are allowlist misses rather than reads.
    for (const p of [
      "/art-studio/assets/",
      "/art-studio/assets/nope.css",
      "/art-studio/assets/companion.css/../studio.js",
    ]) {
      const res = await s.rawAnon(p);
      assert.equal(res.status, 404, p);
      assert.ok(fromStudio(res), `${p} must be answered by the shell, not the static handler`);
      assert.doesNotMatch(res.text, /root:|LEAKED|[0-9a-f]{64}/, `${p} served bytes`);
    }
  } finally {
    s.close();
  }
});

test("a write verb never reaches a shell, and a mutation with no Origin is refused", async () => {
  const repo = makeRepo("companion-ss-verbs-");
  const s = await withServer(repo);
  try {
    assert.equal((await s.anon("/art-studio", { method: "POST" })).status, 405);
    assert.equal((await s.anon("/art-studio", { method: "DELETE" })).status, 405);
    const noOrigin = await s.authed("/api/art-studio/character", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(noOrigin.status, 403, "a mutation with no Origin is not the app shell");
  } finally {
    s.close();
  }
});

test("a crash inside the boundary is a refusal, never the Companion's raw-message 500", async () => {
  const repo = makeRepo("companion-ss-crash-");
  const real = spriteStudioContext({ root: repo, port: 0, env: {}, storeDeps: STORE_DEPS });
  // A context whose every read throws, carrying a filesystem path in the message. The Companion's
  // own catch would end the response with that string verbatim; the mount must not let it get
  // there. Server-authored rather than attacker-reachable — the point is that the guarantee does
  // not rest on four other modules never throwing.
  const hostile = new Proxy(real, {
    get(_t, k) {
      if (k === "then") return undefined;
      throw new Error("C:\\secret\\path\\session-token exploded");
    },
  });
  const server = createCompanionServer({ root: repo, spriteStudio: hostile });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  try {
    const res = await raw(port, "/art-studio");
    assert.equal(res.status, 500);
    assert.doesNotMatch(
      res.text,
      /secret|session-token|exploded/,
      "the raw message reached the wire",
    );
    assert.match(res.text, /BAD_CONFIG/);
  } finally {
    server.close();
  }
});

test("without a spriteStudio context the routes 404 through the ordinary static handler", async () => {
  const repo = makeRepo("companion-ss-off-");
  const s = await withServer(repo, { spriteStudio: null });
  try {
    const res = await s.anon("/art-studio");
    assert.equal(res.status, 404);
    assert.ok(!fromStudio(res), "no studio handler ran");
    assert.equal((await s.anon("/api/art-studio/library")).status, 404);
    // The pre-existing surface is untouched when the mount is absent.
    assert.equal((await s.anon("/docs/companion/index.html")).status, 200);
  } finally {
    s.close();
  }
});
