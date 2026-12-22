import assert from "node:assert/strict";
import nodeFs from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  cli,
  docFor,
  GENERAL,
  HOUR,
  project as makeProject,
  NOW,
  put,
  SET_ID,
  tmpParent,
} from "../capability-fixture.mjs";
import { CAPABILITY_WITHHELD, readOutbox } from "./capability-outbox.mjs";
import { CAPABILITY_GAP_MS, capabilityEligible, runCapabilityPass } from "./capability-pass.mjs";
import { readState } from "./capability-state.mjs";

const MIN = 60_000;
const DUE = NOW + 3 * HOUR;
const parents = [];
after(() => {
  for (const p of parents) nodeFs.rmSync(p, { recursive: true, force: true });
});
const project = (opts) => {
  const parent = tmpParent("pass");
  parents.push(parent);
  return makeProject(parent, opts);
};
/** A project with every area's set filled (general reports), so rows are queued. */
function filled(areas = ["art-studio"]) {
  const root = project({ areas });
  for (const area of areas) {
    const r = cli(root, ["fill", "--stdin"], { doc: docFor(root, [{ ...GENERAL, area }], area) });
    assert.equal(r.code, 0, r.err);
  }
  return root;
}
const collector = () => {
  const requests = [];
  const post = async (payload) => {
    requests.push(structuredClone(payload));
    return { ok: true };
  };
  return { requests, post };
};
const pass = (root, now, o = {}) =>
  runCapabilityPass(root, {
    now,
    version: "1.200.0",
    lastSync: null,
    ctxOpts: { home: root, env: {} },
    ...o,
  });

test("not eligible before sendAfter, near an identified upload, or near the last capability send", () => {
  const root = filled();
  const state = readState(root);
  const box = readOutbox(root);
  const at = Date.parse(box[0].sendAfter);
  assert.equal(capabilityEligible(state, box, null, { now: at - 1 }).eligible, false);
  assert.equal(capabilityEligible(state, box, null, { now: at }).eligible, true);
  const recent = { ts: new Date(DUE - 29 * MIN).toISOString() };
  const r1 = capabilityEligible(state, box, recent, { now: DUE });
  assert.equal(r1.eligible, false);
  assert.match(r1.why, /identified upload/);
  const old = { ts: new Date(DUE - 31 * MIN).toISOString() };
  assert.equal(capabilityEligible(state, box, old, { now: DUE }).eligible, true);
  const sentRecently = { ...state, lastCapabilitySendAt: new Date(DUE - 10 * MIN).toISOString() };
  const r2 = capabilityEligible(sentRecently, box, null, { now: DUE });
  assert.equal(r2.eligible, false);
  assert.match(r2.why, /capability send/);
  assert.equal(CAPABILITY_GAP_MS, 30 * MIN);
});

test("an eligible run sends one request holding exactly one set revision, anonymously", async () => {
  const root = filled();
  const { requests, post } = collector();
  const r = await pass(root, DUE, { post });
  assert.equal(r.sent, true, r.why);
  assert.equal(requests.length, 1);
  const body = requests[0];
  assert.equal("project" in body, false, "no project name, not even an empty one (payloadOf)");
  assert.equal(body.projectId, "");
  assert.equal(body.version, "1.200.0");
  assert.equal(body.sentAt, `${new Date(DUE).toISOString().slice(0, 10)}T00:00:00.000Z`);
  assert.equal(body.insights.length, 1);
  assert.deepEqual(body.insights[0], readOutbox(root)[0].row, "byte-identical to what was queued");
  for (const [k, v] of Object.entries(body))
    if (Array.isArray(v) && k !== "insights") assert.equal(v.length, 0, `${k} holds rows`);
  const revs = new Set(
    body.insights.map((row) =>
      row.suggestion
        .match(/r=(\w+) v=(\d+)/)
        .slice(1)
        .join(":"),
    ),
  );
  assert.deepEqual([...revs], [`${SET_ID}:1`]);
  const s = readState(root);
  assert.equal(s.lastCapabilitySendAt, new Date(DUE).toISOString());
  assert.equal(s.holdIdentifiedUntil, new Date(DUE + 30 * MIN).toISOString());
  assert.deepEqual(s.sent, [`${SET_ID}:1`]);
  const again = await pass(root, DUE + 2 * HOUR, { post });
  assert.equal(again.sent, false);
  assert.equal(requests.length, 1, "a sent revision never leaves again");
});

test("two due sets leave in two passes at least 30 min apart", async () => {
  const root = filled(["art-studio", "export"]);
  const { requests, post } = collector();
  assert.equal((await pass(root, DUE, { post })).sent, true);
  assert.equal((await pass(root, DUE + 10 * MIN, { post })).sent, false);
  assert.equal((await pass(root, DUE + 31 * MIN, { post })).sent, true);
  assert.equal(requests.length, 2);
  const ids = requests.map((b) => b.insights.map((row) => row.suggestion.match(/r=(\w+)/)[1]));
  for (const one of ids) assert.equal(new Set(one).size, 1);
  assert.notEqual(ids[0][0], ids[1][0]);
});

test("a row failing the send-time re-check is withheld, never sent", async () => {
  const root = filled();
  // the project's inventory grew after fill: its name now appears in the report
  put(root, ".playdreams/var/state/scope-state.json", { project: { name: "Skeletal" } });
  const { requests, post } = collector();
  const r = await pass(root, DUE, { post });
  assert.equal(r.sent, false);
  assert.ok(r.withheld);
  assert.equal(requests.length, 0);
  const lines = nodeFs.readFileSync(join(root, CAPABILITY_WITHHELD), "utf8").trim().split("\n");
  assert.equal(lines.length, 1);
  const w = JSON.parse(lines[0]);
  assert.equal(w.setId, SET_ID);
  assert.equal(w.rev, 1);
  assert.match(w.reason, /leak/);
  const set = readState(root).sets["art-studio"];
  assert.equal(set.decision, "withheld");
  assert.equal(set.baseline.kind, "withheld");
  nodeFs.rmSync(join(root, ".playdreams/var/state/scope-state.json"));
  assert.equal((await pass(root, DUE + 2 * HOUR, { post })).sent, false);
  assert.equal(requests.length, 0, "the withheld revision is never sent");
});

test("a scanner error withholds, never sends", async () => {
  const root = filled();
  const { requests, post } = collector();
  const buildCtx = () => {
    throw new Error("inventory walk failed");
  };
  const r = await pass(root, DUE, { post, buildCtx });
  assert.equal(r.sent, false);
  assert.match(r.withheld.reason, /inventory walk failed/);
  assert.equal(requests.length, 0);
  assert.equal(readState(root).sets["art-studio"].decision, "withheld");
});

test("a missing copy-guard file at send withholds", async () => {
  const root = filled();
  nodeFs.rmSync(join(root, ".playdreams/var/state/capability-guard"), { recursive: true });
  const { requests, post } = collector();
  const r = await pass(root, DUE, { post });
  assert.equal(r.sent, false);
  assert.match(r.withheld.reason, /copy guard/);
  assert.equal(requests.length, 0);
});

test("a failed POST keeps the rows; the next eligible run sends them", async () => {
  const root = filled();
  const failing = async () => {
    throw new Error("HTTP 503");
  };
  const r = await pass(root, DUE, { post: failing });
  assert.equal(r.sent, false);
  assert.match(r.why, /503/);
  const s = readState(root);
  assert.equal(s.lastCapabilitySendAt ?? null, null);
  assert.equal(s.holdIdentifiedUntil ?? null, null);
  assert.equal(readOutbox(root).length, 1);
  const { requests, post } = collector();
  assert.equal((await pass(root, DUE + 5 * MIN, { post })).sent, true);
  assert.equal(requests.length, 1);
});
