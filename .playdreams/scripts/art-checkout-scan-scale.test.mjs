// The census at scale, on an in-memory fs that counts every operation (5,000 files).
import assert from "node:assert/strict";
import { dirname } from "node:path";
import { test } from "node:test";
import { scanCheckout } from "./art-checkout-scan.mjs";

const norm = (p) => String(p).replace(/\\/g, "/").replace(/\/+$/, "");
const enoent = (p) => Object.assign(new Error(`ENOENT: ${p}`), { code: "ENOENT" });

function memFs(files, clock) {
  const nodes = new Map(); // path → { dir: true, kids: Set, mtimeMs } | { data, mtimeMs }
  const counts = { stat: 0, readdir: 0, hash: 0, writes: [] };
  const ensureDir = (p) => {
    const k = norm(p);
    if (nodes.has(k)) return nodes.get(k);
    const node = { dir: true, kids: new Set(), mtimeMs: 1 };
    nodes.set(k, node);
    const up = norm(dirname(k));
    if (up !== k) ensureDir(up).kids.add(k.slice(up.length + 1));
    return node;
  };
  const setFile = (p, data) => {
    const k = norm(p);
    const parent = ensureDir(dirname(k));
    if (!nodes.has(k)) parent.mtimeMs++;
    parent.kids.add(k.slice(norm(dirname(k)).length + 1));
    nodes.set(k, { data: Buffer.from(data), mtimeMs: clock.t });
  };
  for (const [p, d] of Object.entries(files)) setFile(p, d);
  const stat = (p) => {
    counts.stat++;
    const n = nodes.get(norm(p));
    if (!n) throw enoent(p);
    return {
      isFile: () => !n.dir,
      isDirectory: () => Boolean(n.dir),
      size: n.dir ? 0 : n.data.length,
      mtimeMs: n.mtimeMs,
    };
  };
  const fsLike = {
    statSync: stat,
    lstatSync: stat,
    readdirSync: (p) => {
      counts.readdir++;
      const n = nodes.get(norm(p));
      if (!n?.dir) throw enoent(p);
      return [...n.kids].map((name) => {
        const kid = nodes.get(`${norm(p)}/${name}`);
        return { name, isFile: () => !kid.dir, isDirectory: () => Boolean(kid.dir) };
      });
    },
    readFileSync: (p, enc) => {
      const n = nodes.get(norm(p));
      if (!n || n.dir) throw enoent(p);
      if (!norm(p).endsWith(".json")) {
        counts.hash++;
        clock.t += 1; // hashing costs 1 ms of fake time
      }
      return enc ? n.data.toString(enc) : n.data;
    },
    writeFileSync: (p, d) => {
      counts.writes.push(norm(p));
      setFile(p, d);
    },
    renameSync: (a, b) => {
      const n = nodes.get(norm(a));
      if (!n) throw enoent(a);
      setFile(b, n.data);
      fsLike.rmSync(a);
    },
    rmSync: (p) => {
      const k = norm(p);
      nodes.delete(k);
      nodes.get(norm(dirname(k)))?.kids.delete(k.slice(norm(dirname(k)).length + 1));
    },
    mkdirSync: (p) => ensureDir(p),
  };
  return { fsLike, counts, setFile };
}

const HOME = "/mem/home";
const CTX = { gameDir: "Game", gameDirMode: "subdir", devRepo: false };

function bigTree() {
  const files = {};
  for (let i = 0; i < 5000; i++)
    files[`${HOME}/art/d${String(i % 50).padStart(2, "0")}/f${i}.png`] = `v${i}`;
  return files;
}

test("5,000 files: cold hashes each once; warm is stat-only with no hash and no readdir", () => {
  const clock = { t: 1000 };
  const { fsLike, counts } = memFs(bigTree(), clock);
  const opts = { ctx: CTX, fsLike, now: () => clock.t };
  const cold = scanCheckout(HOME, { id: "w-main", root: HOME }, opts);
  assert.equal(cold.complete, true);
  assert.equal(cold.files.size, 5000);
  assert.equal(counts.hash, 5000);
  Object.assign(counts, { stat: 0, readdir: 0, hash: 0, writes: [] });
  const warm = scanCheckout(HOME, { id: "w-main", root: HOME }, opts);
  assert.equal(warm.complete, true);
  assert.equal(warm.changed, false);
  assert.equal(counts.hash, 0);
  assert.equal(counts.readdir, 0);
  assert.ok(counts.stat <= 5000 + 52, `stat count ${counts.stat}`);
});

test("5,000 files under a budget: resumes across calls, every call progresses", () => {
  const clock = { t: 1000 };
  const { fsLike, counts } = memFs(bigTree(), clock);
  let calls = 0;
  let last = 0;
  let r;
  do {
    calls++;
    const deadline = clock.t + 100;
    r = scanCheckout(
      HOME,
      { id: "w-main", root: HOME },
      { ctx: CTX, fsLike, now: () => clock.t, deadline },
    );
    assert.ok(counts.hash > last || r.complete, `call ${calls} made no progress`);
    last = counts.hash;
  } while (!r.complete && calls < 500);
  assert.equal(r.complete, true);
  assert.ok(calls >= 40, `expected the budget to split the work, got ${calls} calls`);
  assert.equal(r.files.size, 5000);
  assert.equal(counts.hash, 5000, "no file hashed twice across resumed calls");
  const outside = counts.writes.filter(
    (p) => !p.startsWith(`${HOME}/.playdreams/var/art/registry/checkouts/w-main.scan.json`),
  );
  assert.deepEqual(outside, []);
});

test("5,000 files: one edited and one added file cost two hashes", () => {
  const clock = { t: 1000 };
  const { fsLike, counts, setFile } = memFs(bigTree(), clock);
  const opts = { ctx: CTX, fsLike, now: () => clock.t };
  scanCheckout(HOME, { id: "w-main", root: HOME }, opts);
  counts.hash = 0;
  clock.t += 10;
  setFile(`${HOME}/art/d07/f7.png`, "edited");
  setFile(`${HOME}/art/d07/new.png`, "new");
  const r = scanCheckout(HOME, { id: "w-main", root: HOME }, opts);
  assert.equal(counts.hash, 2);
  assert.equal(r.changed, true);
  assert.equal(r.files.size, 5001);
});
