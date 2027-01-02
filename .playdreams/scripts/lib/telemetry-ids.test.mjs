import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { SCOPE_STATE } from "../paths.mjs";
import {
  canonicalJson,
  ensureProjectId,
  isProjectId,
  legacyEventId,
  PROJECT_ID_FILE,
  readProjectId,
  withEventId,
} from "./telemetry-ids.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const row = { ts: "t1", kind: "mcp", ctx: { engine: "godot" }, server: "s" };

test("legacy ids: deterministic, project-scoped, key-order independent", () => {
  const a = legacyEventId("p1", "telemetry", 3, row);
  assert.equal(
    a,
    legacyEventId("p1", "telemetry", 3, {
      server: "s",
      ctx: { engine: "godot" },
      kind: "mcp",
      ts: "t1",
    }),
  );
  assert.notEqual(
    a,
    legacyEventId("p2", "telemetry", 3, row),
    "identical rows from two projects differ",
  );
  assert.notEqual(
    a,
    legacyEventId("p1", "telemetry", 4, row),
    "two identical real events differ by line",
  );
  assert.notEqual(a, legacyEventId("p1", "costs", 3, row));
  assert.match(a, /^[0-9a-f]{64}$/);
});

test("an insight's legacy id follows its fingerprint, so queue compaction cannot change it", () => {
  const ins = { ts: "t", category: "gotcha", observation: "o", fingerprint: "fp1" };
  assert.equal(legacyEventId("p", "insights", 0, ins), legacyEventId("p", "insights", 9, ins));
});

test("withEventId keeps a stamped id and fills a missing one", () => {
  assert.equal(withEventId({ ...row, eventId: "u-1" }, "p", "telemetry", 0).eventId, "u-1");
  assert.equal(
    withEventId(row, "p", "telemetry", 0).eventId,
    legacyEventId("p", "telemetry", 0, row),
  );
  assert.equal(canonicalJson({ b: 1, a: [2, { d: 3, c: 4 }] }), '{"a":[2,{"c":4,"d":3}],"b":1}');
});

test("projectId: backfilled ONCE into scope-state, preserving every other field", () => {
  const root = makeTempDir("pid-");
  mkdirSync(join(root, ".playdreams/var/state"), { recursive: true });
  writeFileSync(
    join(root, SCOPE_STATE),
    `${JSON.stringify({ stage: "intake", gates: { A: 1 } }, null, 2)}\n`,
  );
  assert.equal(readProjectId(root), null);
  const id = ensureProjectId(root);
  assert.ok(isProjectId(id));
  const s = JSON.parse(readFileSync(join(root, SCOPE_STATE), "utf8"));
  assert.deepEqual(s, { stage: "intake", gates: { A: 1 }, projectId: id });
  assert.equal(ensureProjectId(root), id, "stable across syncs");
});

test("projectId: no ledger -> its own file, which a later ledger never overrides", () => {
  const root = makeTempDir("pid-noledger-");
  const id = ensureProjectId(root);
  assert.equal(JSON.parse(readFileSync(join(root, PROJECT_ID_FILE), "utf8")).projectId, id);
  writeFileSync(
    join(root, SCOPE_STATE),
    JSON.stringify({ projectId: "11111111-1111-4111-8111-111111111111" }),
  );
  assert.equal(readProjectId(root), id);
});

test("projectId: a ledger that keeps changing is never clobbered", () => {
  const root = makeTempDir("pid-race-");
  mkdirSync(join(root, ".playdreams/var/state"), { recursive: true });
  const p = join(root, SCOPE_STATE);
  writeFileSync(p, JSON.stringify({ n: 0 }));
  let n = 0;
  // every id mint is followed by a concurrent gate stamp rewriting the ledger
  const uuid = () => {
    writeFileSync(p, JSON.stringify({ n: ++n }));
    return "22222222-2222-4222-8222-222222222222";
  };
  assert.equal(ensureProjectId(root, { uuid }), null, "skip this sync rather than overwrite");
  assert.deepEqual(JSON.parse(readFileSync(p, "utf8")), { n: 3 }, "the concurrent write survives");
});
