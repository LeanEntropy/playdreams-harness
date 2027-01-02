// PROOF AND /learn WITHOUT LEDGER STAMPS. Only `scope-state stamp-gate` / `set-feature` write ledger
// edges, and a project that never runs set-feature had no way to prove a lesson or to start /learn.
// `verify:<id>` now binds to the verify record's top-level feature (what the runners' project
// records), and `events` reports the dispatch edges staging recorded, so /learn always has a start.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { stampProvenance } from "../feature-verify-record.mjs";
import { recordEvent } from "../lesson-events.mjs";
import { runCli } from "../lesson-propose.mjs";
import { FEATURE_VERIFY } from "../paths.mjs";
import { resolveBoundProof, resolveProof } from "./lesson-proof.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
function unstamped(record) {
  const root = makeTempDir("pd-proof-unstamped-");
  mkdirSync(dirname(join(root, FEATURE_VERIFY)), { recursive: true });
  writeFileSync(join(root, FEATURE_VERIFY), JSON.stringify(record));
  return root;
}
// The verification carries its provenance: the session that ran it and the source revision.
const RUN = { ok: true, featureId: null, ranAt: "2026-11-01T00:00:00.000Z", failedBefore: "x" };
const PROV = { revision: "r1", session: "s9" };
const VERIFIED = { feature: "combo-vfx", tests: { ...RUN, provenance: PROV } };

test("verify:<id> proves against the record's top-level feature with no ledger edge at all", () => {
  const root = unstamped(VERIFIED);
  assert.equal(resolveBoundProof(root, "verify:combo-vfx", { session: "s9" }), "verify-tests");
  assert.equal(resolveBoundProof(root, "verify:other", { session: "s9" }), "unproven");
  assert.equal(resolveBoundProof(root, "verify:combo-vfx", { session: "" }), "unproven");
});

test("the fallback is session-bound: another session's lesson (a backfill) is not upgraded by today's run", () => {
  const root = unstamped(VERIFIED);
  assert.equal(resolveBoundProof(root, "verify:combo-vfx", { session: "s-old" }), "unproven");
  assert.equal(resolveProof(root, "verify:combo-vfx"), "unproven", "unbound: no session to match");
});

test("a verification without a recorded session or revision proves nothing on the fallback", () => {
  const noSession = unstamped({
    feature: "combo-vfx",
    tests: { ...RUN, provenance: { revision: "r1" } },
  });
  assert.equal(resolveBoundProof(noSession, "verify:combo-vfx", { session: "s9" }), "unproven");
  const noRevision = unstamped({
    feature: "combo-vfx",
    tests: { ...RUN, provenance: { session: "s9" } },
  });
  assert.equal(resolveBoundProof(noRevision, "verify:combo-vfx", { session: "s9" }), "unproven");
});

test("the verify-record writer stamps the running session into the provenance", () => {
  const root = makeTempDir("pd-proof-writer-");
  mkdirSync(join(root, "Game"), { recursive: true });
  writeFileSync(join(root, "Game", "project.godot"), "[application]\n");
  const r = stampProvenance(
    { ok: true },
    { root, engine: "godot", gameDir: "Game", env: { CODEX_THREAD_ID: "s-run" } },
  );
  assert.equal(r.provenance?.session, "s-run");
  assert.equal(typeof r.provenance?.revision, "string");
});

test("a section bound to another feature does not prove the top-level one", () => {
  const root = unstamped({ feature: "combo-vfx", tests: { ok: true, featureId: "older" } });
  assert.equal(resolveBoundProof(root, "verify:combo-vfx", { session: "s9" }), "unproven");
});

test("events reports dispatch edges when no gate or feature was ever stamped", () => {
  const root = unstamped(VERIFIED);
  recordEvent(root, { kind: "proposal", name: "dispatch:toolu_1", from: "none", to: "proposed" });
  const out = runCli(["events"], root);
  assert.notEqual(out.verdict.status, "unverifiable");
  assert.match(out.text, /dispatch:toolu_1/);
});

test("/learn does not stop when the ledger holds no source event", () => {
  const learn = readFileSync(join(REPO, ".playdreams/commands/learn.md"), "utf8");
  assert.doesNotMatch(learn, /None → say so and stop/);
});
