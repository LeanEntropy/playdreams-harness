// REAL temp dirs + REAL git: install() records per-file merge bases, then an update keeps a local
// edit upstream never touched, takes upstream over an untouched file, 3-way merges disjoint edits,
// and only falls back to the <file>.harness-new sidecar on a true conflict or when no base exists.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { before, test } from "node:test";
import { hashContent, install } from "./install-into.mjs";
import { BASE_MANIFEST_REL, writeBaseRecord } from "./lib/install-base.mjs";
import { createBaseApply } from "./lib/install-base-apply.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";

const S = ".playdreams/scripts";
const A = `${S}/a.mjs`; // upstream never changes it
const B = `${S}/b.mjs`; // both sides edit the same line
const C = `${S}/c.mjs`; // disjoint edits
const D = `${S}/d.mjs`; // unknown to stock-hashes in v2, untouched locally
const E = `${S}/e.mjs`; // added by the same-version re-release
const SEED = "autoloads/screenshot.gd";
const SEED_DST = `Game/${SEED}`;
const LAST_INSTALL = ".playdreams/var/state/last-install.json";

const L = (tag, c = "//") =>
  `${Array.from({ length: 10 }, (_, i) => `${c} ${tag} line ${i + 1}`).join("\n")}\n`;
const edit = (text, idx, line) => {
  const l = text.split("\n");
  l[idx] = line;
  return l.join("\n");
};
const lf = (t) => String(t).replace(/\r\n/g, "\n");
const git = (cwd, ...args) =>
  execFileSync("git", args, {
    windowsHide: true,
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
const gitInit = (dir) => {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Fixture");
  git(dir, "config", "user.email", "fixture@example.invalid");
  git(dir, "config", "core.autocrlf", "false");
  git(dir, "config", "commit.gpgsign", "false");
};
const commitAll = (dir, msg) => {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", msg);
  return git(dir, "rev-parse", "HEAD");
};
const put = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const read = (root, rel) => lf(readFileSync(join(root, rel), "utf8"));
const side = (root, rel) => existsSync(join(root, `${rel}.harness-new`));

const A1 = L("a");
const B1 = L("b");
const C1 = L("c");
const D1 = L("d");
const SEED1 = L("seed", "#");
const B2 = edit(B1, 1, "// b upstream");
const C2 = edit(C1, 8, "// c upstream");
const D2 = edit(D1, 4, "// d upstream");
const D3 = edit(D2, 6, "// d upstream again");
const E1 = L("e");

// Every historical hash (hash list per file), as gen-stock-hashes would ship it.
const writeSource = (src, version, files, stock) => {
  for (const [rel, text] of Object.entries(files)) put(src, rel, text);
  const managed = [...Object.keys(files), ".playdreams/template-manifest.json"];
  put(
    src,
    ".playdreams/template-manifest.json",
    `${JSON.stringify({ templateVersion: version, managed: { files: managed } }, null, 2)}\n`,
  );
  const hashes = Object.fromEntries(
    Object.entries(stock).map(([rel, texts]) => [rel, texts.map(hashContent)]),
  );
  put(src, ".playdreams/stock-hashes.json", `${JSON.stringify(hashes)}\n`);
  put(src, ".playdreams/seed-hashes.json", `${JSON.stringify({ [SEED]: [hashContent(SEED1)] })}\n`);
};

const R = {}; // ref -> checkout dir
let V1SHA;
before(() => {
  const src = makeTempDir("pd-ibf-src-");
  gitInit(src);
  const v1 = { [A]: A1, [B]: B1, [C]: C1, [D]: D1, [SEED]: SEED1 };
  writeSource(src, "1.0.0", v1, { [A]: [A1], [B]: [B1], [C]: [C1], [D]: [D1] });
  V1SHA = commitAll(src, "v1");
  git(src, "tag", "v1.0.0");
  const v2 = { ...v1, [B]: B2, [C]: C2, [D]: D2 };
  const stock2 = { [A]: [A1], [B]: [B1, B2], [C]: [C1, C2] }; // D deliberately absent
  writeSource(src, "2.0.0", v2, stock2);
  commitAll(src, "v2");
  git(src, "tag", "v2.0.0");
  writeSource(src, "2.0.0", { ...v2, [E]: E1 }, { ...stock2, [E]: [E1] });
  commitAll(src, "v2 re-release");
  git(src, "tag", "v2.0.0-b");
  writeSource(src, "3.0.0", { ...v2, [E]: E1, [D]: D3 }, { ...stock2, [E]: [E1] });
  commitAll(src, "v3");
  git(src, "tag", "v3.0.0");
  for (const ref of ["v1.0.0", "v2.0.0", "v2.0.0-b", "v3.0.0"]) {
    const dir = makeTempDir(`pd-ibf-${ref}-`);
    rmSync(dir, { recursive: true, force: true });
    execFileSync("git", ["-c", "core.autocrlf=false", "clone", "-q", src, dir], {
      windowsHide: true,
      stdio: "ignore",
    });
    git(dir, "-c", "advice.detachedHead=false", "checkout", "-q", ref);
    R[ref] = dir;
  }
});

const run = (ref, targetRoot) =>
  install({
    sourceRoot: R[ref],
    targetRoot,
    gameDir: "Game",
    engine: "godot",
    migrateExternal: false,
    gitTracked: () => [],
  });

// A target installed at v1, committed, then locally patched.
const patchedTarget = ({ repo = true } = {}) => {
  const t = makeTempDir("pd-ibf-tgt-");
  if (repo) gitInit(t);
  run("v1.0.0", t);
  if (repo) commitAll(t, "install v1");
  put(t, A, edit(A1, 1, "// a local"));
  put(t, B, edit(B1, 1, "// b local"));
  put(t, C, edit(C1, 0, "// c local"));
  put(t, SEED_DST, edit(SEED1, 2, "# seed local"));
  if (repo) commitAll(t, "local patches");
  return t;
};

test("v1 install records a base for every recorded-scope file, keyed by dest path", () => {
  const t = makeTempDir("pd-ibf-fresh-");
  gitInit(t);
  run("v1.0.0", t);
  const m = JSON.parse(read(t, BASE_MANIFEST_REL));
  assert.equal(m.schema, 1);
  assert.equal(m.version, "1.0.0");
  assert.equal(m.commit, V1SHA);
  assert.deepEqual(Object.keys(m.files), [A, B, C, D, SEED_DST].sort());
  assert.equal(m.files[A], hashContent(A1));
  assert.equal(m.files[SEED_DST], hashContent(SEED1));
  const last = JSON.parse(read(t, LAST_INSTALL));
  assert.equal(typeof last.at, "string");
  assert.equal(last.written[A], hashContent(A1));
  assert.equal(last.written[SEED_DST], hashContent(SEED1));
});

test("v2 update: keep-local, conflict sidecar, clean merge, take-upstream for unknown", () => {
  const t = patchedTarget();
  const r = run("v2.0.0", t);
  // unchanged upstream + patched → project bytes kept, no sidecar
  assert.equal(read(t, A), edit(A1, 1, "// a local"));
  assert.ok(!side(t, A));
  assert.ok(r.keptLocal.includes(A));
  assert.ok(!r.customizedManaged.includes(A));
  // customized seed upstream did not change → kept, no sidecar, not "customized"
  assert.ok(r.keptLocal.includes(SEED));
  assert.ok(!side(t, SEED_DST));
  assert.ok(!r.customized.includes(SEED));
  // same line both sides → today's sidecar
  assert.ok(side(t, B));
  assert.ok(r.customizedManaged.includes(B));
  assert.equal(read(t, B), edit(B1, 1, "// b local"));
  // disjoint → merged in place
  const c = read(t, C);
  assert.ok(c.includes("// c local") && c.includes("// c upstream"), c);
  assert.ok(!side(t, C));
  assert.ok(r.mergedClean.includes(C));
  assert.ok(!r.customizedManaged.includes(C));
  // unknown to stock-hashes, but unchanged from base → upstream taken
  assert.equal(read(t, D), D2);
  assert.ok(!side(t, D));
  assert.ok(!r.unknownManaged.includes(D));
  assert.ok(r.refreshed.includes(D));
  const m = JSON.parse(read(t, BASE_MANIFEST_REL));
  assert.equal(m.files[A], hashContent(A1));
  assert.equal(m.files[B], hashContent(B1), "a conflicted file keeps its old base");
  assert.equal(m.pending[B], hashContent(B2), "and its sidecar's upstream bytes are pending");
  assert.equal(m.files[C], hashContent(C2));
  assert.equal(m.files[D], hashContent(D2));
  const last = JSON.parse(read(t, LAST_INSTALL));
  assert.equal(last.written[C], hashContent(c));
  assert.equal(last.written[D], hashContent(D2));
  assert.ok(!(A in last.written), "a kept-local file was not written");

  // same-version re-release, then v3: untouched-upstream files stay sidecar-free. Deleting B's
  // sidecar is the project's hand resolution ("kept mine"): it is recorded, never re-offered.
  rmSync(join(t, `${B}.harness-new`));
  commitAll(t, "update v2");
  const r2 = run("v2.0.0-b", t);
  for (const rel of [A, C]) {
    assert.ok(!side(t, rel), `${rel} sidecar on re-update`);
    assert.ok(r2.keptLocal.includes(rel), `${rel} kept on re-update`);
  }
  assert.deepEqual(r2.handResolved, [B]);
  assert.ok(!side(t, B), "a hand-resolved conflict is not offered again");
  assert.equal(read(t, B), edit(B1, 1, "// b local"), "its bytes are the project's");
  const m2 = JSON.parse(read(t, BASE_MANIFEST_REL));
  assert.equal(m2.files[B], hashContent(B2), "its base is the upstream bytes the sidecar carried");
  assert.equal(m2.pending, undefined);
  commitAll(t, "update v2b");
  const r3 = run("v3.0.0", t);
  assert.ok(!side(t, C), "merged file whose upstream did not change: no sidecar");
  assert.ok(r3.keptLocal.includes(C));
  assert.equal(read(t, C), c);
  assert.equal(read(t, D), D3);
});

test("hand merge + deleted sidecar: the next update with an unrelated upstream change is clean", () => {
  const t = patchedTarget();
  run("v2.0.0", t);
  const merged = edit(edit(B1, 1, "// b local"), 2, "// b upstream, merged by hand");
  put(t, B, merged);
  rmSync(join(t, `${B}.harness-new`));
  const r = run("v2.0.0-b", t); // adds E only
  assert.deepEqual(r.handResolved, [B]);
  assert.ok(!side(t, B), "no sidecar for the hand-merged file");
  assert.equal(read(t, B), merged, "the hand merge is untouched");
  assert.ok(r.keptLocal.includes(B));
});

test("a sidecar still present at the next update keeps the old base", () => {
  const t = patchedTarget();
  run("v2.0.0", t);
  const r = run("v2.0.0-b", t);
  assert.deepEqual(r.handResolved, []);
  assert.ok(side(t, B), "still unresolved: offered again");
  const m = JSON.parse(read(t, BASE_MANIFEST_REL));
  assert.equal(m.files[B], hashContent(B1));
  assert.equal(m.pending[B], hashContent(B2));
});

test("an old-shape record with no pending behaves as before (deleted sidecar is re-offered)", () => {
  const t = patchedTarget();
  run("v2.0.0", t);
  const m = JSON.parse(read(t, BASE_MANIFEST_REL));
  delete m.pending;
  put(t, BASE_MANIFEST_REL, `${JSON.stringify(m, null, 2)}\n`);
  rmSync(join(t, `${B}.harness-new`));
  const r = run("v2.0.0-b", t);
  assert.deepEqual(r.handResolved, []);
  assert.ok(side(t, B), "no pending entry: the conflict is offered again, as before");
  assert.equal(JSON.parse(read(t, BASE_MANIFEST_REL)).files[B], hashContent(B1));
});

// install's decide over a recorded base: "already contains theirs" before any merge.
const decideOver = (rel, { base, ours, theirs }) => {
  const t = makeTempDir("pd-ibf-dec-");
  writeBaseRecord(t, {
    version: "1",
    commit: null,
    files: { [rel]: hashContent(base) },
    blobs: new Map([[hashContent(base), base]]),
  });
  const ba = createBaseApply({
    sourceRoot: t,
    targetRoot: t,
    stockHashes: {},
    seedHashes: {},
    hash: hashContent,
    inManagedHashScope: () => true,
  });
  return ba.decide(rel, rel, ours, theirs);
};
const lines = (l) => `${l.join("\n")}\n`;
const SB = Array.from({ length: 10 }, (_, i) => `export const v${i} = ${i};`);
const ST = SB.map((l, i) => (i === 5 ? "export const v5 = 'upstream';" : l));
const SO = ST.map((l, i) => (i === 1 ? "export const v1 = 'mine';" : l));

test("decide: a file already holding upstream's change is keep-local (subsumed), never merged", () => {
  const d = decideOver(A, { base: lines(SB), ours: lines(SO), theirs: lines(ST) });
  assert.equal(d.verdict, "keep-local");
  assert.equal(d.subsumed, true);
  const mcp = decideOver(".mcp.json", {
    base: lines(SB),
    ours: lines(SO),
    theirs: lines(ST),
  });
  assert.notEqual(mcp.subsumed, true, ".mcp.json is never settled as subsumed");
});

test("decide: the two-function case is not subsumed; a duplicated clean merge is a conflict", () => {
  const base = ["function alpha() {", "  start();", "}", "function beta() {"];
  const tail = ["  if (!ready) {", "    warmUp();", "  }", "  start();", "}"];
  const theirs = ["function alpha() {", ...tail, ...base.slice(3), ...tail];
  const ours = [...base, ...tail.slice(0, 3), "  startFast();", "}"];
  const two = decideOver(A, {
    base: lines([...base, ...tail]),
    ours: lines(ours),
    theirs: lines(theirs),
  });
  assert.notEqual(two.subsumed, true);
  assert.notEqual(two.verdict, "keep-local");
  const block = Array.from({ length: 8 }, (_, i) => `  step${i}();`);
  const b2 = ["function a() {", "  a0();", "}", "function b() {", "  b0();", "}"];
  const dup = decideOver(A, {
    base: lines(b2),
    ours: lines([...b2.slice(0, 5), ...block, "}"]),
    theirs: lines(["function a() {", "  a0();", ...block, "}", ...b2.slice(3)]),
  });
  assert.equal(dup.verdict, "conflict", "one block landing twice is never a clean merge");
});

test("install reports a subsumed file as alreadyMerged, with theirs as its new base", () => {
  const t = patchedTarget();
  // The project already applied v2's C change (plus its own patch), with a v1 base.
  const cAll = edit(edit(C1, 0, "// c local"), 8, "// c upstream");
  put(t, C, cAll);
  commitAll(t, "took upstream's c by hand");
  const r = run("v2.0.0", t);
  assert.ok(r.alreadyMerged.includes(C), JSON.stringify(r.alreadyMerged));
  assert.ok(!r.mergedClean.includes(C) && !r.keptLocal.includes(C));
  assert.ok(!side(t, C));
  assert.equal(read(t, C), cAll, "never written");
  assert.equal(JSON.parse(read(t, BASE_MANIFEST_REL)).files[C], hashContent(C2));
});

test("legacy target (no base manifest) resolves its base from harness-version commit", () => {
  const t = patchedTarget({ repo: false });
  rmSync(join(t, BASE_MANIFEST_REL));
  rmSync(join(t, ".playdreams/template-manifest.json"));
  put(t, ".playdreams/harness-version.json", JSON.stringify({ version: "1.0.0", commit: V1SHA }));
  const r = run("v2.0.0", t);
  assert.ok(r.keptLocal.includes(A));
  assert.ok(!side(t, A));
  assert.equal(read(t, A), edit(A1, 1, "// a local"));
  assert.ok(r.mergedClean.includes(C));
  assert.ok(side(t, B));
  const m = JSON.parse(read(t, BASE_MANIFEST_REL));
  assert.equal(m.files[B], hashContent(B1), "legacy conflict records the resolved base");
  assert.equal(lf(readFileSync(join(t, ".playdreams/install-base/blobs", m.files[B]))), B1);
});

test("legacy target after a Git rollback: the newer commit still recorded is no merge base", () => {
  const t = patchedTarget({ repo: false });
  rmSync(join(t, BASE_MANIFEST_REL));
  const commit = git(R["v2.0.0"], "rev-parse", "HEAD");
  put(t, ".playdreams/harness-version.json", JSON.stringify({ version: "2.0.0", commit }));
  const r = run("v2.0.0", t);
  assert.ok(r.mergedClean.includes(C), "upstream's change lands beside the local one");
  assert.match(read(t, C), /c upstream/);
});

test("legacy target with no route keeps today's sidecar behaviour", () => {
  const t = patchedTarget({ repo: false });
  rmSync(join(t, BASE_MANIFEST_REL));
  rmSync(join(t, ".playdreams/template-manifest.json"));
  const r = run("v2.0.0", t);
  assert.ok(side(t, A));
  assert.ok(r.customizedManaged.includes(A));
  assert.deepEqual(r.keptLocal, []);
  assert.deepEqual(r.mergedClean, []);
  assert.ok(r.unknownManaged.includes(D));
  assert.ok(side(t, D));
});

test("nothing harness-side lands under Game/; manifest is sorted, LF, path-free", () => {
  const t = patchedTarget();
  run("v2.0.0", t);
  const walk = (dir, rel = "") =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(join(dir, e.name), `${rel}${e.name}/`) : [`${rel}${e.name}`],
    );
  assert.deepEqual(walk(join(t, "Game")), [SEED]);
  const text = readFileSync(join(t, BASE_MANIFEST_REL), "utf8");
  assert.ok(!text.includes("\r"), "LF only");
  assert.ok(text.endsWith("\n"));
  assert.ok(!/[A-Za-z]:[\\/]/.test(text) && !text.includes(t), "no absolute paths");
  const m = JSON.parse(text);
  assert.deepEqual(Object.keys(m), ["schema", "version", "commit", "files", "pending"]);
  const keys = Object.keys(m.files);
  assert.deepEqual(keys, [...keys].sort());
  const refs = [...Object.values(m.files), ...Object.values(m.pending)];
  for (const name of readdirSync(join(t, ".playdreams/install-base/blobs")))
    assert.ok(refs.includes(name), `blob ${name} is referenced`);
});
