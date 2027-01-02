// D2 (plan 2026-11-20 §7, §10): an MCP call empties the trash only through art_trash_empty's
// confirmed ask. The first call posts the server's own Yes/No question bound to the trash summary
// and removes nothing; a second call with that ask id empties only after a page Yes, within ten
// minutes, once, and only while the trash is the one the question showed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { deleteAsset, listTrash, planDelete } from "../art-delete.mjs";
import { project } from "../lib/art-delete-testkit.mjs";
import { invoke } from "./action-registry.mjs";
import { createChatStore } from "./chat-store.mjs";
import { createLinkHub } from "./link-hub.mjs";
import { createConfirmBindings } from "./trash-confirm.mjs";

function scene() {
  const p = project("w5g-trash-");
  deleteAsset(p.root, p.target, planDelete(p.target, p.sketch));
  const clock = { t: 5_000_000 };
  const now = () => clock.t;
  let store = null;
  const hub = createLinkHub({ now, onChange: () => store?.linksChanged() });
  store = createChatStore({ hub, hostLinkId: "lnk_host", now, files: null, isAlive: () => true });
  hub.register({ linkId: "lnk_a", pid: 100, client: "claude-code", channel: false });
  const deps = {
    studio: { repoRoot: p.root },
    chat: store,
    trashConfirm: createConfirmBindings(),
    now,
  };
  const ask = () => store.accept({ tabId: "t", text: "empty the trash please" }).chatId;
  const call = (chatId, extra = {}) =>
    invoke(
      "art_trash_empty",
      { workdir: p.root, ...extra },
      { via: "mcp", linkId: "lnk_a", chatId },
      { deps },
    ).then(
      (r) => r,
      (e) => ({ ok: false, code: e.code, error: e.message }),
    );
  return { p, clock, store, deps, ask, call };
}

test("without confirm_ask_id the server asks (count and size) and removes nothing", async () => {
  const s = scene();
  const r = await s.call(s.ask());
  assert.equal(r.ok, false);
  assert.equal(r.code, "CONFIRM_REQUIRED");
  assert.match(r.ask_id, /^ask_/);
  assert.equal(r.summary.count, 1);
  assert.match(r.question, /Empty the trash: 1 item, [\d.]+ (KB|MB|B)\? This cannot be undone\./);
  assert.equal(listTrash(s.p.root).entries.length, 1);
});

test("a page Yes empties once; the same ask again is CONFIRM_USED", async () => {
  const s = scene();
  const first = await s.call(s.ask());
  assert.equal((await s.call(undefined, { confirm_ask_id: first.ask_id })).code, "NOT_CONFIRMED");
  s.store.accept({ tabId: "t", text: "Yes", askId: first.ask_id });
  const ok = await s.call(undefined, { confirm_ask_id: first.ask_id });
  assert.equal(ok.ok, true, ok.code);
  assert.equal(ok.removed, 1);
  assert.equal(listTrash(s.p.root).entries.length, 0);
  assert.equal((await s.call(undefined, { confirm_ask_id: first.ask_id })).code, "CONFIRM_USED");
});

test("No, an expired ask, a changed trash or an ask this server did not bind remove nothing", async () => {
  const no = scene();
  const a = await no.call(no.ask());
  no.store.accept({ tabId: "t", text: "No", askId: a.ask_id });
  assert.equal((await no.call(undefined, { confirm_ask_id: a.ask_id })).code, "NOT_CONFIRMED");
  assert.equal(listTrash(no.p.root).entries.length, 1);

  const late = scene();
  const b = await late.call(late.ask());
  late.store.accept({ tabId: "t", text: "Yes", askId: b.ask_id });
  late.clock.t += 600_001;
  assert.equal((await late.call(undefined, { confirm_ask_id: b.ask_id })).code, "CONFIRM_EXPIRED");
  assert.equal(listTrash(late.p.root).entries.length, 1);

  const moved = scene();
  const c = await moved.call(moved.ask());
  deleteAsset(moved.p.root, moved.p.target, planDelete(moved.p.target, moved.p.hero), {
    confirmInBuild: true,
  });
  moved.store.accept({ tabId: "t", text: "Yes", askId: c.ask_id });
  assert.equal((await moved.call(undefined, { confirm_ask_id: c.ask_id })).code, "TRASH_CHANGED");
  assert.equal(listTrash(moved.p.root).entries.length, 2);

  const own = scene();
  const { askId } = own.store.ask("lnk_a", {
    chatId: own.ask(),
    question: "Empty?",
    options: ["Yes", "No"],
  });
  own.store.accept({ tabId: "t", text: "Yes", askId });
  assert.equal((await own.call(undefined, { confirm_ask_id: askId })).code, "NOT_CONFIRMED");
  assert.equal(listTrash(own.p.root).entries.length, 1);
});

test("art_trash_list reports the entries, total and warn flag", async () => {
  const s = scene();
  const r = await invoke("art_trash_list", {}, { via: "mcp" }, { deps: s.deps });
  assert.equal(r.entries.length, 1);
  assert.equal(typeof r.totalBytes, "number");
  assert.equal(r.warn, false);
});

test("pd_status names the trash size only above the warning size", async () => {
  const { pdTools } = await import("./pd-tools.mjs");
  const status = (t) =>
    pdTools({ getTrash: () => t })
      .find((x) => x.name === "pd_status")
      .handler();
  assert.equal(
    "trash" in status({ warn: false, totalBytes: 5, entries: [{}], warnBytes: 9 }),
    false,
  );
  const big = status({ warn: true, totalBytes: 3e9, entries: [{}, {}], warnBytes: 2e9 });
  assert.deepEqual(big.trash, { totalBytes: 3e9, items: 2, warnBytes: 2e9 });
  assert.equal("trash" in status(null), false);
});
