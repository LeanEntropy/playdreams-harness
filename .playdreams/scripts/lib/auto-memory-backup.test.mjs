import assert from "node:assert/strict";
import nodeFs, { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  backupRoot,
  listBackups,
  MANIFEST,
  pruneBackups,
  verifyBackup,
  writeBackup,
} from "./auto-memory-backup.mjs";
import { makeTempDir } from "./test-tmp.mjs";

function mem() {
  const dir = makeTempDir("pd-amb-");
  writeFileSync(join(dir, "MEMORY.md"), "- [A](a.md) — é\r\n");
  return dir;
}
const at = (iso) => () => new Date(iso);
const B = (i) => String(i).padStart(16, "0"); // a base digest is 16 hex chars

test("one backup per base: manifest lists bytes and sha, absent files are recorded", () => {
  const dir = mem();
  const root = backupRoot(dir);
  const files = ["MEMORY.md", "archive.md"];
  const b = writeBackup({ dir, root, base: B(1), files, now: at("2026-09-24T00:00:00Z") });
  assert.equal(b.created, true);
  assert.equal(readFileSync(join(b.path, "MEMORY.md"), "utf8"), "- [A](a.md) — é\r\n");
  assert.deepEqual(b.manifest.files[1], { path: "archive.md", absent: true });
  assert.equal(b.manifest.files[0].bytes, Buffer.byteLength("- [A](a.md) — é\r\n"));
  assert.equal(verifyBackup(b.path, { base: B(1), files }), true);
  assert.equal(writeBackup({ dir, root, base: B(1), files }).created, false, "a re-run adds none");
});

test("a tampered backup does not verify", () => {
  const dir = mem();
  const b = writeBackup({ dir, root: backupRoot(dir), base: B(1), files: ["MEMORY.md"] });
  writeFileSync(join(b.path, "MEMORY.md"), "tampered");
  assert.equal(verifyBackup(b.path), false);
});

test("only ENOENT is absent: any other read error aborts the backup", () => {
  const dir = mem();
  const root = backupRoot(dir);
  const fsLike = {
    ...nodeFs,
    readFileSync: (p, ...a) => {
      if (p === join(dir, "MEMORY.md")) throw Object.assign(new Error("EPERM"), { code: "EPERM" });
      return nodeFs.readFileSync(p, ...a);
    },
  };
  assert.throws(
    () => writeBackup({ dir, root, base: B(1), files: ["MEMORY.md"], fsLike }),
    /EPERM/,
  );
  assert.ok(!existsSync(join(root, B(1), MANIFEST)), "no manifest for an unreadable source");
});

test("an existing manifest is trusted only when it is exactly this backup", () => {
  const files = ["MEMORY.md", "archive.md"];
  const bad = {
    "empty file list": () => ({ files: [] }),
    "wrong base": () => ({
      kind: "playdreams-auto-memory-backup",
      base: B(9),
      createdAt: "2026-09-24T00:00:00Z",
      files: [],
    }),
    "missing a requested file": (base) => ({
      kind: "playdreams-auto-memory-backup",
      base,
      createdAt: "2026-09-24T00:00:00Z",
      files: [{ path: "archive.md", absent: true }],
    }),
  };
  for (const [label, make] of Object.entries(bad)) {
    const dir = mem();
    const root = backupRoot(dir);
    writeBackup({ dir, root, base: B(2), files: ["MEMORY.md"] }); // makes a valid root
    mkdirSync(join(root, B(1)));
    writeFileSync(join(root, B(1), MANIFEST), JSON.stringify(make(B(1))));
    assert.throws(() => writeBackup({ dir, root, base: B(1), files }), /invalid/, label);
    assert.equal(verifyBackup(join(root, B(1)), { base: B(1), files }), false, label);
  }
});

test("a reused backup must still match the live files", () => {
  const dir = mem();
  const root = backupRoot(dir);
  writeBackup({ dir, root, base: B(1), files: ["MEMORY.md", "archive.md"] });
  writeFileSync(join(dir, "archive.md"), "appeared since");
  assert.throws(
    () => writeBackup({ dir, root, base: B(1), files: ["MEMORY.md", "archive.md"] }),
    /does not match/,
  );
});

test("retention: prune keeps the 5 newest and reports each removal", () => {
  const dir = mem();
  const root = backupRoot(dir);
  for (let i = 1; i <= 7; i++)
    writeBackup({
      dir,
      root,
      base: B(i),
      files: ["MEMORY.md"],
      now: at(`2026-09-2${i}T00:00:00Z`),
    });
  assert.equal(listBackups(root).length, 7, "apply never deletes backups");
  const out = pruneBackups(root, { keep: 5 });
  assert.deepEqual(out.map((o) => [o.base, o.removed]).sort(), [
    [B(1), true],
    [B(2), true],
  ]);
  assert.deepEqual(
    listBackups(root).map((b) => b.base),
    [B(7), B(6), B(5), B(4), B(3)],
  );
  assert.ok(!existsSync(join(root, B(1))));
});

test("prune refuses a directory that is not a harness backup root, deleting nothing", () => {
  const general = makeTempDir("pd-amb-general-");
  for (let i = 0; i < 7; i++) {
    mkdirSync(join(general, B(i)));
    const m = {
      kind: "playdreams-auto-memory-backup",
      base: B(i),
      createdAt: `2026-09-2${i}T00:00:00Z`,
      files: [],
    };
    writeFileSync(join(general, B(i), MANIFEST), JSON.stringify(m));
  }
  assert.throws(() => pruneBackups(general, { keep: 5 }), /not a harness backup root/);
  for (let i = 0; i < 7; i++) assert.ok(existsSync(join(general, B(i), MANIFEST)));
});

test("prune never touches entries that are not validated backups", () => {
  const dir = mem();
  const root = backupRoot(dir);
  for (let i = 1; i <= 6; i++)
    writeBackup({
      dir,
      root,
      base: B(i),
      files: ["MEMORY.md"],
      now: at(`2026-09-2${i}T00:00:00Z`),
    });
  mkdirSync(join(root, "project-x"));
  writeFileSync(join(root, "project-x", MANIFEST), '{"files":[]}');
  writeFileSync(join(root, B(1), MANIFEST), '{"files":[]}'); // no longer a valid backup
  const out = pruneBackups(root, { keep: 4 });
  assert.deepEqual(
    out.map((o) => o.base),
    [B(2)],
  );
  assert.ok(existsSync(join(root, "project-x", MANIFEST)));
  assert.ok(existsSync(join(root, B(1), MANIFEST)));
});

test("a failed removal is reported per directory, and the rest still run", () => {
  const dir = mem();
  const root = backupRoot(dir);
  for (let i = 1; i <= 7; i++)
    writeBackup({
      dir,
      root,
      base: B(i),
      files: ["MEMORY.md"],
      now: at(`2026-09-2${i}T00:00:00Z`),
    });
  const fsLike = {
    ...nodeFs,
    rmdirSync: (p, ...a) => {
      if (p === join(root, B(1))) throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
      return nodeFs.rmdirSync(p, ...a);
    },
  };
  const out = pruneBackups(root, { keep: 5, fsLike });
  const byBase = Object.fromEntries(out.map((o) => [o.base, o]));
  assert.equal(byBase[B(1)].removed, false);
  assert.match(byBase[B(1)].error, /EBUSY/);
  assert.equal(byBase[B(2)].removed, true);
});

test("a linked backup root is refused", () => {
  const dir = mem();
  const real = makeTempDir("pd-amb-real-");
  const link = join(makeTempDir("pd-amb-l-"), "bk");
  symlinkSync(real, link, "junction");
  assert.throws(
    () => writeBackup({ dir, root: link, base: B(1), files: ["MEMORY.md"] }),
    /symlink or junction/,
  );
  assert.throws(() => pruneBackups(link), /symlink or junction/);
});

test("--backup-dir must be absolute", () => {
  assert.throws(() => backupRoot("/x", "relative/dir"), /absolute/);
});
