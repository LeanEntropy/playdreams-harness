// .playdreams/scripts/sprite-studio-store-core.test.mjs
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { paths, STORE_REL } from "./sprite-studio-paths.mjs";
import {
  createCharacter,
  initStore,
  mutateCharacter,
  noChange,
  readCharacter,
  readLibrary,
  reindex,
} from "./sprite-studio-store-core.mjs";

const IGNORED = { exec: () => ({ status: 0 }) };
const NOW = () => "2026-09-09T10:00:00.000Z";

function store(prefix) {
  const repo = makeTempDir(prefix);
  const root = join(repo, STORE_REL);
  mkdirSync(root, { recursive: true });
  initStore(root, IGNORED);
  return root;
}

test("initStore refuses to create the store when it is not gitignored", () => {
  const repo = makeTempDir("ss-core-ign-");
  const root = join(repo, STORE_REL);
  mkdirSync(root, { recursive: true });
  assert.throws(
    () => initStore(root, { exec: () => ({ status: 1 }) }),
    (e) => e.code === "STORE_NOT_IGNORED",
  );
  assert.equal(existsSync(paths(root).library), false, "nothing was written");
});

test("initStore creates the store root when it does not exist yet", () => {
  const repo = makeTempDir("ss-core-boot-");
  const root = join(repo, STORE_REL);
  // Deliberately do NOT pre-create root: initStore must create it before deriving any path
  // beneath it (assertContained/realpathSync requires the root to already exist on disk).
  const { created } = initStore(root, IGNORED);
  assert.equal(created, true);
  assert.equal(existsSync(paths(root).library), true);
});

test("createCharacter writes a sprite set and indexes it in one transaction", () => {
  const root = store("ss-core-new-");
  const s = createCharacter(
    root,
    { id: "goblin", displayName: "Goblin", kind: "character" },
    { now: NOW },
  );
  assert.equal(s.rev, 1);
  assert.equal(readCharacter(root, "goblin").displayName, "Goblin");
  const lib = readLibrary(root);
  assert.equal(lib.rev, 1);
  assert.deepEqual(
    lib.entries.map((e) => e.id),
    ["goblin"],
  );
  assert.equal(lib.entries[0].referenceCount, 0);
});

test("an id already present, in any case, is refused", () => {
  const root = store("ss-core-dup-");
  createCharacter(root, { id: "goblin", displayName: "Goblin", kind: "character" }, { now: NOW });
  assert.throws(
    () =>
      createCharacter(
        root,
        { id: "goblin", displayName: "Again", kind: "character" },
        { now: NOW },
      ),
    (e) => e.code === "ID_TAKEN",
  );
  // A different case is a different STRING but the same directory on Windows/macOS.
  assert.throws(
    () =>
      createCharacter(
        root,
        { id: "Goblin", displayName: "Again", kind: "character" },
        { now: NOW },
      ),
    (e) => e.code === "BAD_ID",
  );
});

test("mutateCharacter bumps rev, stamps updatedAt and rewrites the index in the same transaction", () => {
  const root = store("ss-core-mut-");
  createCharacter(root, { id: "goblin", displayName: "Goblin", kind: "character" }, { now: NOW });
  const { spriteSet, rev } = mutateCharacter(
    root,
    "goblin",
    (d) => {
      d.displayName = "Goblin Scout";
    },
    { ifMatchRev: 1, now: () => "2026-09-09T11:00:00.000Z" },
  );
  assert.equal(rev, 2);
  assert.equal(spriteSet.displayName, "Goblin Scout");
  assert.equal(spriteSet.updatedAt, "2026-09-09T11:00:00.000Z");
  assert.equal(readLibrary(root).entries[0].displayName, "Goblin Scout");
});

test("a stale If-Match is refused and NO field of the loser's document survives", () => {
  const root = store("ss-core-cas-");
  createCharacter(root, { id: "goblin", displayName: "Goblin", kind: "character" }, { now: NOW });
  mutateCharacter(
    root,
    "goblin",
    (d) => {
      d.displayName = "Winner";
    },
    { ifMatchRev: 1, now: NOW },
  );
  assert.throws(
    () =>
      mutateCharacter(
        root,
        "goblin",
        (d) => {
          d.displayName = "Loser";
        },
        { ifMatchRev: 1, now: NOW },
      ),
    (e) => e.code === "REVISION_CONFLICT" && e.currentRev === 2,
  );
  assert.equal(readCharacter(root, "goblin").displayName, "Winner");
  assert.equal(readCharacter(root, "goblin").rev, 2);
});

test("a throwing mutation leaves the document untouched", () => {
  const root = store("ss-core-abort-");
  createCharacter(root, { id: "goblin", displayName: "Goblin", kind: "character" }, { now: NOW });
  assert.throws(
    () =>
      mutateCharacter(
        root,
        "goblin",
        () => {
          throw new Error("nope");
        },
        { now: NOW },
      ),
    /nope/,
  );
  assert.equal(readCharacter(root, "goblin").rev, 1);
  assert.equal(existsSync(paths(root).storeLockFor("goblin")), false, "lock released");
});

test("reindex rebuilds the index from the sprite sets and resolves divergence in their favour", () => {
  const root = store("ss-core-reindex-");
  createCharacter(root, { id: "goblin", displayName: "Goblin", kind: "character" }, { now: NOW });
  createCharacter(root, { id: "knight", displayName: "Knight", kind: "character" }, { now: NOW });
  rmSync(paths(root).library, { force: true });
  const lib = reindex(root);
  assert.deepEqual(
    lib.entries.map((e) => e.id),
    ["goblin", "knight"],
  );
  assert.equal(readLibrary(root).entries.length, 2);
});

test("createCharacter re-checks on disk inside the lock, closing a race a stale pre-lock scan cannot see", () => {
  const root = store("ss-core-race-");
  createCharacter(root, { id: "goblin", displayName: "Goblin", kind: "character" }, { now: NOW });
  // A second writer's pre-lock existence scan can be stale by the time it acquires the lock
  // (e.g. a browser tab and the CLI racing the same id across two processes). Force that scan
  // to report nothing taken, simulating exactly that staleness, and require the authoritative
  // on-disk check made INSIDE the lock to still refuse the create.
  assert.throws(
    () =>
      createCharacter(
        root,
        { id: "goblin", displayName: "Impostor", kind: "character" },
        { now: NOW, listExistingIds: () => [] },
      ),
    (e) => e.code === "ID_TAKEN",
  );
  assert.equal(readCharacter(root, "goblin").displayName, "Goblin", "the original is untouched");
  assert.equal(readCharacter(root, "goblin").rev, 1, "the original was written exactly once");
});

test("initStore makes images/ and jobs/, and neither is ever scanned as a character", () => {
  const root = store("ss-core-store-dirs-");
  assert.equal(existsSync(paths(root).imagesDir), true);
  assert.equal(existsSync(paths(root).jobsDir), true);
  createCharacter(root, { id: "goblin", displayName: "Goblin", kind: "character" }, { now: NOW });
  // The nastiest shape the exclusion has to survive: a store-level directory that DOES hold a
  // sprite-set.json. Without the exclusion this reindexes as a character named "images".
  writeFileSync(
    join(paths(root).imagesDir, "sprite-set.json"),
    JSON.stringify({ version: 1, rev: 1, id: "images", displayName: "x", kind: "character" }),
  );
  writeFileSync(
    join(paths(root).jobsDir, "sprite-set.json"),
    JSON.stringify({ version: 1, rev: 1, id: "jobs", displayName: "x", kind: "character" }),
  );
  const lib = reindex(root);
  assert.deepEqual(
    lib.entries.map((e) => e.id),
    ["goblin"],
    "images/ and jobs/ are store directories, not characters",
  );
});

test("createCharacter makes actions/ and no longer makes the two removed per-character dirs", () => {
  const root = store("ss-core-chardirs-");
  createCharacter(root, { id: "goblin", displayName: "Goblin", kind: "character" }, { now: NOW });
  assert.equal(existsSync(paths(root).actionsDir("goblin")), true);
  const dir = paths(root).characterDir("goblin");
  assert.equal(existsSync(join(dir, "references")), false);
  assert.equal(existsSync(join(dir, "requests")), false);
});

// The version gate is a CONTROL, so it gets a test that fires it. ABSENT and WRONG-VERSION must
// stay two answers: a missing document is NOT_FOUND, a version-2 document is BAD_FIELD. Without
// this gate a v2 shape reads back with `identity.referenceImageId === undefined` — a bound
// subject that looks unbound — which no caller could tell from a genuinely unbound one.
test("readCharacter refuses an old sprite-set version instead of reading the wrong shape", () => {
  const root = store("ss-core-version-");
  createCharacter(root, { id: "goblin", displayName: "Goblin", kind: "character" }, { now: NOW });
  const file = paths(root).spriteSet("goblin");
  const doc = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(doc.version, 3, "the gate must be testing against the version this build writes");
  writeFileSync(file, JSON.stringify({ ...doc, version: 2 }));
  assert.throws(
    () => readCharacter(root, "goblin"),
    (e) => e.code === "BAD_FIELD" && /version 2/.test(e.message),
  );
  assert.throws(
    () => readCharacter(root, "orc"),
    (e) => e.code === "NOT_FOUND",
  );
});

// The blast radius of the version gate. rebuildIndex maps readCharacter over EVERY subject and
// runs inside every createCharacter and every mutateCharacter, so an escaping assertion would turn
// one bad document into a dead store. The bad subject is LISTED, not skipped: dropping it would
// collapse "unreadable" into "does not exist".
test("an unreadable subject degrades to its own entry and leaves the store usable", () => {
  const root = store("ss-core-sick-");
  createCharacter(root, { id: "goblin", displayName: "Goblin", kind: "character" }, { now: NOW });
  createCharacter(root, { id: "orc", displayName: "Orc", kind: "character" }, { now: NOW });
  const file = paths(root).spriteSet("orc");
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), version: 2 }));
  // A healthy subject is still mutatable, and creating a new one still works.
  const out = mutateCharacter(root, "goblin", (d) => {
    d.displayName = "Goblin Scout";
    return true;
  });
  assert.equal(out.rev, 2);
  createCharacter(root, { id: "imp", displayName: "Imp", kind: "character" }, { now: NOW });
  const byId = Object.fromEntries(readLibrary(root).entries.map((e) => [e.id, e]));
  assert.equal(byId.goblin.displayName, "Goblin Scout");
  assert.equal(byId.goblin.unreadable, undefined);
  assert.equal(byId.imp.displayName, "Imp");
  // The sick one is present, flagged, and carries BAD_FIELD (a version this build cannot read) —
  // not UNREADABLE_FILE (bytes it could not open or parse; pinned in references-guards).
  assert.equal(byId.orc.unreadable, true);
  assert.equal(byId.orc.reason, "BAD_FIELD");
  assert.match(byId.orc.message, /version 2/);
  assert.throws(
    () => readCharacter(root, "orc"),
    (e) => e.code === "BAD_FIELD",
  );
});

test("noChange skips the write, the reindex and the revision bump", () => {
  const root = store("ss-core-nochange-");
  createCharacter(root, { id: "goblin", displayName: "Goblin", kind: "character" }, { now: NOW });
  const libBefore = readLibrary(root).rev;
  const out = mutateCharacter(root, "goblin", (d) => {
    d.displayName = "DISCARDED";
    return noChange("verdict");
  });
  assert.equal(out.result, "verdict", "the wrapped value still reaches the caller");
  assert.equal(out.rev, 1);
  assert.equal(out.spriteSet.displayName, "Goblin", "draft edits are discarded, not committed");
  assert.equal(readCharacter(root, "goblin").rev, 1);
  assert.equal(readCharacter(root, "goblin").displayName, "Goblin");
  assert.equal(readLibrary(root).rev, libBefore, "no reindex either");
  // And an ordinary result still commits — the sentinel must not swallow real mutations.
  assert.equal(
    mutateCharacter(root, "goblin", (d) => {
      d.displayName = "Kept";
      return { removed: false };
    }).rev,
    2,
  );
  assert.equal(readCharacter(root, "goblin").displayName, "Kept");
});
