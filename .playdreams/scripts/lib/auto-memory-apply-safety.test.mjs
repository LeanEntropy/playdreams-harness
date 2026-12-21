// The apply transaction never writes outside the confirmed directory or the backup root, never
// trusts a backup it did not prove, and never records an unreadable file as absent.
import assert from "node:assert/strict";
import nodeFs, {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { AUTO_MEMORY_DEFAULTS } from "./auto-memory.mjs";
import { applyCompaction, JOURNAL, STAGING } from "./auto-memory-apply.mjs";
import { buildAudit } from "./auto-memory-audit.mjs";
import { BACKUP_DIR_NAME, MANIFEST, writeBackup } from "./auto-memory-backup.mjs";
import { STATES } from "./auto-memory-resolve.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const L = AUTO_MEMORY_DEFAULTS;
const IDX = "# I\n\n- [A](a.md) — x\n- [B](b.md) — y\n- [A](a.md) — x\n";
function store(extra = {}) {
  const dir = makeTempDir("pd-amxs-");
  writeFileSync(join(dir, "MEMORY.md"), IDX);
  for (const [n, s] of Object.entries({ "a.md": "a", "b.md": "b", ...extra }))
    writeFileSync(join(dir, n), s);
  return dir;
}
const baseOf = (dir) => buildAudit({ dir, limits: L, archive: ["b.md"] }).base;
const apply = (dir, o = {}) =>
  applyCompaction({
    state: STATES.confirmed,
    dir,
    base: baseOf(dir),
    archive: ["b.md"],
    limits: L,
    ...o,
  });
const untouched = (dir) => assert.equal(readFileSync(join(dir, "MEMORY.md"), "utf8"), IDX);

test("an unreadable archive.md (EPERM) is never treated as absent", () => {
  const dir = store({ "archive.md": "# mine\n" });
  const base = baseOf(dir);
  const fsLike = {
    ...nodeFs,
    readFileSync: (p, ...a) => {
      if (p === join(dir, "archive.md")) throw Object.assign(new Error("EPERM"), { code: "EPERM" });
      return nodeFs.readFileSync(p, ...a);
    },
  };
  const r = apply(dir, { base, fsLike });
  assert.equal(r.status, "refused");
  assert.equal(readFileSync(join(dir, "archive.md"), "utf8"), "# mine\n");
  untouched(dir);
});

test("an existing backup whose manifest is not exactly this backup is refused", () => {
  const dir = store();
  const base = baseOf(dir);
  mkdirSync(join(dir, BACKUP_DIR_NAME, base), { recursive: true });
  writeFileSync(join(dir, BACKUP_DIR_NAME, base, MANIFEST), '{"files":[]}');
  const r = apply(dir);
  assert.equal(r.status, "refused");
  assert.match(r.reason, /backup/);
  untouched(dir);
});

test("a junction at .harness-staging is refused; nothing is written through it", () => {
  const dir = store();
  const outside = makeTempDir("pd-amxs-out-");
  symlinkSync(outside, join(dir, STAGING), "junction");
  const r = apply(dir);
  assert.equal(r.status, "refused");
  assert.match(r.reason, /\.harness-staging is a symlink or junction/);
  assert.deepEqual(readdirSync(outside), []);
  untouched(dir);
});

test("a stale .harness-staging directory is refused, not reused", () => {
  const dir = store();
  mkdirSync(join(dir, STAGING));
  const r = apply(dir);
  assert.equal(r.status, "refused");
  assert.match(r.reason, /\.harness-staging already exists/);
  untouched(dir);
});

test("a link at the journal path is refused; its target is never created", (t) => {
  const dir = store();
  const target = join(makeTempDir("pd-amxs-j-"), "journal-target.json");
  try {
    symlinkSync(target, join(dir, JOURNAL), "file");
  } catch {
    t.skip("creating a file symlink needs privilege on this machine");
    return;
  }
  const r = apply(dir);
  assert.equal(r.status, "refused");
  assert.match(r.reason, /is a symlink or junction/);
  assert.ok(!existsSync(target));
  untouched(dir);
});

test("a junctioned --backup-dir is refused before anything is written", () => {
  const dir = store();
  const real = makeTempDir("pd-amxs-bk-");
  const link = join(makeTempDir("pd-amxs-bl-"), "bk");
  symlinkSync(real, link, "junction");
  const r = apply(dir, { backupDir: link });
  assert.equal(r.status, "refused");
  assert.match(r.reason, /symlink or junction/);
  assert.deepEqual(readdirSync(real), []);
  untouched(dir);
});

test("a junction at the default backup root is refused", () => {
  const dir = store();
  const outside = makeTempDir("pd-amxs-bo-");
  symlinkSync(outside, join(dir, BACKUP_DIR_NAME), "junction");
  const r = apply(dir);
  assert.equal(r.status, "refused");
  assert.deepEqual(readdirSync(outside), []);
  untouched(dir);
});

test("a backup that already exists and is valid is reused", () => {
  const dir = store();
  const base = baseOf(dir);
  const root = join(dir, BACKUP_DIR_NAME);
  writeBackup({ dir, root, base, files: ["MEMORY.md", "archive.md"] });
  assert.equal(apply(dir).status, "applied");
});
