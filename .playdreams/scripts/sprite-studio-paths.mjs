// Every path in the Art Studio store, derived from validated ids and containment-checked
// on the way out. Nothing else in the subsystem builds a store path by hand.
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { studioHome } from "./lib/art-project.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import { escapesDir } from "./lib/win-cmd.mjs";
import {
  assertContained,
  assertId,
  assertImageId,
  formatSeq,
  parseSeq,
  StoreError,
} from "./sprite-studio-ids.mjs";
import { IMAGES_SUBDIR, imageLeaf } from "./sprite-studio-image-naming.mjs";

export const STORE_REL = ".playdreams/var/jen/sprite-studio";
export const IGNORE_RULE = "**/.playdreams/var/jen/sprite-studio/";

// One studio per repository (plan "worktree-aware gallery", release boundary): studio-run state
// (host lock, session token, chat, store, collection, jobs, budget ledger, capture store) lives in
// the studio home. On since every writer is scoped (Task 15); `{ shared: false }` still gives the
// launch root, for the intermediate-state tests.
export const SHARED_STUDIO = true;

/** The root studio-run state hangs off: the studio home when shared, else the launch root as given. */
export function studioRunRoot(root, { shared = SHARED_STUDIO } = {}) {
  return shared ? studioHome(root, { shared: true }) : root;
}

/**
 * The project root a studio mount serves (the store's repoRoot): the studio home of `root`, which
 * must exist. A launch root that is gone (a deleted worktree) is refused with ROOT_GONE instead of
 * being recreated by the store's mkdir, and never falls back to another checkout.
 */
export function studioMountRoot(root, opts) {
  const abs = resolve(root);
  if (!existsSync(abs))
    throw new StoreError("ROOT_GONE", "the project folder this studio was started from is gone");
  return studioRunRoot(abs, opts);
}

export function storeRoot(repoRoot = process.cwd(), opts) {
  return join(studioRunRoot(repoRoot, opts), STORE_REL);
}

// Idempotency keys are caller-supplied, so they get their own strict shape before becoming a
// filename. Same posture as an id: reject, never sanitize.
const IDEM_RE = /^[A-Za-z0-9_-]{1,128}$/;

export const FRAME_SETS = ["raw", "clean"];
const TAKE_ID_RE = /^t-\d{3,6}$/;

/** A take id is CANONICAL: `t-001`, never `t-1` or `t-0001` naming the same take. */
export function isTakeId(s) {
  if (typeof s !== "string" || !TAKE_ID_RE.test(s)) return false;
  const n = parseSeq("t", s);
  return n >= 1 && formatSeq("t", n) === s; // formatSeq throws on 0, so check first
}

export function assertTakeId(s) {
  if (!isTakeId(s)) throw new StoreError("BAD_ID", "takeId must be a canonical t-NNN id");
  return s;
}

/** The pipeline's own frame name: extractArgs and writeSequence both write f_%03d.png. */
export function frameLeaf(n) {
  if (!Number.isInteger(n) || n < 1 || n > 999999)
    throw new StoreError("BAD_ID", "a frame number is a whole number from 1");
  return `f_${String(n).padStart(3, "0")}.png`;
}

export function paths(root) {
  const contained = (p) => assertContained(root, p);
  const charDir = (id) => contained(join(root, assertId(id, "characterId")));
  return {
    root,
    library: contained(join(root, "library.json")),
    tmp: contained(join(root, "tmp")),
    sessionToken: contained(join(root, "session-token")),
    ledgerDir: contained(join(root, "ledger")),
    ledgerEvents: contained(join(root, "ledger", "events.jsonl")),
    ledgerLock: contained(join(root, "ledger", "ledger.lock")),
    idemFile(key) {
      if (typeof key !== "string" || !IDEM_RE.test(key))
        throw new StoreError("BAD_ID", `idempotency key must match ${IDEM_RE.source}`);
      return contained(join(root, "ledger", "idem", `${key}.json`));
    },
    // The collection lives at the STORE level: one id space, one document, one lock. It is
    // authoritative — unlike library.json, which is derived and rebuilt from disk.
    imagesDir: contained(join(root, IMAGES_SUBDIR)),
    imagesIndex: contained(join(root, IMAGES_SUBDIR, "images.json")),
    imagesLock: contained(join(root, IMAGES_SUBDIR, "images.lock")),
    // Both halves are asserted inside imageLeaf on EVERY call, including calls whose slug came
    // out of a stored record — the store is gitignored, so a record is not a trusted input.
    imageFile: (imageId, slug) => contained(join(root, IMAGES_SUBDIR, imageLeaf(imageId, slug))),
    // Ids are globally unique now, so a job record needs no character to live under — and its
    // lock is per-image instead of per-character, which is strictly less contention.
    jobsDir: contained(join(root, "jobs")),
    jobFile: (imageId) => contained(join(root, "jobs", `${assertImageId(imageId)}.json`)),
    jobLockFor: (imageId) => contained(join(root, "jobs", `${assertImageId(imageId)}.lock`)),
    characterDir: charDir,
    storeLockFor: (id) => contained(join(charDir(id), "store.lock")),
    spriteSet: (id) => contained(join(charDir(id), "sprite-set.json")),
    actionsDir: (id) => contained(join(charDir(id), "actions")),
    actionDir: (id, actionId) =>
      contained(join(charDir(id), "actions", assertId(actionId, "actionId"))),
    takesDir: (id, actionId) =>
      contained(join(charDir(id), "actions", assertId(actionId, "actionId"), "takes")),
    takeDir: (id, actionId, takeId) =>
      contained(
        join(charDir(id), "actions", assertId(actionId, "actionId"), "takes", assertTakeId(takeId)),
      ),
    takeRecord: (id, actionId, takeId) =>
      contained(
        join(
          charDir(id),
          "actions",
          assertId(actionId, "actionId"),
          "takes",
          assertTakeId(takeId),
          "take.json",
        ),
      ),
    // The take's job lifecycle lock — the take.json analogue of jobLockFor for an image. Every take
    // lease/patch/finalize takes it, so two runners cannot double-poll or double-finalize one take.
    takeJobLock: (id, actionId, takeId) =>
      contained(
        join(
          charDir(id),
          "actions",
          assertId(actionId, "actionId"),
          "takes",
          assertTakeId(takeId),
          "take.lock",
        ),
      ),
    frameSetDir(id, actionId, takeId, set) {
      if (!FRAME_SETS.includes(set)) throw new StoreError("BAD_ID", "a frame set is raw or clean");
      return contained(
        join(
          charDir(id),
          "actions",
          assertId(actionId, "actionId"),
          "takes",
          assertTakeId(takeId),
          set,
        ),
      );
    },
    selectionFile: (id, actionId) =>
      contained(join(charDir(id), "actions", assertId(actionId, "actionId"), "selection.json")),
    sheetImage: (id, actionId) =>
      contained(join(charDir(id), "actions", assertId(actionId, "actionId"), `${actionId}.png`)),
    sheetMeta: (id, actionId) =>
      contained(
        join(charDir(id), "actions", assertId(actionId, "actionId"), `${actionId}.neutral.json`),
      ),
    // The `.sheet.json` version-2 file the explicit upgrade verb writes BESIDE the format-1
    // `.neutral.json`, leaving the original in place (spec §4.6). One reader loads either.
    sheetV2Meta: (id, actionId) =>
      contained(
        join(charDir(id), "actions", assertId(actionId, "actionId"), `${actionId}.sheet.json`),
      ),
    captureFile: (label) => contained(join(root, "captures", `${assertId(label, "label")}.png`)),
  };
}

// The store may not exist yet, so check-ignore is asked about a concrete FILE inside it, never
// "<dir>/": in a repo whose .gitignore has a CRLF blank line, `check-ignore --no-index "<dir>/"`
// reports ANY directory as ignored. A file path under a directory-only rule matches without the
// directory existing, and without --no-index a tracked path correctly reads as not ignored.
// Exit 0 = ignored; anything else (1 = not ignored, 128 = not a repo) refuses the store.
// `cwd` is the repository the store belongs to. It matters because `git check-ignore` resolves a
// path against the PROCESS cwd's repository, so a caller serving an arbitrary repoRoot (the capture
// runner, the fixtures, a Companion started from elsewhere) must name that repo here or the query
// path is "outside repository" and a correctly-ignored store falsely reads as not ignored. When
// omitted the process cwd is used, which is right only when it already is the repo.
//
// ONE probe is not enough: a negation (`sprite-studio/*` + `!sprite-studio/session-token`) leaves a
// probe ignored while re-including the secret. So the SECRET's own leaves are asked about too: the
// session token and the tmp/ dir its atomic write stages through.
const STORE_LEAVES = [".ignore-probe", "session-token", "tmp/.ignore-probe"];
export function assertStoreIgnored(root, deps = {}) {
  const { exec = (cmd, args, opts) => spawnSync(cmd, args, opts), cwd } = deps;
  // A storeRoot()-shaped root names its own repository: ask git THERE. A worktree launch derives
  // the primary tree's store, which the worktree's git calls "outside repository".
  const repo = assertStoreRootSafe(root, cwd);
  const base = String(root).replaceAll("\\", "/");
  for (const leaf of STORE_LEAVES) {
    const r = exec("git", ["check-ignore", "-q", `${base}/${leaf}`], {
      encoding: "utf8",
      windowsHide: true,
      cwd: repo === resolve(root) ? cwd : repo,
    });
    if (r.status === 0) continue;
    throw new StoreError(
      "STORE_NOT_IGNORED",
      `refusing to create the Art Studio store: ${root}/${leaf} is not gitignored. Add this line to .gitignore (and no negation under it):\n    ${IGNORE_RULE}`,
    );
  }
}

// The outer repo's ignore rule protects only paths that repo owns. A store that IS, or sits inside,
// a nested repo (a `.git` dir, or a worktree/submodule gitlink FILE) belongs to that repo instead;
// a store root reached through a symlink or junction is wherever it points. Both are refused. The
// intended repo is the one `storeRoot()` derived the root from; any other root shape is checked
// against `cwd` when given, else on its own.
function assertStoreRootSafe(root, cwd) {
  const abs = resolve(root);
  const repoRoot = abs.endsWith(`${sep}${join(STORE_REL)}`)
    ? abs.slice(0, -(join(STORE_REL).length + 1))
    : cwd
      ? resolve(cwd)
      : abs;
  const rel = relative(repoRoot, abs);
  const unsafe = (why) =>
    new StoreError("STORE_UNSAFE_ROOT", `refusing the Art Studio store at ${root}: ${why}`);
  if (escapesDir(rel)) throw unsafe("it lies outside its repository");
  let p = repoRoot;
  for (const part of rel ? rel.split(sep) : [""]) {
    p = part ? join(p, part) : p;
    if (!existsSync(p)) break;
    if (lstatSync(p).isSymbolicLink()) throw unsafe(`${p} is a symlink or junction`);
    if (p !== repoRoot && existsSync(join(p, ".git")))
      throw unsafe(`${p} is a nested git repository or worktree, not ${repoRoot}`);
  }
  if (existsSync(abs)) {
    const real = realpathSync.native(abs);
    const want = join(realpathSync.native(repoRoot), rel);
    const same =
      process.platform === "win32" ? real.toLowerCase() === want.toLowerCase() : real === want;
    if (!same) throw unsafe(`it resolves to ${real}, outside ${repoRoot}`);
  }
  return repoRoot;
}
