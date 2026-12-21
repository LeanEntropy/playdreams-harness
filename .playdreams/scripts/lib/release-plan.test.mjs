// The build to ship comes from git + records + ledger, never prose; every error names the next step.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parseArgs } from "../store-deploy.mjs";
import { evaluateChecklist, loadSpec } from "../store-spec.mjs";
import { APPROVALS_REL } from "./release-approval.mjs";
import { listingFixes, parseRequest, releasePlanCommand, resolveRelease } from "./release-plan.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const H = (c) => c.repeat(64);
const RECORDS = [
  { versionCode: 34, artifactPath: "/b/app-34.aab", artifactHash: H("4") },
  { versionCode: 35, artifactPath: "/b/app-35.aab", artifactHash: H("5") },
  { versionCode: 36, artifactPath: "/b/app-36.aab", artifactHash: H("6") },
];
const pushed = (id, versionCode, track) => [
  { kind: "publish", id, track, dryRun: false, artifact: { versionCode } },
  { kind: "result", id, status: "uploaded" },
];
const LEDGER = [...pushed("p34", 34, "internal"), ...pushed("p35", 35, "internal")];
const GIT = { head: "abc123", dirty: false };
const hashFn = (p) => H(/app-(\d+)/.exec(p)[1].slice(-1));
const base = { records: RECORDS, ledger: LEDGER, git: GIT, hashFn };

test("an ambiguous request ('merge to build 35') resolves build 35 from the ledger, not an export", () => {
  assert.deepEqual(parseRequest("merge to build 35"), { build: 35, track: null });
  const here = resolveRelease({ ...base, request: "merge to build 35" });
  assert.equal(here.ok, true);
  assert.equal(here.build, 35, "the build the request names, not the newest (36)");
  assert.deepEqual(here.onTracks, ["internal"]);
  assert.equal(here.action, "none");
  const prod = resolveRelease({ ...base, request: "merge to build 35", track: "production" });
  assert.equal(prod.action, "promote");
  assert.match(prod.command, /--version-code 35 --track production/);
  assert.doesNotMatch(prod.command, /export/);
});

test("no build named: the newest verified build; never yet pushed means an upload of its artifact", () => {
  const r = resolveRelease({ ...base, request: "ship it" });
  assert.equal(r.build, 36);
  assert.equal(r.action, "upload");
  assert.match(r.command, /--artifact \/b\/app-36\.aab --track internal/);
});

test("every error names the next step", () => {
  const unknown = resolveRelease({ ...base, request: "build 99" });
  assert.equal(unknown.status, "unknown_build");
  assert.match(unknown.next, /never an export order/);
  const changed = resolveRelease({ ...base, build: 36, hashFn: () => H("0") });
  assert.equal(changed.status, "artifact_changed");
  assert.match(changed.next, /re-run the release gates/);
  const promoteInternal = resolveRelease({
    ...base,
    build: 34,
    track: "beta",
    ledger: [...LEDGER],
  });
  assert.equal(promoteInternal.action, "promote");
  const empty = resolveRelease({ ...base, records: [], ledger: [] });
  assert.equal(empty.status, "no_verified_build");
  assert.match(empty.next, /never exports/);
});

test("a missing image names store-image-production; missing text names store-listing-authoring", () => {
  const result = evaluateChecklist({ spec: loadSpec("play"), flow: "update", present: {} });
  const fixes = listingFixes(result);
  const icon = fixes.find((f) => f.key === "icon");
  assert.equal(icon.skill, "store-image-production");
  assert.match(icon.next, /store-image-production/);
  assert.equal(fixes.find((f) => f.key === "title").skill, "store-listing-authoring");
  assert.ok(
    fixes.every((f) => f.next),
    "every blocked item names a next step",
  );
});

test("the plan dry run uploads nothing: no ledger row, no approval spent, uploaded:false", () => {
  const root = makeTempDir("pd-relplan-");
  const ledger = [...LEDGER];
  const calls = [];
  const deps = {
    readRecords: () => RECORDS,
    readLedger: () => ledger,
    git: () => GIT,
    hashFn,
    verify: (a) => {
      calls.push(a);
      return { ok: false, reason: "no launch smoke for this artifact" };
    },
    checklist: () => evaluateChecklist({ spec: loadSpec("play"), flow: "update", present: {} }),
  };
  const args = parseArgs(["plan", "--store", "play", "--request", "build 36", "--project", root]);
  const r = releasePlanCommand({ args, deps });
  assert.equal(r.result.uploaded, false);
  assert.equal(r.result.ready, false);
  assert.equal(r.code, 1);
  assert.deepEqual(
    calls,
    [{ artifact: "/b/app-36.aab", track: "internal" }],
    "build-and-verify ran",
  );
  assert.match(r.result.next, /build and verify: no launch smoke/);
  assert.match(r.result.next, /store-image-production/);
  assert.equal(ledger.length, LEDGER.length, "no ledger row written");
  assert.equal(existsSync(join(root, APPROVALS_REL)), false, "no approval touched");
  assert.equal(
    existsSync(join(root, ".playdreams/var/release")),
    false,
    "nothing written under var/release",
  );
});
