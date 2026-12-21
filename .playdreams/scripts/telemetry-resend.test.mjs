// Plan 1.7: `telemetry-sync --resend cost` re-sends the whole cost ledger once, with the same ids a
// normal send stamps, without touching the cursor; reports explain what the repair hid or tagged.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { RESEND_STREAMS, resendStream } from "./lib/telemetry-resend.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { COST_LEDGER, TELEMETRY_CURSOR } from "./paths.mjs";
import { normalizeFromReport } from "./telemetry-dashboard.mjs";
import { renderCentral } from "./telemetry-report.mjs";
import { collectEntries } from "./telemetry-sync.mjs";

function ledgerRoot() {
  const root = makeTempDir("tel-resend-");
  const p = join(root, COST_LEDGER);
  mkdirSync(dirname(p), { recursive: true });
  const rows = [
    { ts: "a", provider: "runcomfy", model: "blackforestlabs/flux-3/image-edit", outcome: "pass" },
    { ts: "b", provider: "runcomfy", model: "flux-2/dev/text-to-image", outcome: "fail" },
    { ts: "c", provider: "openai", model: "gpt-image-2", outcome: "pass", eventId: "own-id" },
  ];
  writeFileSync(p, `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`);
  // the normal cursor already sent all three
  mkdirSync(dirname(join(root, TELEMETRY_CURSOR)), { recursive: true });
  writeFileSync(join(root, TELEMETRY_CURSOR), JSON.stringify({ costs: 3 }));
  return root;
}

const run = async (root, sent, extra = {}) =>
  resendStream({
    name: "cost",
    collect: (o) => collectEntries(root, { projectId: "p-example", ...o }),
    meta: { project: "example-game", projectId: "p-example", version: "1.168.0" },
    send: async (payload) => sent.push(payload),
    ...extra,
  });

test("--resend cost sends every ledger row with stable ids and real model ids; cursor untouched", async () => {
  const root = ledgerRoot();
  const a = [];
  const r = await run(root, a);
  assert.deepEqual(r, { ok: true, total: 3, sent: 3 });
  const costs = a.flatMap((p) => p.costs);
  assert.deepEqual(
    costs.map((c) => c.model),
    ["blackforestlabs/flux-3/image-edit", "flux-2/dev/text-to-image", "gpt-image-2"],
  );
  assert.ok(costs.every((c) => typeof c.eventId === "string" && c.eventId));
  assert.equal(costs[2].eventId, "own-id");
  assert.deepEqual(a[0].telemetry, [], "only the cost stream");
  const b = [];
  await run(root, b);
  assert.deepEqual(
    b.flatMap((p) => p.costs).map((c) => c.eventId),
    costs.map((c) => c.eventId),
    "a second re-send carries the same ids (the collector adds 0)",
  );
  assert.deepEqual(JSON.parse(readFileSync(join(root, TELEMETRY_CURSOR), "utf8")), { costs: 3 });
  // the normal incremental path still sees nothing new
  assert.equal(collectEntries(root, { projectId: "p-example" }).entries.length, 0);
});

test("--resend rejects an unknown stream and a dry run sends nothing", async () => {
  const root = ledgerRoot();
  const sent = [];
  const logs = [];
  assert.equal((await run(root, sent, { name: "telemetry", log: (m) => logs.push(m) })).ok, false);
  assert.match(logs[0], /--resend takes one of: cost/);
  assert.deepEqual(await run(root, sent, { dry: true }), { ok: true, total: 3, sent: 0 });
  assert.equal(sent.length, 0);
  assert.deepEqual(Object.keys(RESEND_STREAMS), ["cost"]);
});

test("reports explain the repair: collapsed rows, and mangled model ids are tagged", () => {
  const out = renderCentral({ repair: { collapsed: { events: 7, aux: 2 }, modelMangled: 3 } });
  assert.match(out, /7 event \+ 2 aux legacy duplicate\/superseded row\(s\) not counted/);
  assert.match(out, /3 pre-fix RunComfy cost row\(s\) tagged modelMangled/);
  assert.doesNotMatch(
    renderCentral({ repair: { collapsed: { events: 0, aux: 0 }, modelMangled: 0 } }),
    /repaired at report time/,
  );
  const d = normalizeFromReport({
    rawAux: [{ source: "cost", provider: "runcomfy", model: "image-edit", modelMangled: 1 }],
  });
  assert.equal(d.aux[0].model, "image-edit (mangled)");
});
