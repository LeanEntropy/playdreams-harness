import assert from "node:assert/strict";
import * as nodeFs from "node:fs";
import { mkdirSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadIndex, registryPaths } from "./art-registry.mjs";
import { isMediaPath } from "./art-registry-media.mjs";
import { recordArt } from "./art-registry-record.mjs";
import { scanArt } from "./art-registry-scan.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";

const png = (fill = 7, w = 2, h = 2) =>
  encodePng({ width: w, height: h, data: Buffer.alloc(w * h * 4, fill) });
const svg = (n = 1) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" data-n="${n}"/>`);

function put(root, rel, buf) {
  mkdirSync(join(root, rel, ".."), { recursive: true });
  writeFileSync(join(root, rel), buf);
}

function repo(files = {}, config = { gameDir: "Game", gameDirMode: "subdir" }) {
  const root = makeTempDir("art-scan-");
  put(root, ".playdreams/config.json", Buffer.from(JSON.stringify(config)));
  for (const [rel, buf] of Object.entries(files)) put(root, rel, buf);
  return root;
}

// Counts directory reads and media-file reads (a media read is a hash).
function spyFs() {
  const counts = { readdir: 0, hash: 0 };
  const fsLike = {
    ...nodeFs,
    readdirSync: (...a) => {
      counts.readdir++;
      return nodeFs.readdirSync(...a);
    },
    readFileSync: (p, ...a) => {
      if (isMediaPath(String(p))) counts.hash++;
      return nodeFs.readFileSync(p, ...a);
    },
  };
  return { fsLike, counts };
}

function snapshot(dir, base = dir, out = new Map()) {
  let entries = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const abs = join(dir, e.name);
    if (e.isDirectory()) snapshot(abs, base, out);
    else {
      const st = statSync(abs);
      const rel = abs.slice(base.length + 1).replaceAll("\\", "/");
      out.set(rel, `${st.size}:${st.mtimeMs}:${readFileSync(abs).toString("base64")}`);
    }
  }
  return out;
}

const changed = (a, b) => [...b.keys()].filter((k) => a.get(k) !== b.get(k));
const livePaths = (root) =>
  [...loadIndex(root).records.values()]
    .filter((r) => !r.supersededBy)
    .map((r) => r.file.path)
    .sort();

test("a first full scan registers every media file outside excluded dirs as observed", () => {
  const root = repo({
    "art/a.png": png(1),
    "Game/sprites/b.png": png(2),
    "docs/c.svg": svg(),
    "node_modules/x/d.png": png(3),
    "Game/.godot/e.png": png(4),
    "notes.txt": Buffer.from("x"),
  });
  const r = scanArt(root, { full: true });
  assert.equal(r.complete, true);
  assert.deepEqual(r.added.map((a) => a.file.path).sort(), [
    "Game/sprites/b.png",
    "art/a.png",
    "docs/c.svg",
  ]);
  for (const a of r.added) assert.equal(a.origin, "unknown");
  assert.deepEqual(livePaths(root), ["Game/sprites/b.png", "art/a.png", "docs/c.svg"]);
});

test("a second non-full scan with no change reads no directory and hashes no file", () => {
  const root = repo({ "art/a.png": png(1), "art/sub/b.png": png(2), "docs/c.svg": svg() });
  scanArt(root, { full: true });
  const { fsLike, counts } = spyFs();
  const r = scanArt(root, { fsLike });
  assert.deepEqual(r.added, []);
  assert.equal(counts.readdir, 0);
  assert.equal(counts.hash, 0);
});

test("a new file in a changed dir is added by a non-full scan", () => {
  const root = repo({ "art/a.png": png(1) });
  scanArt(root, { full: true });
  put(root, "art/b.png", png(2));
  const r = scanArt(root);
  assert.deepEqual(
    r.added.map((a) => a.file.path),
    ["art/b.png"],
  );
});

test("a pending-authored line turns the new svg into created/hand-authored with its actor", () => {
  const root = repo({ "art/a.png": png(1) });
  scanArt(root, { full: true });
  const actor = { type: "human", name: "cli", via: "cli", sessionId: null };
  const line = { path: "art/logo.svg", actor, at: "2026-11-14T00:00:00.000Z" };
  put(root, ".playdreams/var/art/registry/pending-authored.jsonl", `${JSON.stringify(line)}\n`);
  put(root, "art/logo.svg", svg(9));
  const r = scanArt(root);
  assert.equal(r.added.length, 1);
  const rec = loadIndex(root).records.get(r.added[0].artId);
  assert.equal(rec.origin, "hand-authored");
  assert.deepEqual(rec.actor, actor);
  const left = readFileSync(registryPaths(root).pendingAuthored, "utf8").trim();
  assert.equal(left, "");
});

test("an in-place overwrite with the dir mtime restored is caught by a non-full scan", () => {
  const root = repo({ "art/a.png": png(1) });
  const first = scanArt(root, { full: true });
  const oldId = first.added[0].artId;
  const dir = statSync(join(root, "art"));
  writeFileSync(join(root, "art/a.png"), png(5, 3, 3));
  utimesSync(join(root, "art"), dir.atime, dir.mtime);
  const r = scanArt(root);
  assert.equal(r.superseded.length, 1);
  assert.equal(r.superseded[0].artId, oldId);
  assert.equal(r.superseded[0].path, "art/a.png");
  assert.equal(r.added.length, 1);
  assert.equal(r.added[0].supersedes, oldId);
  assert.equal(loadIndex(root).records.get(oldId).supersededBy, r.added[0].artId);
});

test("a deleted file is reported missing", () => {
  const root = repo({ "art/a.png": png(1), "art/b.png": png(2) });
  scanArt(root, { full: true });
  nodeFs.rmSync(join(root, "art/b.png"));
  const r = scanArt(root);
  assert.deepEqual(r.missing, ["art/b.png"]);
});

test("a 24-member set: no standalone records, a changed member supersedes, a deleted one is missing", () => {
  const files = {};
  for (let i = 1; i <= 24; i++) files[`art/run/f_${String(i).padStart(2, "0")}.png`] = png(i);
  const root = repo(files);
  const { artId: setId } = recordArt(root, {
    files: Object.keys(files),
    origin: "rendered",
    kind: "set",
  });
  assert.ok(setId);
  assert.deepEqual(scanArt(root, { full: true }).added, []);
  assert.deepEqual(scanArt(root).added, []);
  writeFileSync(join(root, "art/run/f_05.png"), png(99, 4, 4));
  const r = scanArt(root);
  assert.equal(r.added.length, 1);
  assert.equal(r.added[0].file.path, "art/run/f_05.png");
  assert.equal(r.added[0].supersedes, setId);
  nodeFs.rmSync(join(root, "art/run/f_07.png"));
  assert.deepEqual(scanArt(root).missing, ["art/run/f_07.png"]);
});

test("budgetMs 0 returns complete:false without throwing", () => {
  const root = repo({ "art/a.png": png(1) });
  const r = scanArt(root, { full: true, budgetMs: 0 });
  assert.equal(r.complete, false);
});

test("a half budget resumes from verifyCursor: two runs verify every file once", () => {
  const files = {};
  for (let i = 0; i < 10; i++) files[`art/f${i}.png`] = png(i);
  const root = repo(files);
  scanArt(root, { full: true });
  for (const rel of Object.keys(files)) writeFileSync(join(root, rel), png(50, 3, 3));
  let t = 0;
  const now = () => t++;
  const r1 = scanArt(root, { budgetMs: 6, now });
  assert.equal(r1.complete, false);
  assert.ok(r1.superseded.length > 0 && r1.superseded.length < 10);
  const r2 = scanArt(root, { now });
  assert.equal(r2.complete, true);
  const all = [...r1.superseded, ...r2.superseded].map((s) => s.path);
  assert.equal(all.length, 10);
  assert.deepEqual([...all].sort(), Object.keys(files).sort());
  assert.equal(r2.superseded[0].path, Object.keys(files).sort()[r1.superseded.length]);
});

test("a non-ASCII filename with spaces maps to one record across two scans", () => {
  const rel = "art/héros ü 1.png";
  const root = repo({ [rel]: png(1) });
  scanArt(root, { full: true });
  scanArt(root, { full: true });
  scanArt(root);
  const recs = [...loadIndex(root).records.values()].filter((r) => r.file.path === rel);
  assert.equal(recs.length, 1);
});

test("nothing is written under gameDir", () => {
  const root = repo({ "Game/art/a.png": png(1), "Game/project.godot": Buffer.from("x") });
  const before = snapshot(join(root, "Game"));
  scanArt(root, { full: true });
  put(root, "art/new.png", png(2));
  scanArt(root);
  assert.deepEqual(snapshot(join(root, "Game")), before);
});

test("repo-root mode: every write lands under .playdreams/var/art/ or the fallback journal", () => {
  const root = repo(
    { "art/a.png": png(1), "sprites/b.png": png(2), "project.godot": Buffer.from("x") },
    { gameDir: ".", gameDirMode: "repo-root" },
  );
  const before = snapshot(root);
  scanArt(root, { full: true });
  put(root, "sprites/c.png", png(3));
  const mid = snapshot(root);
  writeFileSync(join(root, "art/a.png"), png(4, 3, 3));
  scanArt(root);
  const after = snapshot(root);
  const writes = [...changed(before, mid), ...changed(mid, after)].filter(
    (p) => p !== "sprites/c.png" && p !== "art/a.png",
  );
  assert.ok(writes.length > 0);
  for (const p of writes)
    assert.ok(
      p.startsWith(".playdreams/var/art/") || p === ".playdreams/var/art-registry-failures.jsonl",
      `unexpected write: ${p}`,
    );
});
