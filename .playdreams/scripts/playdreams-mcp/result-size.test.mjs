// Result sizes of the playdreams MCP list, show and write tools (plan R8.1), over fixture stores:
// 500 generated art records plus the largest record and the largest set (200 members), 50 trash
// entries, 200 chat messages (the last 20 at the reply cap) and a full studio page state. Bytes are
// what the tool registry sends: JSON.stringify of the result (tool-registry.mjs toResult).
//
// Measured with: node --test .playdreams/scripts/playdreams-mcp/result-size.test.mjs
// (prints the table as test diagnostics; Windows 11, Node 24, 2026-12-04). Measured result bytes:
//   tool                          call                       default   opt-in
//   art_list                      {} (50 rows)                 33653     7877  page {}
//   art_list                      { limit: 100 }               62975     7877  page { limit: 100 }
//   art_trash_list                {} (50 entries)              32037     7763  page {}
//   studio_settings_set           folders add                  16546       42  detail "receipt"
//   chat_read                     200 messages (20 returned)    4465        -  (under budget)
//   studio_state                  full page state               7175        -  (under budget)
//   art_delete 173, art_trash_restore 164, art_register 61               -  (already receipts)
//   show (no hard budget): art_show largest 13477, set 29371, by path 1262; art_lineage largest
//   14830; studio_settings_get 16253; art_trash_list { trash_id } 646 (one entry).
// So art_list and art_trash_list take `page` and studio_settings_set takes `detail` (result-compact.mjs).
// Not measured here (each needs a provider, a take store, a sprite workspace or a second checkout):
// art_generate_image / _take, art_retake, art_reclean, art_cancel, art_approve_take / _clean,
// art_build_sheet, art_save_selection, art_export, art_import_version, studio_sprite_* writes, the
// art_test_* verdicts and the studio_* page drivers. Their results are already small receipts by
// construction ({ path, rev, changed }, a job id, a verdict, an ack); none lists rows.
import assert from "node:assert/strict";
import { before, test } from "node:test";
import { invoke } from "./action-registry.mjs";
import { FOLDERS_KEY } from "./actions-studio-settings.mjs";
import { PAGE_BYTES } from "./result-compact.mjs";
import { artFixture, chatFixture, studioStateFixture } from "./result-size-testkit.mjs";
import { STUDIO_CORE_ACTIONS } from "./studio-tools.mjs";

const bytes = (v) => Buffer.byteLength(JSON.stringify(v));
// Ceilings from the measurement above, about 10% over: a default that grows past one is a
// regression to look at, never a reason to cap it (defaults stay complete).
const CEILING = {
  "art_list {}": 37_000,
  "art_list { limit: 100 }": 69_300,
  "art_trash_list {}": 35_300,
  "studio_settings_set folders": 18_000,
  "chat_read {}": 5_000,
  "studio_state full": 7_900,
  art_delete: 220,
  art_trash_restore: 220,
  art_register: 220,
};
// Opt-in modes: the rows hold the page budget; the envelope (total, scan, nextOffset) adds little.
const ENVELOPE = 600;

let fx;
let deps;
const sizes = {};
const run = (name, args) => invoke(name, args, { via: "mcp" }, { deps });
const measure = async (label, name, args) => {
  const r = await run(name, args);
  sizes[label] = bytes(r);
  return r;
};

before(async () => {
  fx = artFixture();
  deps = { studio: fx.studio };
  for (let i = 0; i < 50; i++) {
    const path = `Game/art/d${i % 20}/asset-${i}.png`;
    const sha256 = (await run("art_show", { path })).untrusted.versions[0].sha256;
    const args = { path, sha256, workdir: fx.root, confirm_in_build: true };
    await measure("art_delete", "art_delete", args);
  }
});

test("R8.1: every measured tool's result size, with ceilings on lists and writes", async (t) => {
  await measure("art_list {}", "art_list", {});
  await measure("art_list { limit: 100 }", "art_list", { limit: 100 });
  await measure("art_list page {}", "art_list", { page: {} });
  await measure("art_list page { limit: 100 }", "art_list", { page: { limit: 100 } });
  const trash = await measure("art_trash_list {}", "art_trash_list", {});
  await measure("art_trash_list page {}", "art_trash_list", { page: {} });
  const trash_id = trash.entries[0].trashId;
  await measure("art_trash_list { trash_id }", "art_trash_list", { trash_id });
  await measure("art_show largest", "art_show", { artId: fx.largestId });
  await measure("art_show set", "art_show", { artId: fx.setId });
  await measure("art_show by path", "art_show", { path: fx.largestPath });
  await measure("art_lineage largest", "art_lineage", { artId: fx.largestId });
  await measure("studio_settings_get", "studio_settings_get", {});
  const add = (dir) => ({ changes: [{ key: FOLDERS_KEY, add: [dir] }] });
  await measure("studio_settings_set folders", "studio_settings_set", add("tmp-a"));
  await measure("studio_settings_set receipt", "studio_settings_set", {
    ...add("tmp-b"),
    detail: "receipt",
  });
  await measure("art_trash_restore", "art_trash_restore", { trash_id, workdir: fx.root });
  await measure("art_register", "art_register", {
    path: "Game/art/d1/asset-61.png",
    workdir: fx.root,
  });
  sizes["chat_read {}"] = bytes(await chatFixture().read());
  const state = STUDIO_CORE_ACTIONS.find((a) => a.name === "studio_state");
  sizes["studio_state full"] = bytes(
    await state.handler({}, { hub: studioStateFixture(fx.artIds) }),
  );

  for (const [k, v] of Object.entries(sizes)) t.diagnostic(`${k.padEnd(32)} ${v}`);
  for (const [k, max] of Object.entries(CEILING))
    assert.ok(sizes[k] <= max, `${k}: ${sizes[k]} bytes is over its ceiling ${max}`);
  for (const k of ["art_list page {}", "art_list page { limit: 100 }", "art_trash_list page {}"])
    assert.ok(sizes[k] <= PAGE_BYTES + ENVELOPE, `${k}: ${sizes[k]} bytes`);
  assert.ok(sizes["studio_settings_set receipt"] < 100, "a receipt is a receipt");
  // The oversized defaults really are over the page budget (what qualified them for a compact mode).
  for (const k of ["art_list {}", "art_trash_list {}", "studio_settings_set folders"])
    assert.ok(sizes[k] > PAGE_BYTES, `${k} is no longer oversized: ${sizes[k]}`);
});
