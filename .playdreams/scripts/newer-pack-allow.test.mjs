// The user's yes for one release file whose pack is too new to read: what it opens, and what it never does.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { decide } from "../hooks/self-unlock-guard.mjs";
import { runReleaseGates } from "./export-release-gates.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { makePck } from "./lib/windows-build-testkit.mjs";
import { zipFolder } from "./lib/zip-file.mjs";
import { recordUnverifiedPack, run } from "./newer-pack-allow.mjs";
import { placeholderVerdict } from "./placeholder-verify.mjs";
import { evaluateReleasePolicy } from "./release-policy.mjs";
import {
  readRecords,
  recordOverride,
  recordPlaceholderGate,
  sha256File,
} from "./release-verify-record.mjs";
import { resolveUploadPlan } from "./store-deploy.mjs";

const ART = { ".godot/imported/sprite.png-aa.ctex": "art" };

function build(root, name, bytes) {
  const file = join(root, name);
  writeFileSync(file, bytes);
  return file;
}
const verdict = (root, file) => placeholderVerdict({ artifactPath: file, projectRoot: root });
const allow = (root, file, reason = "played it on two phones") =>
  recordUnverifiedPack({ file, reason, root });
/** The policy's answer for the art row, from what is on record for this file. */
function artRow(root, file) {
  const artifactHash = sha256File(file);
  const { ok, binding } = verdict(root, file);
  recordPlaceholderGate({ artifactHash, ok, binding, evaluatedTrack: "production" }, { root });
  const record = readRecords(root).at(-1);
  const p = evaluateReleasePolicy({ record, trackClass: "production", stage: "export", root });
  const mine = (x) => x.id === "placeholderGate";
  return { satisfied: p.satisfied.find(mine), missing: p.missing.find(mine), policy: p };
}

test("refused without the user's yes, and the refusal gives the exact command", () => {
  const root = makeTempDir("newer-pack-");
  const file = build(root, "g.pck", makePck(ART, 5));
  const v = verdict(root, file);
  assert.equal(v.ok, false);
  assert.ok(
    v.reason.includes(
      `! node .playdreams/scripts/newer-pack-allow.mjs record-unverified --artifact "${file}" --reason "<reason>"`,
    ),
    v.reason,
  );
  assert.equal(artRow(root, file).missing.status, "unverifiable");
});

test("allowed with it, recorded in the user's words, and only for that build", () => {
  const root = makeTempDir("newer-pack-");
  const file = build(root, "g.pck", makePck(ART, 5));
  const r = allow(root, file);
  assert.equal(r.ok, true, r.message);
  const saved = readRecords(root).at(-1);
  assert.equal(saved.artifactHash, sha256File(file));
  assert.equal(saved.unreadPack.status, "not checked, allowed by the user");
  assert.equal(saved.unreadPack.reason, "played it on two phones");
  const v = verdict(root, file);
  assert.equal(v.ok, true);
  assert.equal(v.notChecked, true, "it is still not a checked pack");
  assert.match(v.reason, /not checked, allowed by the user \("played it/);
  const { satisfied, policy } = artRow(root, file);
  assert.deepEqual(satisfied, { id: "placeholderGate", via: "override", status: "unverifiable" });
  assert.match(policy.warnings.join("\n"), /not checked, allowed by the user/);

  const next = build(root, "next.pck", makePck({ ...ART, "new.txt": "x" }, 5));
  assert.equal(verdict(root, next).ok, false, "another build needs its own yes");
  recordPlaceholderGate(
    { artifactHash: sha256File(next), ok: true, binding: "unreadable" },
    { root },
  );
  const copied = { ...readRecords(root).at(-1), unreadPack: saved.unreadPack };
  const p = evaluateReleasePolicy({
    record: copied,
    trackClass: "production",
    stage: "export",
    root,
  });
  assert.ok(
    p.missing.some((m) => m.id === "placeholderGate"),
    "nor does a copied yes count",
  );
});

test("Android: the export and the store upload get past the art check with the yes, and only with it", async () => {
  const root = makeTempDir("newer-pack-");
  mkdirSync(join(root, "aab/assets"), { recursive: true });
  build(root, "aab/assets/assets.sparsepck", makePck(ART, 5));
  const artifact = join(root, "g.aab");
  await zipFolder(join(root, "aab"), artifact);
  build(root, "project.godot", "");
  const exported = () =>
    runReleaseGates(artifact, root, {
      log: () => {},
      manifestFn: async () => ({ ok: true, checks: [] }),
      auditFn: () => ({ ok: true, missing: [], checked: 1, projectChecked: 1 }),
      recordOpts: { root },
    });
  const env = { GOOGLE_PLAY_PACKAGE_NAME: "com.x.y" };
  const upload = () =>
    resolveUploadPlan({ store: "play", track: "production", artifact, root, env });
  assert.match((await exported()).reason, /NOT CHECKED.*newer-pack-allow\.mjs record-unverified/);
  assert.equal(upload().status, "placeholder_blocked");
  assert.equal(allow(root, artifact).ok, true);
  const { policy } = await exported();
  assert.ok(policy.satisfied.some((s) => s.id === "placeholderGate" && s.via === "override"));
  const after = upload();
  assert.equal(after.status, "unverified", "the other release rules still apply");
  assert.doesNotMatch(after.reason, /placeholder/);
});

test("readable, damaged and missing packs can't be allowed, not even with a yes in the record", () => {
  const root = makeTempDir("newer-pack-");
  const yes = (file) => ({
    status: "not checked, allowed by the user",
    artifactHash: sha256File(file),
    reason: "x",
  });
  const damaged = Buffer.from(makePck(ART, 5));
  damaged.write("XXXX", 0);
  for (const [name, bytes] of [
    ["unapproved.pck", makePck(ART, 4)],
    ["damaged.pck", damaged],
    ["cut.pck", makePck(ART, 4).subarray(0, 60)],
  ]) {
    const file = build(root, name, bytes);
    const before = verdict(root, file);
    assert.equal(before.ok, false, name);
    assert.ok(!before.notChecked, name);
    assert.doesNotMatch(before.reason, /newer-pack-allow/, name);
    const r = allow(root, file);
    assert.equal(r.ok, false, name);
    assert.match(r.message, /nothing recorded/);
    recordPlaceholderGate({ artifactHash: sha256File(file), ok: false }, { root });
    const store = join(root, ".playdreams/var/state/release-verify.json");
    const rows = JSON.parse(readFileSync(store, "utf8"));
    rows.at(-1).unreadPack = yes(file);
    writeFileSync(store, JSON.stringify(rows));
    assert.deepEqual(verdict(root, file), before, `${name}: the answer did not change`);
    assert.ok(artRow(root, file).missing, name);
  }
  assert.match(allow(root, join(root, "none.pck")).message, /can't read/);
  assert.equal(verdict(root, join(root, "none.pck")).ok, false);
});

test("a yes needs a reason, and the general release override does not stand in for it", () => {
  const root = makeTempDir("newer-pack-");
  const file = build(root, "g.pck", makePck(ART, 5));
  for (const reason of [undefined, "", "  ", "--artifact"])
    assert.match(allow(root, file, reason ?? "").message, /usage/);
  const override = { approvedBy: "agent", reason: "x", artifactHash: sha256File(file) };
  recordOverride({ artifactHash: override.artifactHash, override }, { root });
  const record = { ...readRecords(root).at(-1), placeholderGate: { binding: "unreadable" } };
  const o = { record, trackClass: "production", stage: "export", overrideOk: true, root };
  assert.ok(evaluateReleasePolicy(o).missing.some((m) => m.id === "placeholderGate"));
  assert.equal(verdict(root, file).ok, false);
});

test("the command line records the yes, and refuses anything it does not understand", () => {
  const root = makeTempDir("newer-pack-");
  const file = build(root, "g.pck", makePck(ART, 5));
  const words = ["--artifact", file, "--reason", "played it"];
  assert.equal(run(words, root).status, "fail");
  assert.equal(verdict(root, file).ok, false);
  assert.equal(run(["record-unverified", ...words], root).status, "pass");
  assert.equal(verdict(root, file).ok, true);
});

test("an agent can't give the yes: the guard denies the command and the function", () => {
  const cli = "node .playdreams/scripts/newer-pack-allow.mjs";
  for (const command of [
    `${cli} record-unverified --artifact g.aab --reason "ok"`,
    `${cli} "record-""unverified" --artifact g.aab --reason ok`,
    `node -e "import('./.playdreams/scripts/newer-pack-allow.mjs').then((m) => m.recordUnverifiedPack({}))"`,
  ])
    for (const tool_name of ["Bash", "PowerShell"]) {
      const d = decide({ tool_name, tool_input: { command } });
      assert.equal(d.block, true, `${tool_name}: ${command}`);
      assert.match(
        d.reason,
        /USER's decision, never the agent's.*newer-pack-allow\.mjs record-unverified/,
      );
    }
});
