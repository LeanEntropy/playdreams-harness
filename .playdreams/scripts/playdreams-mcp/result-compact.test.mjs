// Opt-in compact results (plan R8.2): today's call shapes are untouched, a page holds its byte
// budget, an over-budget row is a stub its show call loads, paging returns every row once, and a
// receipt's id loads the full record.
import assert from "node:assert/strict";
import { before, test } from "node:test";
import { ACTIONS, invoke, toolsFor } from "./action-registry.mjs";
import { applyDefaults } from "./action-schema.mjs";
import { FOLDERS_KEY } from "./actions-studio-settings.mjs";
import { budgetRows, compactProps, PAGE_BYTES, split } from "./result-compact.mjs";
import { artFixture } from "./result-size-testkit.mjs";

const bytes = (v) => Buffer.byteLength(JSON.stringify(v));
let fx;
let deps;
// extra deps: pageBytes, the page budget's test seam (result-compact.mjs split).
const run = (name, args, extra = {}) =>
  invoke(name, args, { via: "mcp" }, { deps: { ...deps, ...extra } });
// scan is the background refresh's progress at call time: it may differ between any two reads.
const stable = (r) => JSON.stringify({ ...r, scan: r.scan === undefined ? undefined : "-" });
const direct = (name, args) => {
  const e = ACTIONS.find((a) => a.name === name);
  return e.handler(applyDefaults(e.schema, args), deps, {});
};

before(async () => {
  fx = artFixture({ records: 120 });
  deps = { studio: fx.studio };
  for (let i = 0; i < 12; i++) {
    const path = `Game/art/d${i % 20}/asset-${i}.png`;
    const sha256 = (await run("art_show", { path })).untrusted.versions[0].sha256;
    await run("art_delete", { path, sha256, workdir: fx.root, confirm_in_build: true });
  }
});

test("every existing call shape returns today's result, byte for byte", async () => {
  const shapes = [{}, { limit: 100 }, { offset: 40, limit: 7 }, { origin: "generated" }];
  for (const args of shapes.concat([{ text: "largest" }, { kind: "set" }]))
    assert.equal(stable(await run("art_list", args)), stable(direct("art_list", args)));
  assert.equal(
    JSON.stringify(await run("art_trash_list", {})),
    JSON.stringify(direct("art_trash_list", {})),
  );
  const full = await run("studio_settings_set", { changes: [{ key: FOLDERS_KEY, add: ["x1"] }] });
  assert.equal(full.ok, true);
  assert.ok(full.settings, "the full answer still carries the Settings view");
});

test("the MCP tools list page / detail only on the compact tools, never as required", () => {
  const tools = toolsFor({ forward: async () => ({}) });
  for (const t of tools) {
    const e = ACTIONS.find((a) => a.name === t.name);
    const extra = Object.keys(t.inputSchema.properties).filter((k) => !e.schema.properties?.[k]);
    const compact = extra.filter((k) => k === "page" || k === "detail");
    assert.deepEqual(compact, Object.keys(compactProps(t.name)), t.name);
    for (const k of compact) assert.ok(!(t.inputSchema.required ?? []).includes(k), t.name);
  }
  assert.deepEqual(Object.keys(compactProps("art_list")), ["page"]);
  assert.deepEqual(Object.keys(compactProps("art_trash_list")), ["page"]);
  assert.deepEqual(Object.keys(compactProps("studio_settings_set")), ["detail"]);
});

test("the byte budget holds on the largest record; the over-budget row is a stub art_show loads", async () => {
  const page = await run("art_list", { page: { offset: 0, limit: 10 } }, { pageBytes: 1024 });
  const rows = page.untrusted.items;
  assert.ok(bytes(rows) <= 1024, `rows are ${bytes(rows)} bytes`);
  const stub = rows.find((r) => r.oversized);
  assert.ok(stub, "the largest record comes back as a stub");
  assert.deepEqual(Object.keys(stub).sort(), ["bytes", "id", "oversized"]);
  assert.ok(stub.bytes > 1024);
  const shown = await run("art_show", { artId: stub.id });
  assert.equal(shown.untrusted.record.artId, stub.id);
  assert.equal(shown.untrusted.record.label.length, 2000, "loaded in full");
});

test("art_list paging returns every row once, each page under the default budget", async () => {
  const want = [];
  for (let offset = 0; ; offset += 100) {
    const r = await run("art_list", { offset, limit: 100 });
    want.push(...r.untrusted.items.map((i) => i.artId));
    if (offset + 100 >= r.total) break;
  }
  const got = [];
  let next = 0;
  for (let n = 0; n < 200; n++) {
    const p = await run("art_list", { page: { offset: next, limit: 100 } });
    assert.ok(bytes(p.untrusted.items) <= PAGE_BYTES);
    assert.equal(p.total, want.length);
    got.push(...p.untrusted.items.map((i) => i.artId ?? i.id));
    if (!p.truncated) break;
    next = p.nextOffset;
  }
  assert.deepEqual(got, want, "every row, once, in order");
});

test("art_trash_list paging returns every entry once; trash_id loads one in full", async () => {
  const all = (await run("art_trash_list", {})).entries;
  assert.equal(all.length, 12);
  const got = [];
  let next = 0;
  for (let n = 0; n < 50; n++) {
    const p = await run("art_trash_list", { page: { offset: next } }, { pageBytes: 1024 });
    assert.ok(bytes(p.entries) <= 1024);
    assert.equal(typeof p.totalBytes, "number");
    got.push(...p.entries.map((e) => e.trashId ?? e.id));
    if (!p.truncated) break;
    next = p.nextOffset;
  }
  assert.deepEqual(
    got,
    all.map((e) => e.trashId),
  );
  const one = await run("art_trash_list", { trash_id: all[3].trashId });
  assert.deepEqual(one, { entry: all[3] });
  await assert.rejects(run("art_trash_list", { trash_id: "t-zz-000000" }), /no such trash entry/);
});

test("a receipt's id loads the full record; anything to act on keeps the full answer", async () => {
  const change = (dir) => ({ changes: [{ key: FOLDERS_KEY, add: [dir] }] });
  const receipt = await run("studio_settings_set", { ...change("r1"), detail: "receipt" });
  assert.deepEqual(receipt, { ok: true, id: "settings", changed: true });
  const view = await run("studio_settings_get", {});
  const full = await run("studio_settings_set", { ...change("r1"), detail: "full" });
  assert.deepEqual(view, { ok: true, ...full.settings }, "the id's show call is the full view");
  assert.ok(JSON.stringify(view.ignoredFolders).includes("r1"));
  const { finish } = split("studio_settings_set", { detail: "receipt" });
  const request = { ok: true, applied: {}, requested: [{ id: "req-1" }], settings: {} };
  assert.equal(finish(request), request, "a filed budget request is returned in full");
  const ask = { ok: false, code: "CONFIRM_REQUIRED", ask_id: "ask_1", question: "?" };
  assert.equal(finish(ask), ask);
});

test("bad page / detail arguments are refused before anything runs", async () => {
  const bad = [
    ["art_list", { page: { bytes: 10 } }],
    ["art_list", { page: { limit: 0 } }],
    ["art_list", { page: { nope: 1 } }],
    ["art_list", { page: {}, offset: 3 }],
    ["studio_settings_set", { changes: [{ key: FOLDERS_KEY, add: ["q"] }], detail: "short" }],
  ];
  for (const [name, args] of bad)
    await assert.rejects(run(name, args), (e) => e.code === "BAD_ARGS", JSON.stringify(args));
  // A tool without a compact mode keeps refusing them as unknown fields.
  await assert.rejects(run("art_show", { artId: fx.largestId, page: {} }), /unknown field/);
});

test("budgetRows: at least one row per page, stubs for rows over the budget", () => {
  const rows = [{ k: "a" }, { k: "x".repeat(2000) }, { k: "b" }];
  const out = budgetRows(rows, 1024, (r) => r.k.slice(0, 3));
  assert.deepEqual(out[1], { id: "xxx", oversized: true, bytes: bytes(rows[1]) });
  assert.equal(out.length, 3);
  assert.equal(budgetRows([], PAGE_BYTES, () => null).length, 0);
  assert.equal(budgetRows([{ k: "x".repeat(5000) }], 1024, () => "i").length, 1);
});
