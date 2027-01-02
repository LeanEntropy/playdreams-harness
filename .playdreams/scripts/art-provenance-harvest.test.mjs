// Provenance carry-over (plan 2026-11-18 §9.5, Task 14) on git's on-disk worktree layout (no real
// git): a record made in a linked checkout is harvested into the home at once and from its log on
// read, then adopted by the canonical scan when the bytes reach the primary tree — after the
// worktree is gone too — as the same record, a copy-of, a hand-authored claim, or one enrichment
// of an earlier observed record. Malformed lines and unsafe blobs are skipped; the harvest is capped.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { decide } from "../hooks/art-actor-gate.mjs";
import { writeAtomic } from "./art-checkout-git-io.mjs";
import { scanCheckout } from "./art-checkout-scan.mjs";
import { matchHarvest, parentNode } from "./art-provenance-adopt.mjs";
import {
  copyBlob,
  HARVEST_CAP,
  harvestCheckouts,
  harvestPath,
  readHarvest,
} from "./art-provenance-harvest.mjs";
import { appendEvent, loadIndex, pathKey, readEvents, registryPaths } from "./art-registry.mjs";
import { recordArt } from "./art-registry-record.mjs";
import { scanArt } from "./art-registry-scan.mjs";
import { checkoutIdFor, listCheckouts } from "./lib/art-project.mjs";
import { worktreeLayout } from "./lib/art-write-testkit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";

const A_ID = checkoutIdFor("agent-a1");
const B_ID = checkoutIdFor("agent-b2");
const png = (fill) => encodePng({ width: 2, height: 2, data: Buffer.alloc(16, fill) });
const sha = (b) => createHash("sha256").update(b).digest("hex");
const put = (root, rel, buf) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), buf);
};
const config = Buffer.from('{"gameDir":"Game","gameDirMode":"subdir"}');

/** The layout with a config everywhere and the discovered checkout list published in the home. */
function layout() {
  const L = worktreeLayout("art-harvest-");
  for (const r of [L.main, L.a, L.b]) put(r, ".playdreams/config.json", config);
  const list = listCheckouts(L.main, { runGit: L.runGit });
  writeAtomic(join(registryPaths(L.main).dir, "checkouts", "list.json"), {
    v: 1,
    signature: list.signature,
    checkouts: list.checkouts,
  });
  return L;
}
const generated = (root, rel, buf, extra = {}) => {
  put(root, rel, buf);
  return recordArt(root, {
    files: [join(root, rel)],
    origin: "generated",
    generator: { tool: "jen-generate", provider: "openai", model: "m" },
    prompt: { user: "a hero" },
    ...extra,
  }).artId;
};
const live = (root) => [...loadIndex(root).records.values()].filter((r) => !r.supersededBy);
const at = (root, rel) => live(root).find((r) => r.file.path === rel);

test("a record in a linked checkout lands in the home's harvest immediately", () => {
  const L = layout();
  const artId = generated(L.a, "art/hero.png", png(1));
  const h = readHarvest(L.main);
  assert.equal(h.length, 1);
  assert.equal(h[0].checkout, A_ID);
  assert.equal(h[0].event.artId, artId);
  assert.equal(h[0].event.file.path, "art/hero.png", "relative to its checkout");
  generated(L.main, "art/main.png", png(2));
  assert.equal(readHarvest(L.main).length, 1, "a primary-tree record is not harvested");
});

test("worktree removed before any read: the bytes in canonical adopt the record, then it drops", () => {
  const L = layout();
  const artId = generated(L.a, "art/hero.png", png(1));
  const original = readEvents(L.a).events[0];
  put(L.main, "art/hero.png", readFileSync(join(L.a, "art", "hero.png")));
  rmSync(L.a, { recursive: true, force: true });
  rmSync(join(L.main, ".git", "worktrees", "agent-a1"), { recursive: true, force: true });
  scanArt(L.main, { full: true });
  const rec = at(L.main, "art/hero.png");
  assert.equal(rec.artId, artId, "the original artId");
  assert.equal(rec.createdAt, original.at, "and its original time");
  assert.equal(rec.origin, "generated");
  assert.equal(rec.generator.tool, "jen-generate");
  assert.equal(readHarvest(L.main).length, 0, "adopted entries are dropped");
});

test("a record found only in a linked log on read is adopted, or upgrades an observed record", () => {
  const L = layout();
  // Written straight to A's log (a tool that does not harvest, or a git checkout of a branch).
  const ev = (rel, buf) => {
    put(L.a, rel, buf);
    const file = { path: rel, sha256: sha(buf) };
    return appendEvent(L.a, { type: "created", origin: "generated", file, label: rel }).artId;
  };
  const early = ev("art/early.png", png(3));
  put(L.main, "art/early.png", png(3));
  scanArt(L.main, { full: true });
  assert.equal(at(L.main, "art/early.png").artId, early);
  // Main saw this one first (observed); A's record turns up afterwards → one enriched event.
  put(L.main, "art/late.png", png(4));
  scanArt(L.main, { full: true });
  assert.equal(at(L.main, "art/late.png").origin, "unknown");
  const late = ev("art/late.png", png(4));
  scanArt(L.main, { full: true });
  scanArt(L.main, { full: true });
  const rec = at(L.main, "art/late.png");
  assert.equal(rec.origin, "generated");
  assert.equal(rec.label, "art/late.png");
  assert.deepEqual(rec.source, { kind: "harvested", artId: late });
  const enriched = readEvents(L.main).events.filter((e) => e.type === "enriched");
  assert.equal(enriched.length, 1, "upgraded once");
});

test("same bytes at two canonical paths: two records, one a copy-of", () => {
  const L = layout();
  const artId = generated(L.a, "art/hero.png", png(5));
  put(L.main, "art/hero.png", png(5));
  put(L.main, "art/copy/hero.png", png(5));
  scanArt(L.main, { full: true });
  assert.equal(at(L.main, "art/hero.png").artId, artId);
  const copy = at(L.main, "art/copy/hero.png");
  assert.notEqual(copy.artId, artId);
  assert.deepEqual(copy.source, { kind: "copy-of", artId });
  assert.equal(copy.origin, "generated");
});

test("competing harvest entries: the path match wins over an earlier sha-only match", () => {
  const s = "c".repeat(64);
  const entry = (artId, path, t) => ({
    kind: "event",
    checkout: A_ID,
    at: t,
    event: { type: "created", artId, at: t, origin: "generated", file: { path, sha256: s } },
  });
  const entries = [
    entry("a-elsewhere", "art/other.png", "2026-01-01T00:00:00.000Z"),
    entry("a-here", "art/hero.png", "2026-06-01T00:00:00.000Z"),
  ];
  const m = matchHarvest(entries, { key: pathKey("art/hero.png"), sha256: s });
  assert.equal(m.match, "path+sha");
  assert.equal(m.event.artId, "a-here");
  assert.equal(
    matchHarvest(entries, { key: pathKey("x.png"), sha256: s }).event.artId,
    "a-elsewhere",
  );
});

test("claim adoption: a Write into a nested worktree, session rooted in the primary tree", () => {
  const L = layout();
  const payload = (rel) => ({
    tool_name: "Write",
    agent_type: "jen",
    tool_input: { file_path: join(L.b, rel) },
  });
  assert.equal(decide(payload("art/drawn.png"), { root: L.main }).block, false);
  const [claim] = readHarvest(L.main);
  assert.deepEqual(
    { kind: claim.kind, path: claim.path, actor: claim.actor, checkout: claim.checkout },
    { kind: "claim", path: "art/drawn.png", actor: "agent:jen", checkout: B_ID },
    "relative to B, never .claude/worktrees/b/…",
  );
  put(L.b, "art/drawn.png", png(6));
  put(L.main, "art/drawn.png", png(6));
  scanArt(L.main, { full: true });
  const rec = at(L.main, "art/drawn.png");
  assert.equal(rec.origin, "hand-authored");
  assert.equal(rec.actor, "agent:jen");
  // A censused claim carries the sha256: other bytes at that path are not its file.
  decide(payload("art/other.png"), { root: L.main });
  put(L.b, "art/other.png", png(7));
  scanCheckout(L.main, { id: B_ID, root: L.b });
  harvestCheckouts(L.main, []);
  assert.equal(readHarvest(L.main)[0].sha256, sha(png(7)));
  put(L.main, "art/other.png", png(8));
  scanArt(L.main, { full: true });
  assert.equal(at(L.main, "art/other.png").origin, "unknown");
});

test("an unknown parent reads 'not in the project'", () => {
  const records = new Map([["a-1", { artId: "a-1", file: { path: "art/x.png" } }]]);
  assert.deepEqual(parentNode(records, "a-1"), { artId: "a-1", path: "art/x.png" });
  assert.equal(parentNode(records, "a-wt").status, "not in the project");
});

test("blob copy refuses traversal, link, junction and wrong hash; the harvest continues", () => {
  const L = layout();
  const good = Buffer.from("good ref");
  const blob = (root, bytes, name = `blobs/${sha(bytes)}.png`) => {
    put(registryPaths(root).dir, name, bytes);
    return name;
  };
  const ok = blob(L.a, good);
  const wrong = blob(L.a, Buffer.from("x"), `blobs/${"d".repeat(64)}.png`);
  assert.equal(copyBlob(L.a, L.main, "blobs/../../../../config.json"), false, "traversal");
  assert.equal(copyBlob(L.a, L.main, wrong), false, "wrong hash");
  // A junction (a dir symlink on POSIX) in place of the blobs dir.
  const other = makeTempDir("art-harvest-other-");
  const linkedBytes = Buffer.from("via a link");
  blob(other, linkedBytes);
  const j = makeTempDir("art-harvest-j-");
  mkdirSync(registryPaths(j).dir, { recursive: true });
  symlinkSync(
    join(registryPaths(other).dir, "blobs"),
    join(registryPaths(j).dir, "blobs"),
    "junction",
  );
  assert.equal(copyBlob(j, L.main, `blobs/${sha(linkedBytes)}.png`), false, "junction");
  try {
    const target = join(other, "loose.png");
    writeFileSync(target, linkedBytes);
    symlinkSync(target, join(registryPaths(L.a).dir, "blobs", `${sha(linkedBytes)}.png`));
    assert.equal(copyBlob(L.a, L.main, `blobs/${sha(linkedBytes)}.png`), false, "file link");
  } catch (e) {
    if (e.code !== "EPERM") throw e; // file symlinks need a privilege on Windows
  }
  // A record naming the good blob and the bad ones still harvests; only the good blob is copied.
  put(L.a, "art/r.png", png(9));
  appendEvent(L.a, {
    type: "created",
    origin: "generated",
    file: { path: "art/r.png", sha256: sha(png(9)) },
    refs: [{ role: "style", blob: ok }, { blob: wrong }, { blob: "blobs/../x.png" }],
  });
  assert.equal(
    harvestCheckouts(L.main, listCheckouts(L.main, { runGit: L.runGit }).checkouts).added,
    1,
  );
  assert.deepEqual(readFileSync(join(registryPaths(L.main).dir, ok)), good);
});

test("malformed linked events are skipped; the harvest keeps the newest HARVEST_CAP entries", () => {
  const L = layout();
  const checkouts = listCheckouts(L.main, { runGit: L.runGit }).checkouts;
  put(L.a, "art/v.png", png(10));
  appendEvent(L.a, {
    type: "created",
    origin: "generated",
    file: { path: "art/v.png", sha256: sha(png(10)) },
  });
  const log = registryPaths(L.a).events;
  const bad = {
    v: 1,
    type: "created",
    artId: "a-bad",
    origin: "x",
    file: { path: "y", sha256: "zz" },
  };
  writeFileSync(log, `not json\n${JSON.stringify(bad)}\n${readFileSync(log, "utf8")}`);
  assert.equal(harvestCheckouts(L.main, checkouts).added, 1);
  assert.equal(readHarvest(L.main).length, 1);
  const claims = [];
  for (let i = 0; i < HARVEST_CAP + 2; i++)
    claims.push(
      JSON.stringify({
        kind: "claim",
        path: `c/${i}.png`,
        actor: "orchestrator",
        at: `t${i}`,
        checkout: B_ID,
      }),
    );
  writeFileSync(harvestPath(L.main), `${claims.join("\n")}\n`);
  put(L.a, "art/w.png", png(11));
  appendEvent(L.a, {
    type: "created",
    origin: "generated",
    file: { path: "art/w.png", sha256: sha(png(11)) },
  });
  harvestCheckouts(L.main, checkouts);
  const h = readHarvest(L.main);
  assert.equal(h.length, HARVEST_CAP);
  assert.equal(h.at(-1).event?.file.path, "art/w.png", "the newest entry is kept");
  assert.equal(h[0].path, "c/3.png", "the oldest are dropped");
});

test("a malformed or half-deleted linked checkout never breaks the refresh", () => {
  const L = layout();
  // A: its log is a directory and its .git file is gone. B: a healthy record.
  mkdirSync(registryPaths(L.a).events, { recursive: true });
  rmSync(join(L.a, ".git"), { force: true });
  put(L.b, "art/ok.png", png(12));
  const file = { path: "art/ok.png", sha256: sha(png(12)) };
  const artId = appendEvent(L.b, { type: "created", origin: "generated", file }).artId;
  put(L.main, "art/ok.png", png(12));
  const r = scanArt(L.main, { full: true });
  assert.equal(r.error, undefined);
  assert.equal(at(L.main, "art/ok.png").artId, artId, "B is still adopted");
});
