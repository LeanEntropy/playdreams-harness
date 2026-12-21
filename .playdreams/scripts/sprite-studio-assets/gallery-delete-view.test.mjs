// D3 (plan 2026-11-20 §7, §11): the Gallery's delete and trash panels. In-page only (never a
// native dialog): a plain panel for art outside the build, "<name> is in the build" with the presets
// and file:line usages and "Delete anyway" inside it; Cancel sends nothing; a write refused for want
// of an edit target opens the existing target picker; the trash notice shows only above the warn
// size and names it; Empty trash shows count and size and sends nothing on Cancel.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  deleteButton,
  deleteFlow,
  deletePanel,
  emptyFlow,
  emptyPanel,
  runDelete,
  runEmptyTrash,
  trashNotice,
  trashRefusal,
  usedInBlock,
} from "./gallery-delete-view.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SHA = "a".repeat(64);
const PID = `p-${"1".repeat(24)}`;
const USES = [
  { file: "scenes/title/title.tscn", line: 29, kind: "res" },
  { file: "scenes/ui/victory/victory_sparrow.tscn", line: 5, kind: "uid" },
];
const IN_GAME = { inGame: true, presets: ["Web", "Android", "iOS"], reason: "exported" };
const json = (status, body) => ({ ok: status < 400, status, json: async () => body });

test("the plain panel moves the asset to the trash; the in-build one lists presets and usages", () => {
  const plain = deletePanel({ name: "sketch.png", inGame: false, usages: [] });
  assert.match(plain, /Delete <b>sketch\.png<\/b>\? It moves to the trash\./);
  assert.match(plain, /data-dconfirm[^>]*>Delete</);
  assert.match(plain, /data-dcancel[^>]*>Cancel</);
  const built = deletePanel({
    name: "sparrow_fly_sheet.png",
    inGame: true,
    inGameDetail: IN_GAME,
    usages: USES,
  });
  assert.match(built, /<b>sparrow_fly_sheet\.png<\/b> is in the build/);
  assert.match(built, /Web, Android, iOS/);
  assert.match(built, /scenes\/title\/title\.tscn:29/);
  assert.match(built, /scenes\/ui\/victory\/victory_sparrow\.tscn:5/);
  assert.match(built, /data-dconfirm[^>]*>Delete anyway</);
  const evil = deletePanel({
    name: "<img src=x>",
    inGame: true,
    usages: [{ file: "<b>", line: 1 }],
  });
  assert.equal(evil.includes("<img src=x>"), false);
  assert.equal(evil.includes("<b><"), false);
});

test("the drawer's Delete names the version; none for a missing, changed or superseded file", () => {
  const rec = { artId: "a1", file: { path: "art/x.png", sha256: SHA } };
  assert.match(
    deleteButton(rec, { pathId: PID }),
    new RegExp(`data-delete="${PID}" data-sha="${SHA}"`),
  );
  for (const meta of [{ pathId: PID, missing: true }, { pathId: PID, changed: true }, {}])
    assert.equal(deleteButton(rec, meta), "", JSON.stringify(meta));
  assert.equal(deleteButton({ ...rec, supersededBy: "a2" }, { pathId: PID }), "");
  assert.match(usedInBlock(USES), /Used in[\s\S]*title\.tscn:29/);
  assert.match(usedInBlock([]), /Not referenced/);
  assert.equal(usedInBlock(undefined), "");
});

test("Delete posts the version once; the in-build confirm posts confirmInBuild", async () => {
  const posts = [];
  const post = async (b) => {
    posts.push(b);
    return { ok: true, trashId: "t-1", files: [] };
  };
  const out = await runDelete({ pathId: PID, sha256: SHA }, {}, { post });
  assert.equal(out.outcome, "deleted");
  await runDelete({ pathId: PID, sha256: SHA }, { confirmInBuild: true }, { post });
  assert.deepEqual(posts, [
    { pathId: PID, sha256: SHA },
    { pathId: PID, sha256: SHA, confirmInBuild: true },
  ]);
  const held = await runDelete(
    { pathId: PID, sha256: SHA },
    {},
    {
      post: async () => {
        throw Object.assign(new Error("in the build"), {
          code: "IN_BUILD_CONFIRM_REQUIRED",
          details: { inGame: true, inGameDetail: IN_GAME, usages: USES },
        });
      },
    },
  );
  assert.equal(held.outcome, "in-build");
  assert.deepEqual(held.usages, USES);
});

test("a 409 EDIT_TARGET_REQUIRED opens the existing target picker, then the delete goes through", async () => {
  const sent = [];
  const fetch = async (_url, init) => {
    sent.push(init.headers["X-PD-Edit-Target"] ?? null);
    return sent.length === 1
      ? json(409, { ok: false, code: "EDIT_TARGET_REQUIRED", error: "choose" })
      : json(200, { ok: true, trashId: "t-2", files: [] });
  };
  const picked = [];
  const editTarget = {
    current: () => undefined,
    ensure: async (p) => {
      picked.push(p);
      return "w-main";
    },
  };
  const out = await runDelete(
    { pathId: PID, sha256: SHA },
    {},
    { api: { fetch, editTarget, token: "t" } },
  );
  assert.equal(out.outcome, "deleted");
  assert.deepEqual(picked, ["gallery/delete"], "the picker opened once");
  assert.deepEqual(sent, [null, "w-main"]);
});

test("the trash notice shows only above the warn size and names it; Empty trash shows count and size", () => {
  assert.equal(trashNotice({ warn: false, totalBytes: 10, entries: [{}] }), "");
  const t = { warn: true, totalBytes: 2_500_000_000, count: 41, entries: [] };
  const note = trashNotice(t);
  assert.match(note, /2\.5 GB/);
  assert.match(note, /data-trash-empty/);
  const panel = emptyPanel({ count: 41, bytes: 2_500_000_000 });
  assert.match(panel, /41 items/);
  assert.match(panel, /2\.5 GB/);
  assert.match(panel, /This cannot be undone/);
  assert.match(panel, /data-tcancel/);
});

test("Empty trash posts confirm with the digest it showed; Cancel is a click that sends nothing", async () => {
  const posts = [];
  const post = async (b) => {
    posts.push(b);
    return { ok: true, removed: 2, bytes: 9 };
  };
  const r = await runEmptyTrash({ count: 2, bytes: 9, digest: "d".repeat(64) }, { post });
  assert.equal(r.removed, 2);
  assert.deepEqual(posts, [{ confirm: true, digest: "d".repeat(64) }]);
});

test("no page source calls the browser's confirm()", () => {
  for (const f of readdirSync(HERE).filter((n) => n.endsWith(".js"))) {
    const src = readFileSync(join(HERE, f), "utf8");
    assert.doesNotMatch(src, /(^|[^.\w$])confirm\(/m, f);
    assert.doesNotMatch(src, /window\.confirm|globalThis\.confirm/, f);
  }
});

test("Cancel on either panel closes it and sends nothing", async () => {
  const posts = [];
  const post = async (b) => {
    posts.push(b);
    return { ok: true };
  };
  const del = deleteFlow({ item: { pathId: PID, sha256: SHA, name: "x.png" }, meta: {}, post });
  assert.match(del.html(), /Delete <b>x\.png<\/b>/);
  assert.deepEqual(await del.click("cancel"), { outcome: "cancelled" });
  const empty = emptyFlow({ summary: { count: 1, bytes: 5, digest: "e".repeat(64) }, post });
  assert.match(empty.html(), /1 item, 5 B/);
  assert.deepEqual(await empty.click("cancel"), { outcome: "cancelled" });
  assert.deepEqual(posts, []);
  const built = deleteFlow({
    item: { pathId: PID, sha256: SHA, name: "s.png" },
    meta: { categories: { inGame: true }, inGameDetail: IN_GAME, usages: USES },
    post,
  });
  assert.match(built.html(), /is in the build/);
  await built.click("confirm");
  assert.deepEqual(posts, [{ pathId: PID, sha256: SHA, confirmInBuild: true }]);
});

test("the drawer carries Delete and the Used in list from the item route", async () => {
  const { renderDetail } = await import("./gallery-view.js");
  const rec = { artId: "a1", file: { path: "Game/art/s.png", kind: "image", sha256: SHA } };
  const html = renderDetail(rec, { pathId: PID, usages: USES });
  assert.match(html, /data-action="art_delete" data-delete=/);
  assert.match(html, /Used in[\s\S]*scenes\/title\/title\.tscn:29/);
});

test("Delete and Empty trash send the page key; a tab without it reads a refusal, not a broken panel", async () => {
  const seen = [];
  const refuse = {
    ok: false,
    code: "BAD_PAGE_KEY",
    error: "Open the Studio from Claude to delete",
  };
  const fetch = async (url, init) => {
    seen.push({ url, key: init.headers["x-pd-page-key"] });
    return init.headers["x-pd-page-key"]
      ? json(200, { ok: true, trashId: "t-3", files: [] })
      : json(403, refuse);
  };
  const api = { fetch, editTarget: { current: () => "w-main" }, token: "t" };
  const item = { pathId: PID, sha256: SHA, name: "s.png" };
  globalThis.SS_PAGE = { pageKey: "p".repeat(64) };
  try {
    assert.equal((await runDelete(item, {}, { api })).outcome, "deleted");
    await runEmptyTrash({ digest: SHA }, { api });
  } finally {
    delete globalThis.SS_PAGE;
  }
  assert.deepEqual(
    seen.map((s) => [s.url, s.key]),
    [
      ["/api/art-studio/gallery/delete", "p".repeat(64)],
      ["/api/art-studio/gallery/trash/empty", "p".repeat(64)],
    ],
  );
  // No page key (a tab not opened from Claude): the panels say what to do.
  const del = deleteFlow({ item, meta: {}, api });
  const out = await del.click("confirm");
  assert.equal(out.code, "BAD_PAGE_KEY");
  assert.match(del.html(), /role="alert">Open the Studio from Claude to delete\.</);
  assert.match(del.html(), /data-dconfirm/, "the panel still renders its buttons");
  const empty = await emptyFlow({ summary: { count: 1, bytes: 5, digest: SHA }, api }).click(
    "confirm",
  );
  assert.equal(empty.outcome, "refused");
  assert.equal(trashRefusal(empty), "Nothing was removed. Open the Studio from Claude to delete.");
  assert.match(trashRefusal({ code: "TRASH_CHANGED" }), /trash changed/);
});
