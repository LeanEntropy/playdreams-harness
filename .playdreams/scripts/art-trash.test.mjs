// D1 (plan 2026-11-20 §7): the trash never shrinks on its own (warn only), restore into the
// original checkout and its refusals, Empty trash only with an explicit confirm, and the CLI.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  deleteAsset,
  emptyTrash,
  listTrash,
  planDelete,
  recoverTrash,
  restoreTrash,
} from "./art-delete.mjs";
import { main as artStudio } from "./art-studio.mjs";
import {
  HERO,
  project,
  put,
  SKETCH,
  shaAt,
  trashRoot,
  unpairedDeletes,
} from "./lib/art-delete-testkit.mjs";

const GiB = 1024 ** 3;
const del = (p, sel, opts = {}) =>
  deleteAsset(p.root, p.target, planDelete(p.target, sel), { confirmInBuild: true, ...opts });

function fakeEntry(root, trashId, bytes) {
  const files = [{ rel: `art/${trashId}.png`, sha256: "a".repeat(64), bytes }];
  put(
    root,
    `.playdreams/var/art/trash/${trashId}/manifest.json`,
    JSON.stringify({
      trashId,
      state: "done",
      at: "2026-11-20T00:00:00.000Z",
      checkoutId: "w-main",
      files,
    }),
  );
}

test("3 GB of entries are all kept; listTrash warns above artStudio.trashWarnGB (default 2)", () => {
  const p = project();
  for (const id of ["t-a-000001", "t-b-000002", "t-c-000003"]) fakeEntry(p.root, id, GiB);
  const l = listTrash(p.root);
  assert.equal(l.entries.length, 3);
  assert.equal(l.totalBytes, 3 * GiB);
  assert.equal(l.warn, true);
  assert.equal(l.warnBytes, 2 * GiB);
  del(p, p.sketch);
  assert.equal(listTrash(p.root).entries.length, 4, "a new delete evicts nothing");
  assert.equal(recoverTrash(p.root).length, 0);
  assert.equal(fs.readdirSync(trashRoot(p.root)).length, 4);
  put(
    p.root,
    ".playdreams/config.json",
    JSON.stringify({ gameDir: "Game", artStudio: { trashWarnGB: 5 } }),
  );
  assert.equal(listTrash(p.root).warn, false);
});

test("emptyTrash refuses without confirm: true; with it, removes only trash entries", () => {
  const p = project();
  const { trashId, files } = del(p, p.sketch);
  for (const confirm of [undefined, false, "yes", 1])
    assert.throws(() => emptyTrash(p.root, { confirm }), { code: "CONFIRM_REQUIRED" });
  assert.throws(() => emptyTrash(p.root), { code: "CONFIRM_REQUIRED" });
  assert.ok(fs.existsSync(join(trashRoot(p.root), trashId)));
  const lockDir = join(p.root, ".playdreams/var/art/locks");
  put(p.root, ".playdreams/var/art/trash-note.txt", "outside the trash");
  const r = emptyTrash(p.root, { confirm: true });
  assert.equal(r.removed, 1);
  assert.equal(
    r.bytes,
    files.reduce((n, f) => n + f.bytes, 0),
  );
  assert.deepEqual(fs.readdirSync(trashRoot(p.root)), []);
  assert.ok(fs.existsSync(join(p.root, ".playdreams/var/art/trash-note.txt")));
  assert.ok(fs.existsSync(lockDir), "harness state beside the trash stays");
  assert.equal(shaAt(p.root, HERO), p.hero.sha256, "the project is untouched");
});

test("restore writes back into the original checkout and appends restored", () => {
  const p = project();
  const { trashId } = del(p, p.hero);
  const r = restoreTrash(p.root, trashId, null);
  assert.equal(r.files.length, 3);
  assert.equal(shaAt(p.root, HERO), p.hero.sha256);
  assert.deepEqual(unpairedDeletes(p.root), []);
  assert.deepEqual(listTrash(p.root).entries, [], "a restored entry is no longer in the trash");
  assert.throws(() => restoreTrash(p.root, trashId, null), { code: "NOT_RESTORABLE" });
});

test("restore refuses to overwrite a different file, and moves nothing", () => {
  const p = project();
  const { trashId } = del(p, p.sketch);
  put(p.root, SKETCH, "someone else's new sketch");
  assert.throws(() => restoreTrash(p.root, trashId, null), { code: "WOULD_OVERWRITE" });
  assert.equal(shaAt(p.root, `${SKETCH}.meta`), null, "no sidecar came back either");
  assert.equal(listTrash(p.root).entries.length, 1);
  assert.throws(() => restoreTrash(p.root, "t-nope-000000", null), { code: "NOT_FOUND" });
});

test("CLI: trash list | restore <id> | empty --yes", () => {
  const p = project();
  const { trashId } = del(p, p.sketch);
  const io = (out) => ({ cwd: p.root, stdout: (s) => out.push(s), stderr: (s) => out.push(s) });
  const out = [];
  assert.equal(artStudio(["trash", "list"], io(out)), 0);
  const listed = JSON.parse(out.join(""));
  assert.equal(listed.entries[0].trashId, trashId);
  assert.equal(listed.warn, false);
  const err = [];
  assert.equal(artStudio(["trash", "empty"], io(err)), 1, "empty needs --yes");
  assert.match(err.join(""), /--yes/);
  assert.equal(artStudio(["trash", "restore", trashId], io([])), 0);
  assert.equal(shaAt(p.root, SKETCH), p.sketch.sha256);
  del(p, p.sketch);
  const emptied = [];
  assert.equal(artStudio(["trash", "empty", "--yes"], io(emptied)), 0);
  assert.equal(JSON.parse(emptied.join("")).removed, 2);
  assert.equal(artStudio(["trash", "restore"], io([])), 1, "restore needs an id");
  assert.equal(
    artStudio(["trash", "restore", trashId, "--workdir", join(p.root, "..", "elsewhere")], io([])),
    1,
  );
});
