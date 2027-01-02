// X0 known gaps (plan 2026-11-20 §6.9): the Studio host runs `refs migrate` once at start within a
// time budget (an unfinished run carries on next start), and pd_status lists the reference images
// kept out of the commit because they are above the cap (records with committed: false).
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { migrateRefs, overCapRefs, REFS_REL } from "../art-refs.mjs";
import { recordArt } from "../art-registry-record.mjs";
import { makeRepo, png } from "../lib/art-gallery-testkit.mjs";
import { pdTools } from "./pd-tools.mjs";
import { hostStartTasks } from "./studio-start-tasks.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");
const put = (root, rel, buf) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), buf);
};
const withRef = (root, rel, refBytes, fill) => {
  put(root, rel, png(fill));
  return recordArt(root, {
    files: [join(root, rel)],
    origin: "generated",
    generator: { tool: "jen-generate", provider: "openai", model: "m" },
    prompt: { user: "a hero", sent: "a hero" },
    refs: [{ role: "style", bytes: refBytes, mimeType: "image/png" }],
  }).artId;
};
const refsOf = (root) => {
  try {
    return readdirSync(join(root, REFS_REL)).sort();
  } catch {
    return [];
  }
};

/** An older project: two refs whose bytes only blobs/ holds. */
function olderProject() {
  const { repoRoot } = makeRepo("x0-start-");
  const a = png(51);
  const b = png(52);
  withRef(repoRoot, "Game/art/1.png", a, 1);
  withRef(repoRoot, "Game/art/2.png", b, 2);
  rmSync(join(repoRoot, REFS_REL), { recursive: true, force: true });
  return { repoRoot, names: [`${sha(a)}.png`, `${sha(b)}.png`].sort() };
}

test("the host start migrates refs once, within its budget", () => {
  const p = olderProject();
  const out = hostStartTasks(p.repoRoot, { repoRoot: p.repoRoot, deps: { sweep: () => ({}) } });
  assert.equal(out.refs.copied, 2);
  assert.deepEqual(refsOf(p.repoRoot), p.names);
  const off = olderProject();
  hostStartTasks(off.repoRoot, { refs: false, deps: { sweep: () => ({}) } });
  assert.deepEqual(refsOf(off.repoRoot), [], "only the real worker migrates");
});

test("a spent budget stops between refs and the next run carries on", () => {
  const p = olderProject();
  let t = 0;
  const now = () => t++; // every look at the clock costs 1 ms
  const first = migrateRefs(p.repoRoot, { deadline: 0, now });
  assert.equal(first.incomplete, true);
  assert.equal(refsOf(p.repoRoot).length, 1, "one ref, then the budget is spent");
  const second = migrateRefs(p.repoRoot, {});
  assert.equal(second.incomplete, undefined);
  assert.deepEqual(refsOf(p.repoRoot), p.names);
});

test("a failing chore never stops the host", () => {
  const boom = () => {
    throw new Error("no");
  };
  const out = hostStartTasks("/nowhere", { deps: { sweep: boom, migrate: boom } });
  assert.deepEqual(out, { sweep: null, refs: null });
});

test("pd_status lists the refs above the commit cap", () => {
  const { repoRoot } = makeRepo("x0-overcap-");
  put(
    repoRoot,
    ".playdreams/config.json",
    JSON.stringify({ artStudio: { refMaxCommitMB: 0.001 } }),
  );
  const big = randomBytes(4096);
  const artId = withRef(repoRoot, "Game/art/big.png", big, 3);
  withRef(repoRoot, "Game/art/small.png", png(60), 4);
  const rows = overCapRefs(repoRoot);
  assert.deepEqual(
    rows.map((r) => [r.sha256, r.records]),
    [[sha(big), [artId]]],
  );
  const status = pdTools({ getOverCapRefs: () => overCapRefs(repoRoot) })[0].handler();
  assert.deepEqual(
    status.refsOverCap.map((r) => r.sha256),
    [sha(big)],
  );
  assert.equal(pdTools({})[0].handler().refsOverCap, undefined, "absent when none");
});
