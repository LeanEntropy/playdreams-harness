import assert from "node:assert/strict";
import nodeFs, {
  copyFileSync,
  existsSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { AUTO_MEMORY_DEFAULTS } from "./auto-memory.mjs";
import { applyCompaction, JOURNAL } from "./auto-memory-apply.mjs";
import { POINTER_LINE, parseArchive } from "./auto-memory-archive.mjs";
import { buildAudit } from "./auto-memory-audit.mjs";
import { MANIFEST } from "./auto-memory-backup.mjs";
import { STATES } from "./auto-memory-resolve.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const L = AUTO_MEMORY_DEFAULTS;
function store(index, extra = {}) {
  const dir = makeTempDir("pd-amx-");
  writeFileSync(join(dir, "MEMORY.md"), index);
  for (const [n, s] of Object.entries(extra)) writeFileSync(join(dir, n), s);
  return dir;
}
const baseOf = (dir, archive) => buildAudit({ dir, limits: L, archive }).base;
const apply = (dir, archive, o = {}) =>
  applyCompaction({
    state: STATES.confirmed,
    dir,
    base: baseOf(dir, archive),
    archive,
    limits: L,
    ...o,
  });
const IDX = "# I\n\n- [A](a.md) — x\n- [B](b.md) — y\n- [A](a.md) — x\n";

test("apply removes duplicates, moves the selection verbatim, adds the pointer once", () => {
  const dir = store(IDX, { "a.md": "a", "b.md": "b" });
  const r = apply(dir, ["b.md"]);
  assert.equal(r.status, "applied");
  assert.equal(
    readFileSync(join(dir, "MEMORY.md"), "utf8"),
    `# I\n\n- [A](a.md) — x\n${POINTER_LINE}\n`,
  );
  const a = parseArchive(readFileSync(join(dir, "archive.md"), "utf8"));
  assert.deepEqual(
    a.entries.map((e) => e.body),
    ["- [B](b.md) — y"],
  );
  assert.ok(existsSync(join(r.backup, MANIFEST)));
  assert.equal(
    readFileSync(join(r.backup, "MEMORY.md"), "utf8"),
    IDX,
    "every removed byte is in the backup",
  );
  assert.ok(!existsSync(join(dir, JOURNAL)));
});

test("apply twice is a no-op; audit → apply → audit shows no remaining plan", () => {
  const dir = store(IDX, { "a.md": "a", "b.md": "b" });
  apply(dir, ["b.md"]);
  const snapshot = ["MEMORY.md", "archive.md"].map((f) => readFileSync(join(dir, f)));
  assert.equal(apply(dir, ["b.md"]).status, "noop");
  assert.deepEqual(
    ["MEMORY.md", "archive.md"].map((f) => readFileSync(join(dir, f))),
    snapshot,
  );
  const p = buildAudit({ dir, limits: L, archive: ["b.md"] }).plan;
  assert.deepEqual([p.removeDuplicates, p.move, p.refused, p.addPointer], [[], [], [], false]);
  assert.deepEqual(p.alreadyArchived, ["b.md"]);
});

test("refusals: candidate dir, coverage < 100%, stale base, changed topic file", () => {
  const dir = store(IDX, { "a.md": "a", "b.md": "b" });
  const base = baseOf(dir, ["b.md"]);
  const go = (o) =>
    applyCompaction({ state: STATES.confirmed, dir, base, archive: ["b.md"], limits: L, ...o });
  assert.match(go({ state: STATES.derived }).reason, /only a confirmed directory/);
  writeFileSync(join(dir, "b.md"), "changed after audit");
  assert.match(go({}).reason, /changed since the audit/);
  const low = store(`${IDX}## later heading\n`, { "a.md": "a", "b.md": "b" });
  assert.match(apply(low, ["b.md"]).reason, /parse coverage/);
  assert.equal(readFileSync(join(dir, "MEMORY.md"), "utf8"), IDX, "a refusal writes nothing");
});

test("a user-edited archive block is refused", () => {
  const dir = store(IDX, { "a.md": "a", "b.md": "b" });
  apply(dir, ["b.md"]);
  const p = join(dir, "archive.md");
  writeFileSync(p, readFileSync(p, "utf8").replace("— y", "— edited"));
  assert.match(apply(dir, ["a.md"]).reason, /archive block was edited/);
});

test("a symlinked topic file is refused", (t) => {
  const dir = store(IDX, { "a.md": "a" });
  const outside = makeTempDir("pd-amx-out-");
  writeFileSync(join(outside, "b.md"), "b");
  try {
    symlinkSync(join(outside, "b.md"), join(dir, "b.md"));
  } catch {
    t.skip("creating a file symlink needs privilege on this machine");
    return;
  }
  assert.match(apply(dir, ["b.md"]).reason, /b\.md is a symlink/);
});

test("a junctioned memory directory is refused", () => {
  const real = store(IDX, { "a.md": "a", "b.md": "b" });
  const link = join(makeTempDir("pd-amx-j-"), "mem");
  symlinkSync(real, link, "junction");
  assert.match(apply(link, ["b.md"]).reason, /memory directory is a symlink or junction/);
});

test("a crash at either rename: journal reported, nothing re-applied, backup restores", () => {
  for (const victim of ["archive.md", "MEMORY.md"]) {
    const dir = store(IDX, { "a.md": "a", "b.md": "b" });
    const crashing = {
      ...nodeFs,
      renameSync: (from, to) => {
        if (to === join(dir, victim)) throw new Error("simulated crash");
        return nodeFs.renameSync(from, to);
      },
    };
    const r = apply(dir, ["b.md"], { fsLike: crashing });
    assert.equal(r.status, "interrupted", victim);
    assert.ok(existsSync(join(dir, JOURNAL)));
    const again = apply(dir, ["b.md"]);
    assert.equal(again.status, "refused");
    assert.match(again.reason, /interrupted apply/);
    const journal = JSON.parse(readFileSync(join(dir, JOURNAL), "utf8"));
    const manifest = JSON.parse(readFileSync(join(journal.backup, MANIFEST), "utf8"));
    for (const f of manifest.files) {
      if (f.absent) rmSync(join(dir, f.path), { force: true });
      else copyFileSync(join(journal.backup, f.path), join(dir, f.path));
    }
    rmSync(join(dir, JOURNAL));
    assert.equal(readFileSync(join(dir, "MEMORY.md"), "utf8"), IDX, `${victim}: restored`);
    assert.ok(!existsSync(join(dir, "archive.md")));
  }
});

test("every write lies inside the confirmed dir or the backup root", () => {
  const dir = store(IDX, { "a.md": "a", "b.md": "b" });
  const backupDir = makeTempDir("pd-amx-bk-");
  const writes = [];
  const rec =
    (name) =>
    (p, ...a) => {
      writes.push(String(name === "renameSync" ? a[0] : p));
      return nodeFs[name](p, ...a);
    };
  const fsLike = { ...nodeFs };
  for (const n of [
    "writeFileSync",
    "renameSync",
    "mkdirSync",
    "rmSync",
    "copyFileSync",
    "appendFileSync",
  ])
    fsLike[n] = rec(n);
  assert.equal(apply(dir, ["b.md"], { fsLike, backupDir }).status, "applied");
  assert.ok(writes.length > 0);
  for (const w of writes) assert.ok(w.startsWith(dir) || w.startsWith(backupDir), w);
});

test("BOM and CRLF survive archiving line 1", () => {
  const idx = "\uFEFF- [A](a.md) — é\r\n- [B](b.md) — y\r\n";
  const dir = store(idx, { "a.md": "a", "b.md": "b" });
  assert.equal(apply(dir, ["a.md"]).status, "applied");
  const out = readFileSync(join(dir, "MEMORY.md"), "utf8");
  assert.equal(out, `\uFEFF- [B](b.md) — y\r\n${POINTER_LINE}\r\n`);
  const arc = readFileSync(join(dir, "archive.md"), "utf8");
  assert.ok(!arc.replace(/\r\n/g, "").includes("\n"), "archive written CRLF");
  assert.deepEqual(
    parseArchive(arc).entries.map((e) => e.body),
    ["- [A](a.md) — é"],
  );
});

test("a case-different spelling of the confirmed dir is not refused on win32", {
  skip: process.platform !== "win32",
}, () => {
  const dir = store(IDX, { "a.md": "a", "b.md": "b" });
  const spelled = dir.toUpperCase();
  const r = applyCompaction({
    state: STATES.confirmed,
    dir: spelled,
    base: baseOf(spelled, ["b.md"]),
    archive: ["b.md"],
    limits: L,
  });
  assert.equal(r.status, "applied", r.reason);
});

test("budget report: says when the chosen moves do not reach warnAt", () => {
  const lines = Array.from({ length: 170 }, (_, i) => `- [E${i}](e${i}.md) — x\n`).join("");
  const dir = store(lines);
  const r = apply(dir, ["e0.md"]);
  assert.equal(r.status, "applied");
  assert.match(r.budget[0], /do not reach warnAt/);
});
