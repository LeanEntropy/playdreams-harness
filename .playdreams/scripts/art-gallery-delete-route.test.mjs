// D2 (plan 2026-11-20 §7, §10): POST gallery/delete (target = the tab's X-PD-Edit-Target only) and
// art_delete (target = the MCP workdir) reach one delete request and answer the same codes: the
// edit target / workdir is required, an in-game asset needs its confirm (409 with the usages), a
// version in another checkout or a vanished target is refused, branch-only and studio-store files
// are refused by code, and a delete interrupted inside the route answers INTERRUPTED, asset whole.
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { deleteRequest } from "./art-gallery-delete-route.mjs";
import { appendEvent } from "./art-registry.mjs";
import { faultyFs, nth, put, slash } from "./lib/art-delete-testkit.mjs";
import { call } from "./lib/art-gallery-testkit.mjs";
import { importScene, pid, sha } from "./lib/art-import-testkit.mjs";
import { invoke } from "./playdreams-mcp/action-registry.mjs";
import { PAGE_KEY_HEADER } from "./playdreams-mcp/approvals.mjs";

const HDR = "x-pd-edit-target";
const SPRITE = "Game/art/s.png";

async function scene() {
  const s = await importScene("w5g-del-");
  const ctx = { ...s.ctxFor(s.home), writeRootOpts: { runGit: s.runGit } };
  put(s.home, "Game/project.godot", "config_version=5\n");
  const bytes = Buffer.from("sprite-bytes");
  put(s.home, SPRITE, bytes);
  put(s.home, "Game/scenes/m.tscn", '[gd_scene]\n\n[ext_resource path="res://art/s.png"]\n');
  appendEvent(s.home, {
    type: "observed",
    file: { path: SPRITE, sha256: sha(bytes), kind: "image" },
  });
  const deps = { studio: { repoRoot: s.home }, writeRootOpts: { runGit: s.runGit } };
  return { s, ctx, deps, sprite: { rel: SPRITE, sha256: sha(bytes) } };
}
const mcp = (deps, args) =>
  invoke("art_delete", args, { via: "mcp" }, { deps }).then(
    (r) => r, // a delete refusal is returned with its code
    (e) => ({ ok: false, code: e.code, status: e.status }), // a write-target refusal is thrown
  );

test("POST gallery/delete: no edit target is 409; with one it trashes from that checkout only", async () => {
  const { s, ctx } = await scene();
  const body = { pathId: pid("art/hero.png"), sha256: sha(s.b.H1) };
  const none = await call(ctx, "POST", "gallery/delete", {}, body);
  assert.equal(none.status, 409);
  assert.equal(none.json.code, "EDIT_TARGET_REQUIRED");
  assert.ok(existsSync(join(s.home, "art/hero.png")));
  const ok = await call(ctx, "POST", "gallery/delete", { [HDR]: "w-main" }, body);
  assert.equal(ok.status, 200, ok.body);
  assert.match(ok.json.trashId, /^t-/);
  assert.deepEqual(
    ok.json.files.map((f) => f.rel),
    ["art/hero.png", "art/hero.png.import"],
  );
  assert.equal(existsSync(join(s.home, "art/hero.png")), false);
  assert.deepEqual(readFileSync(join(s.root("w1"), "art/hero.png")), s.b.H2, "w1 untouched");
  assert.equal(JSON.stringify(ok.json).includes(slash(s.home)), false, "no filesystem path");
});

test("a version only in another checkout is NOT_IN_TARGET on both surfaces; a gone target is refused", async () => {
  const { s, ctx, deps } = await scene();
  const page = await call(
    ctx,
    "POST",
    "gallery/delete",
    { [HDR]: "w-main" },
    { pathId: pid("art/new.png"), sha256: sha(s.b.N) },
  );
  assert.equal(page.status, 409);
  assert.equal(page.json.code, "NOT_IN_TARGET");
  const tool = await mcp(deps, { path: "art/new.png", sha256: sha(s.b.N), workdir: s.home });
  assert.equal(tool.code, "NOT_IN_TARGET");
  assert.deepEqual(readFileSync(join(s.root("w1"), "art/new.png")), s.b.N);
  const w2 = s.target("w2").checkoutId;
  rmSync(s.root("w2"), { recursive: true, force: true });
  const gone = await call(
    ctx,
    "POST",
    "gallery/delete",
    { [HDR]: w2 },
    { pathId: pid("art/hero.png"), sha256: sha(s.b.H2) },
  );
  assert.notEqual(gone.status, 200);
  assert.match(gone.json.code, /WORKDIR_UNKNOWN|EDIT_TARGET_REQUIRED/);
  const goneTool = await mcp(deps, {
    path: "art/hero.png",
    sha256: sha(s.b.H2),
    workdir: s.root("w2"),
  });
  assert.equal(goneTool.code, "WORKDIR_UNKNOWN");
  assert.ok(existsSync(join(s.home, "art/hero.png")));
});

test("art_delete needs workdir; in game it returns the usages until confirm_in_build", async () => {
  const { s, ctx, deps, sprite } = await scene();
  const args = { path: sprite.rel, sha256: sprite.sha256 };
  assert.equal((await mcp(deps, args)).code, "WORKDIR_REQUIRED");
  const held = await mcp(deps, { ...args, workdir: s.home });
  assert.equal(held.code, "IN_BUILD_CONFIRM_REQUIRED");
  assert.equal(held.inGame, true);
  assert.deepEqual(
    held.usages.map((u) => `${u.file}:${u.line}`),
    ["Game/scenes/m.tscn:3"],
  );
  assert.ok(existsSync(join(s.home, SPRITE)));
  const page = await call(
    ctx,
    "POST",
    "gallery/delete",
    { [HDR]: "w-main" },
    { pathId: pid(SPRITE), sha256: sprite.sha256 },
  );
  assert.equal(page.status, 409);
  assert.equal(page.json.code, "IN_BUILD_CONFIRM_REQUIRED");
  assert.equal(page.json.inGame, true);
  assert.deepEqual(
    page.json.usages.map((u) => `${u.file}:${u.line}`),
    ["Game/scenes/m.tscn:3"],
  );
  const done = await mcp(deps, { ...args, workdir: s.home, confirm_in_build: true });
  assert.equal(done.ok, true, done.code);
  assert.match(done.trashId, /^t-/);
  assert.equal(existsSync(join(s.home, SPRITE)), false);
  assert.ok(existsSync(join(s.home, "Game/scenes/m.tscn")), "authored files stay");
});

test("branch-only and studio-store files are refused by code; nothing moves", async () => {
  const { s, deps } = await scene();
  const store = ".playdreams/var/jen/sprite-studio/c/t.png";
  put(s.home, store, "take");
  const r = await mcp(deps, { path: store, sha256: sha("take"), workdir: s.home });
  assert.equal(r.code, "STORE_OWNED");
  assert.ok(existsSync(join(s.home, store)));
  const view = {
    index: {
      assets: {
        "art/b.png": {
          path: "art/b.png",
          current: null,
          versions: [{ branchOnly: true, gitId: "a".repeat(40) }],
          deletedIn: [],
        },
      },
    },
  };
  const target = s.target("main");
  assert.throws(
    () => deleteRequest(s.home, target, { rel: "art/b.png", sha256: "b".repeat(64) }, { view }),
    { code: "BRANCH_ONLY" },
  );
});

test("a delete interrupted inside the route answers INTERRUPTED and the asset is whole", async () => {
  const { s, ctx } = await scene();
  const crash = nth(1, (op, a) => op === "renameSync" && slash(a[1]).includes("/files/"));
  const fsLike = faultyFs({ crash, transient: true });
  const body = { pathId: pid("art/hero.png"), sha256: sha(s.b.H1) };
  const r = await call(
    { ...ctx, deleteFs: fsLike },
    "POST",
    "gallery/delete",
    { [HDR]: "w-main" },
    body,
  );
  assert.equal(r.status, 409);
  assert.equal(r.json.code, "INTERRUPTED");
  assert.deepEqual(readFileSync(join(s.home, "art/hero.png")), s.b.H1);
  assert.ok(existsSync(join(s.home, "art/hero.png.import")));
});

// D3: the page's trash summary and Empty trash (page-only routes), and the drawer's "Used in".
test("GET gallery/trash sums the trash; POST gallery/trash/empty needs confirm and the shown digest", async () => {
  const { s, ctx } = await scene();
  const body = { pathId: pid("art/hero.png"), sha256: sha(s.b.H1) };
  assert.equal((await call(ctx, "POST", "gallery/delete", { [HDR]: "w-main" }, body)).status, 200);
  const t = await call(ctx, "GET", "gallery/trash");
  assert.equal(t.status, 200);
  assert.equal(t.json.count, 1);
  assert.ok(t.json.totalBytes > 0);
  assert.equal(t.json.warn, false);
  assert.match(t.json.digest, /^[0-9a-f]{64}$/);
  const bare = await call(ctx, "POST", "gallery/trash/empty", {}, {});
  assert.equal(bare.json.code, "CONFIRM_REQUIRED");
  const stale = await call(
    ctx,
    "POST",
    "gallery/trash/empty",
    {},
    { confirm: true, digest: "0".repeat(64) },
  );
  assert.equal(stale.json.code, "TRASH_CHANGED");
  assert.equal((await call(ctx, "GET", "gallery/trash")).json.count, 1);
  const ok = await call(
    ctx,
    "POST",
    "gallery/trash/empty",
    {},
    { confirm: true, digest: t.json.digest },
  );
  assert.equal(ok.status, 200, ok.body);
  assert.equal(ok.json.removed, 1);
  assert.equal((await call(ctx, "GET", "gallery/trash")).json.count, 0);
});

test("POST gallery/delete and trash/empty need the page key: the session token alone is 403", async () => {
  const { s, ctx } = await scene();
  const body = { pathId: pid("art/hero.png"), sha256: sha(s.b.H1) };
  const keyless = [
    { [PAGE_KEY_HEADER]: undefined }, // no key
    { [PAGE_KEY_HEADER]: "x".repeat(64) }, // a wrong key
  ];
  const noKeyHost = { ...ctx, pageKey: undefined }; // a host that never minted one
  const refusals = [];
  for (const h of keyless) {
    refusals.push(await call(ctx, "POST", "gallery/delete", { [HDR]: "w-main", ...h }, body));
    refusals.push(
      await call(ctx, "POST", "gallery/trash/empty", h, { confirm: true, digest: "0".repeat(64) }),
    );
  }
  refusals.push(await call(noKeyHost, "POST", "gallery/delete", { [HDR]: "w-main" }, body));
  for (const r of refusals) {
    assert.equal(r.status, 403, r.body);
    assert.equal(r.json.code, "BAD_PAGE_KEY");
    assert.equal(r.json.error, "Open the Studio from Claude to delete");
  }
  assert.ok(existsSync(join(s.home, "art/hero.png")), "nothing deleted");
  assert.equal((await call(ctx, "GET", "gallery/trash")).json.count, 0, "GET needs no key");
  const ok = await call(ctx, "POST", "gallery/delete", { [HDR]: "w-main" }, body); // the right key
  assert.equal(ok.status, 200, ok.body);
  const t = await call(ctx, "GET", "gallery/trash");
  const empty = { confirm: true, digest: t.json.digest };
  assert.equal((await call(ctx, "POST", "gallery/trash/empty", {}, empty)).status, 200);
});

test("the item route lists where an asset is used (file:line)", async () => {
  const { s, ctx, sprite } = await scene();
  const list = await call(ctx, "GET", "gallery?kind=image");
  const it = list.json.items.find((x) => x.path === sprite.rel);
  const item = await call(ctx, "GET", `gallery/item/${it.artId}`);
  assert.deepEqual(
    item.json.usages.map((u) => `${u.file}:${u.line}`),
    ["Game/scenes/m.tscn:3"],
  );
  void s;
});
