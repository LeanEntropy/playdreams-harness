// The two things a rejection must never carry — a filesystem path and the session token — and
// the proof that no route in this module is exempt from the security gate.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ctxFor, NOW, request, res, TOKEN } from "./lib/sprite-studio-api-testkit.mjs";
import { handleApi, safeMessage } from "./sprite-studio-api.mjs";
import { TOKEN_HEADER } from "./sprite-studio-auth.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";

// ---------------------------------------------------------------- leaks

test("safeMessage never returns a filesystem path or the session token", () => {
  assert.ok(
    !safeMessage("PATH_ESCAPE", "C:\\store\\x resolves outside C:\\store").includes("C:\\"),
  );
  const opts = { root: "C:\\store", token: TOKEN };
  assert.ok(
    !safeMessage("BAD_IMAGE", "ENOENT: open 'C:\\store\\tmp\\a.part'", opts).includes("C:"),
  );
  assert.ok(
    !safeMessage("BAD_IMAGE", "failed at /var/lib/store/tmp/a.part", opts).includes("/var"),
  );
  assert.ok(!safeMessage("BAD_FIELD", `token ${TOKEN} rejected`, opts).includes(TOKEN));
  // A message with no path and no secret survives intact — scrubbing must not eat the reason.
  assert.equal(
    safeMessage("BAD_FIELD", 'field "x" is not patchable', opts),
    'field "x" is not patchable',
  );
  assert.equal(
    safeMessage("BAD_CONTENT_TYPE", "Content-Type must be application/json", opts),
    "Content-Type must be application/json",
  );
});

test("safeMessage scrubs a RELATIVE path, whatever the caller's root looks like", () => {
  // storeRoot() is `join(repoRoot, STORE_REL)` with no resolve(), so a ctx built from a relative
  // repoRoot carries a relative ctx.root — and then the exact-root rule cannot fire on an
  // absolute-looking message, nor the absolute-path rule on a relative one. "A rejection never
  // carries a path" must be a property of THIS module, not of the argument its caller chose.
  // The reachable producer is sprite-studio-fs.mjs's NOT_FOUND, `cannot read JSON at ${path}`.
  for (const root of [
    ".playdreams/var/jen/sprite-studio",
    "C:\\repo\\.playdreams\\var\\jen\\sprite-studio",
  ]) {
    const opts = { root, token: TOKEN };
    for (const message of [
      "cannot read JSON at .playdreams/var/jen/sprite-studio/characters/x.json",
      "cannot read JSON at .playdreams\\var\\jen\\sprite-studio\\characters\\x.json",
      "cannot read JSON at characters\\goblin.json",
      "cannot read JSON at goblin/sprite-set.json",
      "cannot read JSON at tmp\\abc.part",
      "cannot read JSON at ledger/events.jsonl",
      "path is ..\\..\\etc\\passwd",
      "path is ../../etc/passwd",
    ]) {
      const out = safeMessage("NOT_FOUND", message, opts);
      assert.ok(!out.includes("/"), `${root} :: ${message} -> ${out}`);
      assert.ok(!out.includes("\\"), `${root} :: ${message} -> ${out}`);
    }
    // An absolute message still scrubs even when the ROOT it was built from is relative.
    assert.ok(
      !safeMessage("NOT_FOUND", `cannot read JSON at ${process.cwd()}/x/y.json`, opts).includes(
        "/",
      ),
    );
  }
});

test("scrubbing a relative path does not eat a message that merely contains a slash", () => {
  const opts = { root: ".playdreams/var/jen/sprite-studio", token: TOKEN };
  for (const message of [
    "Content-Type must be application/json",
    "only image/png and image/jpeg are accepted",
    "Origin must be exactly http://127.0.0.1:4178 or http://localhost:4178",
    "characterId must match ^[a-z][a-z0-9-]{0,62}$ — got 7",
    "kind must be one of character | effect | prop",
    "at most 60 uploads per hour (SPRITE_STUDIO_MAX_UPLOADS_PER_HOUR)",
  ])
    assert.equal(safeMessage("BAD_FIELD", message, opts), message);
});

test("a StoreError carrying a path reaches the wire scrubbed", async () => {
  const ctx = {
    ...ctxFor("ss-neg-leak-"),
    deps: {
      createCharacter: () => {
        throw new StoreError("PATH_ESCAPE", "C:\\secret\\store resolves outside C:\\other");
      },
    },
  };
  const r = res();
  await handleApi(
    request("POST", "/api/art-studio/library", {
      id: "orc",
      displayName: "Orc",
      kind: "character",
    }),
    r,
    ctx,
  );
  assert.equal(r.statusCode, 403);
  assert.equal(r.json().code, "PATH_ESCAPE");
  assert.ok(!r.body.includes("secret"), r.body);
});

test("an unexpected internal error never puts its own message on the wire", async () => {
  const ctx = {
    ...ctxFor("ss-neg-internal-"),
    deps: {
      createCharacter: () => {
        throw new TypeError("Cannot read properties of null (reading 'x') at C:\\store\\a.mjs");
      },
    },
  };
  const r = res();
  await handleApi(
    request("POST", "/api/art-studio/library", {
      id: "orc",
      displayName: "Orc",
      kind: "character",
    }),
    r,
    ctx,
  );
  assert.equal(r.statusCode, 500);
  assert.equal(r.json().code, "INTERNAL");
  assert.ok(!r.body.includes("C:\\store"), r.body);
  assert.ok(!r.body.includes("Cannot read properties"), r.body);
});

test("no rejection body ever contains the session token", async () => {
  const ctx = ctxFor("ss-neg-token-leak-");
  const bad = request("GET", "/api/art-studio/library");
  bad.headers[TOKEN_HEADER] = `${TOKEN}-wrong`;
  const r = res();
  await handleApi(bad, r, ctx);
  assert.equal(r.statusCode, 403);
  assert.ok(!r.body.includes(TOKEN), r.body);
  assert.ok(!r.body.includes(ctx.root), r.body);
});

// ---------------------------------------------------------------- the gate itself

test("every route reaches the security gate — no exemption exists in this module", async () => {
  const ctx = ctxFor("ss-neg-gate-");
  // A wrong Host is a rebinding attempt; it must be refused on EVERY path, including the ones
  // that would otherwise 404, so no route can be reached without the gate having run.
  for (const path of [
    "/api/art-studio/library",
    "/api/art-studio/character/goblin",
    "/api/art-studio/character/goblin/references",
    "/api/art-studio/character/goblin/reference",
    "/api/art-studio/character/goblin/reference/primary",
    "/api/art-studio/character/goblin/action",
    "/api/art-studio/nope",
    "/api/art-studio/",
  ]) {
    const r = res();
    const req = request("GET", path);
    req.headers.host = "evil.example.com";
    assert.equal(await handleApi(req, r, ctx), true, path);
    assert.equal(r.statusCode, 403, path);
    assert.equal(r.json().code, "BAD_HOST");
  }
});

test("a mutation with no Origin header is refused", async () => {
  const ctx = ctxFor("ss-neg-origin-", false);
  const r = res();
  const req = request("POST", "/api/art-studio/library", {
    id: "orc",
    displayName: "Orc",
    kind: "character",
  });
  delete req.headers.origin;
  await handleApi(req, r, ctx);
  assert.equal(r.statusCode, 403);
  assert.equal(r.json().code, "BAD_ORIGIN");
});

test("a misconfigured context denies rather than throwing", async () => {
  const r = res();
  await handleApi(request("GET", "/api/art-studio/library"), r, {
    root: ".",
    port: "not-a-port",
    token: TOKEN,
    now: NOW,
  });
  assert.equal(r.statusCode, 500);
  assert.equal(r.json().code, "BAD_CONFIG");
});

test("an absent or null ctx denies rather than throwing past the caller", async () => {
  for (const ctx of [null, undefined, {}]) {
    const r = res();
    assert.equal(await handleApi(request("GET", "/api/art-studio/library"), r, ctx), true);
    assert.equal(r.statusCode, 500);
    assert.equal(r.json().code, "BAD_CONFIG");
  }
});
