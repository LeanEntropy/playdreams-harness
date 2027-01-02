import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { run as checks } from "./feature-checks.mjs";
import { run } from "./feature-reference.mjs";
import {
  cliFeedback,
  FID,
  fakeCapture,
  makeProject,
  ownerFeedback,
} from "./lib/feature-checks-fixture.mjs";
import { readContract } from "./lib/feature-contract-store.mjs";
import { appendEvents, readEvents } from "./lib/feature-events-store.mjs";
import {
  approvedRel,
  buildManifest,
  candidateRel,
  hasToken,
  manifestText,
  sha256,
  verifyIntegratedReference,
} from "./lib/feature-reference-core.mjs";
import { recordPrompt } from "./lib/owner-prompts.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const inject = (root, cap = fakeCapture()) => ({
  godotBin: "godot",
  projectDir: path.join(root, "Game"),
  runCaptureFn: cap,
  userDirFn: () => null,
});

async function proposed() {
  const root = makeProject();
  const r = await run(["propose", "--feature", FID, "--scenario", "bloom", "--root", root], {
    inject: inject(root),
  });
  assert.equal(r.code, 0, r.err);
  return root;
}

test("propose writes a candidate (downscaled frames, events.json, manifest) and a review page", async () => {
  const root = await proposed();
  const dir = path.join(root, candidateRel(FID, 1));
  for (const f of [
    "candidate.json",
    "review.html",
    "bloom/events.json",
    "bloom/manifest.json",
    "bloom/f000.png",
  ])
    assert.ok(existsSync(path.join(dir, f)), f);
  const ev = JSON.parse(readFileSync(path.join(dir, "bloom/events.json"), "utf8"));
  assert.equal(ev.frames.length, 16);
  assert.deepEqual(
    ev.events.map((e) => e.name),
    ["bloom_start", "bloom_end"],
  );
  assert.match(readFileSync(path.join(dir, "review.html"), "utf8"), /data:image\/png;base64,/);
});

test("approve refuses an ineligible source (CLI feedback, unknown seq) and writes nothing", async () => {
  const root = await proposed();
  const cli = cliFeedback(root);
  for (const src of [String(cli), "999"]) {
    const r = await run([
      "approve",
      "--feature",
      FID,
      "--candidate",
      "1",
      "--source",
      src,
      "--root",
      root,
    ]);
    assert.equal(r.code, 1);
    assert.match(r.err, /unverified|no such event/);
  }
  assert.equal(readEvents(root).filter((e) => e.kind === "reference-approved").length, 0);
  assert.equal(readContract(root, FID).reference.integrated.id, null);
  assert.ok(existsSync(path.join(root, candidateRel(FID, 1))));
});

test("approve with an owner statement promotes the candidate and records reference.integrated", async () => {
  const root = await proposed();
  const seq = ownerFeedback(root);
  const r = await run([
    "approve",
    "--feature",
    FID,
    "--candidate",
    "1",
    "--source",
    String(seq),
    "--root",
    root,
  ]);
  assert.equal(r.code, 0, r.err);
  const c = readContract(root, FID);
  const ref = c.reference.integrated;
  assert.match(ref.id, /^F-BLOOM-ref1-[0-9a-f]{12}$/);
  assert.equal(readEvents(root).find((e) => e.seq === ref.approvalEvent).sourceSeq, seq);
  assert.ok(existsSync(path.join(root, approvedRel(FID), "bloom", "manifest.json")));
  assert.equal(existsSync(path.join(root, candidateRel(FID, 1))), false);
  assert.equal(verifyIntegratedReference(root, c, readEvents(root)).status, "pass");
  // tampering with a golden frame fails the verifier, however it was written
  writeFileSync(path.join(root, approvedRel(FID), "bloom", "f003.png"), "x");
  const v = verifyIntegratedReference(root, c, readEvents(root));
  assert.equal(v.status, "fail");
  assert.match(v.problems.join(), /f003\.png changed since the manifest/);
});

test("feature-checks run: the approved build passes; a sped-up animation and a reappearing node fail", async () => {
  const root = await proposed();
  await run([
    "approve",
    "--feature",
    FID,
    "--candidate",
    "1",
    "--source",
    String(ownerFeedback(root)),
    "--root",
    root,
  ]);
  const go = (cap, extra = []) =>
    checks(["run", "--feature", FID, "--root", root, ...extra], {
      inject: { ...inject(root, cap), engine: "godot", events: readEvents(root) },
    });
  const ok = await go(fakeCapture());
  assert.equal(ok.code, 0, ok.out);
  const rec = JSON.parse(
    readFileSync(path.join(root, ".playdreams/var/state/feature-verify.json"), "utf8"),
  ).featureChecks;
  assert.equal(rec.ok, true);
  assert.equal(rec.feature, FID);
  assert.equal(rec.referenceId, readContract(root, FID).reference.integrated.id);
  assert.match(rec.snapshotDigest, /^[0-9a-f]{64}$/);
  assert.ok(rec.ranAt);
  const fast = await go(fakeCapture({ durFrames: 5 }), ["--no-record"]);
  assert.equal(fast.code, 1);
  assert.match(fast.out, /FAIL bloom\.sequence/);
  const petal = await go(fakeCapture({ petal: true }), ["--no-record"]);
  assert.equal(petal.code, 1);
  assert.match(petal.out, /pixels differ/);
});

test("a scenario check without an approved reference is unverifiable", async () => {
  const root = makeProject();
  const r = await checks(["run", "--feature", FID, "--root", root, "--no-record"], {
    inject: { ...inject(root), engine: "godot", events: [] },
  });
  assert.equal(r.code, 2);
  assert.match(r.out, /no approved reference for scenario bloom/);
});

test("approve-asset records the file's sha256 and refuses a path outside the project", async () => {
  const root = makeProject();
  const seq = ownerFeedback(root);
  const outside = path.join(makeTempDir("pd-out-"), "x.png");
  writeFileSync(outside, "img");
  const bad = await run([
    "approve-asset",
    "--feature",
    FID,
    "--path",
    outside,
    "--source",
    String(seq),
    "--root",
    root,
  ]);
  assert.equal(bad.code, 1);
  assert.match(bad.err, /inside the project root/);
  const ok = await run([
    "approve-asset",
    "--feature",
    FID,
    "--path",
    "Game/scripts/streak.gd",
    "--source",
    String(seq),
    "--root",
    root,
  ]);
  assert.equal(ok.code, 0, ok.err);
  const a = readContract(root, FID).reference.assets[0];
  assert.equal(a.path, "Game/scripts/streak.gd");
  assert.match(a.sha256, /^[0-9a-f]{64}$/);
  assert.equal(readEvents(root).find((e) => e.seq === a.approvalEvent).kind, "asset-approved");
});

// --- approval is bound to its subject (the reference-proposed event) ---

const feedbackOn = (root, feature) =>
  appendEvents(root, [
    {
      kind: "feedback",
      feature,
      source: `artifact-thread:${feature}`,
      author: "owner",
      access: "owner",
      via: "hook",
      text: "approved",
    },
  ])[0].seq;
const approve = (root, src) =>
  run(["approve", "--feature", FID, "--candidate", "1", "--source", String(src), "--root", root]);

test("propose freezes the candidate in a reference-proposed event (digests, page path + sha)", async () => {
  const root = await proposed();
  const p = readEvents(root).find((e) => e.kind === "reference-proposed");
  assert.equal(p.candidate, 1);
  assert.match(p.scenarios.bloom, /^[0-9a-f]{64}$/);
  assert.match(p.page, /candidate-1\/review\.html$/);
  assert.match(p.pageSha256, /^[0-9a-f]{64}$/);
});

test("approve refuses owner feedback recorded before the proposal, or about another feature", async () => {
  const root = makeProject();
  const early = feedbackOn(root, FID);
  await run(["propose", "--feature", FID, "--scenario", "bloom", "--root", root], {
    inject: inject(root),
  });
  const before = await approve(root, early);
  assert.equal(before.code, 1);
  assert.match(before.err, /recorded before the proposal/);
  const other = await approve(root, feedbackOn(root, "F-OTHER"));
  assert.match(other.err, /feedback on F-OTHER, not F-BLOOM/);
  assert.equal(readEvents(root).filter((e) => e.kind === "reference-approved").length, 0);
});

test("approve refuses another approval event as its source", async () => {
  const root = await proposed();
  const [foreign] = appendEvents(root, [
    {
      kind: "reference-approved",
      feature: "F-OTHER",
      reference: "F-OTHER-ref1-x",
      sourceSeq: null,
      sourcePrompt: { at: new Date().toISOString() },
    },
  ]);
  const r = await approve(root, foreign.seq);
  assert.equal(r.code, 1);
  assert.match(r.err, /not hook-captured owner feedback/);
});

test("approve refuses a candidate changed after it was proposed, even with a consistent manifest", async () => {
  const root = await proposed();
  const dir = path.join(root, candidateRel(FID, 1));
  writeFileSync(path.join(dir, "bloom", "f002.png"), "swapped");
  const m = buildManifest(path.join(dir, "bloom"));
  writeFileSync(path.join(dir, "bloom", "manifest.json"), manifestText(m));
  const meta = JSON.parse(readFileSync(path.join(dir, "candidate.json"), "utf8"));
  meta.scenarios.bloom = sha256(manifestText(m));
  writeFileSync(path.join(dir, "candidate.json"), JSON.stringify(meta));
  const r = await approve(root, ownerFeedback(root));
  assert.equal(r.code, 1);
  assert.match(r.err, /differs from what was proposed/);
});

test("a traversal scenario name is refused at approve and by the verifier", async () => {
  const root = await proposed();
  appendEvents(root, [
    {
      kind: "reference-proposed",
      feature: FID,
      candidate: 1,
      scenarios: { "../../x": "a".repeat(64) },
    },
  ]);
  const r = await approve(root, ownerFeedback(root));
  assert.match(r.err, /invalid scenario name/);
  const c = readContract(root, FID);
  c.reference.integrated = {
    id: "r",
    commit: null,
    approvalEvent: 1,
    scenarios: { "../../etc": "a" },
  };
  const v = verifyIntegratedReference(root, c, readEvents(root));
  assert.equal(v.status, "fail");
  assert.match(v.problems.join(), /invalid scenario name/);
});

test("the verifier refuses a reference-approved row that names no proposal (e.g. a raw CLI append)", async () => {
  const root = await proposed();
  await approve(root, ownerFeedback(root));
  const c = readContract(root, FID);
  const [raw] = appendEvents(root, [
    {
      kind: "reference-approved",
      feature: FID,
      reference: c.reference.integrated.id,
      sourceSeq: ownerFeedback(root),
      sourcePrompt: null,
    },
  ]);
  c.reference.integrated.approvalEvent = raw.seq;
  const v = verifyIntegratedReference(root, c, readEvents(root));
  assert.equal(v.status, "fail");
  assert.match(v.problems.join(), /names no reference-proposed event/);
});

test("approve-asset refuses feedback about another feature", async () => {
  const root = makeProject();
  const r = await run([
    "approve-asset",
    "--feature",
    FID,
    "--path",
    "Game/scripts/streak.gd",
    "--source",
    String(feedbackOn(root, "F-OTHER")),
    "--root",
    root,
  ]);
  assert.equal(r.code, 1);
  assert.match(r.err, /must be owner feedback on F-BLOOM/);
});

// --- round 2: approval token, proposal window, frozen review page ---

const quoteApprove = (root, words) =>
  run(["approve", "--feature", FID, "--candidate", "1", "--source-quote", "@-", "--root", root], {
    readStdin: () => words,
  });

test("feedback must name the candidate (approval token); a generic yes is refused", async () => {
  const root = await proposed();
  const r = await approve(root, ownerFeedback(root, "yes, looks great"));
  assert.equal(r.code, 1);
  assert.match(r.err, /does not contain "approve F-BLOOM\/candidate-1"/);
});

test("feedback recorded after a newer proposal cannot approve the older candidate", async () => {
  const root = await proposed();
  await run(["propose", "--feature", FID, "--scenario", "bloom", "--root", root], {
    inject: inject(root),
  });
  const r = await approve(root, ownerFeedback(root));
  assert.match(r.err, /came after a newer proposal/);
});

test("--source-quote: the owner's prompt must contain the token; a matched generic 'yes' is refused", async () => {
  const root = await proposed();
  recordPrompt(root, { prompt: "yes" });
  const generic = await quoteApprove(root, "yes");
  assert.equal(generic.code, 1);
  assert.match(generic.err, /must contain "approve F-BLOOM\/candidate-1"/);
  recordPrompt(root, { prompt: "Looks right. approve F-BLOOM/candidate-1" });
  const ok = await quoteApprove(root, "approve F-BLOOM/candidate-1");
  assert.equal(ok.code, 0, ok.err);
  const c = readContract(root, FID);
  const ev = readEvents(root).find((e) => e.seq === c.reference.integrated.approvalEvent);
  assert.equal(ev.approvalToken, "approve F-BLOOM/candidate-1");
  assert.equal(verifyIntegratedReference(root, c, readEvents(root)).status, "pass");
});

test("approve refuses a review page changed after the proposal", async () => {
  const root = await proposed();
  writeFileSync(path.join(root, candidateRel(FID, 1), "review.html"), "<p>different</p>");
  const r = await approve(root, ownerFeedback(root));
  assert.match(r.err, /review page differs from the one proposed/);
});

// --- the approval token is a whole line, never a substring ---

test("hasToken: whole line only — candidate-12 and a negated sentence do not match", () => {
  const t = "approve F-X/candidate-1";
  assert.equal(hasToken("approve F-X/candidate-12", t), false);
  assert.equal(hasToken("don't approve F-X/candidate-1", t), false);
  assert.equal(hasToken("approve F-X/candidate-1 later, not now", t), false);
  assert.equal(hasToken("Looks good.\n  APPROVE   f-x/candidate-1  \r\nthanks", t), true);
});

test("feedback naming candidate-12 or negating the token cannot approve candidate-1", async () => {
  const root = await proposed();
  for (const words of [`approve ${FID}/candidate-12`, `don't approve ${FID}/candidate-1`]) {
    const r = await approve(root, ownerFeedback(root, words));
    assert.equal(r.code, 1, words);
    assert.match(r.err, /as a line on its own/);
  }
  const ok = await approve(
    root,
    ownerFeedback(root, `Checked the frames.\napprove ${FID}/candidate-1\nnice`),
  );
  assert.equal(ok.code, 0, ok.err);
});

test("--source-quote: a quoted negation containing the token is refused", async () => {
  const root = await proposed();
  recordPrompt(root, { prompt: `don't approve ${FID}/candidate-1` });
  const r = await quoteApprove(root, `don't approve ${FID}/candidate-1`);
  assert.equal(r.code, 1);
  assert.match(r.err, /as a line on its own/);
});
