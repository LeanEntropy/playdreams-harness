// Takes: one imported clip or frame folder per take, under the action that owns it. Nothing here
// spends money. Every sprite-set write goes through mutateCharacter; every path through paths().
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { listFrames } from "./jen-frames-ffmpeg.mjs";
import { decodePng } from "./png-codec.mjs";
import { checkoutOf, mutateFor, revFor, viewFor } from "./sprite-studio-checkout-state.mjs";
import { cleanDirOf, cleanSetOf } from "./sprite-studio-clean-sets.mjs";
import { readJson, writeJsonAtomic } from "./sprite-studio-fs.mjs";
import { formatSeq, parseSeq, StoreError } from "./sprite-studio-ids.mjs";
import { clipUrl, frameUrl } from "./sprite-studio-media.mjs";
import { assertTakeId, frameLeaf, paths } from "./sprite-studio-paths.mjs";
import { mutateCharacter, readCharacter, readLibrary } from "./sprite-studio-store-core.mjs";

export const TAKE_VERSION = 1;
export const CLEANER_VERSION = 1;

export function findAction(doc, actionId) {
  const action = doc.actions.find((a) => a.id === actionId);
  if (!action) throw new StoreError("NOT_FOUND", `no action "${actionId}" on "${doc.id}"`);
  return action;
}

// One past BOTH the recorded takes and any take directory on disk: an import that crashed after
// mkdir but before the sprite set was written leaves a directory nobody recorded.
function nextTakeNumber(action, takesDir) {
  const onDisk = existsSync(takesDir)
    ? readdirSync(takesDir).map((n) => parseSeq("t", n) ?? 0)
    : [];
  const recorded = action.takes.map((t) => parseSeq("t", t) ?? 0);
  return Math.max(0, ...onDisk, ...recorded) + 1;
}

export function allocateTake(root, characterId, actionId, { now } = {}) {
  const p = paths(root);
  const out = mutateCharacter(
    root,
    characterId,
    (draft) => {
      const action = findAction(draft, actionId);
      const takeId = formatSeq("t", nextTakeNumber(action, p.takesDir(characterId, actionId)));
      mkdirSync(p.takeDir(characterId, actionId, takeId), { recursive: true });
      action.takes.push(takeId);
      return takeId;
    },
    { now },
  );
  return { takeId: out.result, rev: out.rev };
}

export function writeTakeRecord(root, characterId, actionId, takeId, record) {
  const p = paths(root);
  return writeJsonAtomic(
    p.takeRecord(characterId, actionId, takeId),
    { version: TAKE_VERSION, ...record },
    p.tmp,
  );
}

// ABSENT and UNREADABLE are two facts and must not collapse into one null: a take with clean
// frames but no take.json is broken (its record should exist), and a take.json that will not parse
// is broken differently again. `readJson(path, null)` returns null for BOTH, so read them apart —
// null ONLY when the file is genuinely absent, a thrown BAD_TAKE_RECORD when it exists but is
// unreadable. Callers decide what a broken take means; they must never silently treat it as gone.
export function readTakeRecord(root, characterId, actionId, takeId) {
  const path = paths(root).takeRecord(characterId, actionId, takeId);
  if (!existsSync(path)) return null;
  try {
    return readJson(path); // no fallback → throws on a corrupt or unreadable file
  } catch {
    throw new StoreError("BAD_TAKE_RECORD", `the take record for "${takeId}" is unreadable`);
  }
}

/** Names the cleaner that produced the pixels, so a different cleaner is a different hash. */
export function importCleanRecipe({ source, sourceSha, cleaner }) {
  return { source, sourceSha, cleaner: cleaner ?? null, cleanerVersion: CLEANER_VERSION };
}

export function recordClean(
  root,
  characterId,
  actionId,
  takeId,
  { recipeHash, frameCount, ifMatchRev, now, target, chosenAt, check } = {},
) {
  // `target` (a resolved checkout) picks whose selection moves; absent or w-main is today's.
  // `check(action)` may refuse by throwing; `chosenAt` marks a choice that a person made.
  const out = mutateFor(
    root,
    characterId,
    actionId,
    checkoutOf(root, target),
    (draft) => {
      const action = findAction(draft, actionId);
      if (!action.takes.includes(takeId)) throw new StoreError("NOT_FOUND", `no take "${takeId}"`);
      check?.(action);
      action.selectedTake = takeId;
      const clean = { takeId, recipeHash, frameCount, ...(chosenAt ? { chosenAt } : {}) };
      action.artifacts = { ...action.artifacts, clean };
      return action.artifacts.clean;
    },
    { ifMatchRev, now, target },
  );
  return { rev: out.rev, clean: out.result };
}

/**
 * Approve a take: make it the action's SELECTED take. It re-points `selectedTake` + `artifacts.clean`
 * at this take's OWN persisted clean set (its `cleanRecipeHash` + `cleanCount`, frozen at import) by
 * running the exact `recordClean` transaction import runs — so approval reuses the staleness chain, it
 * does not invent one. Everything keyed on the clean hash restales the instant the hash moves: the
 * selection (its `dependsOn`), the matte verdict (`matteReviewOf` voids on a hash change), the sheet
 * (stale by its selection/approval edges) and every export (the shared stale-sheet gate refuses).
 * Re-approving a PRIOR take restores all of them to CURRENT, because the clean hash returns to the
 * exact value they were built against — staleness is by hash, never a one-way flag. It spends nothing:
 * no take is re-generated, no money path is touched. If-Match is required so two tabs cannot race the
 * selection; a stale rev is a REVISION_CONFLICT from `mutateCharacter`.
 */
export function approveTake(
  root,
  characterId,
  actionId,
  takeId,
  { ifMatchRev, now = () => new Date().toISOString(), target } = {},
) {
  assertTakeId(takeId);
  if (ifMatchRev == null)
    throw new StoreError(
      "BAD_FIELD",
      "approving a take needs If-Match: <rev>, so two tabs cannot race the selection",
    );
  const action = findAction(readCharacter(root, characterId), actionId);
  if (!action.takes.includes(takeId))
    throw new StoreError("NOT_FOUND", `no take "${takeId}" on "${characterId}/${actionId}"`);
  // The take's own clean facts, frozen at import. A take dir with no readable record (readTakeRecord
  // throws BAD_TAKE_RECORD) or one missing its clean fields cannot be approved — NO_TAKE_RECORD, never
  // a silent approval onto a guessed hash that would mis-stale everything downstream.
  const record = readTakeRecord(root, characterId, actionId, takeId);
  if (!record || typeof record.cleanRecipeHash !== "string" || !Number.isInteger(record.cleanCount))
    throw new StoreError(
      "NO_TAKE_RECORD",
      `take "${takeId}" has no clean frames recorded to approve`,
    );
  return recordClean(root, characterId, actionId, takeId, {
    recipeHash: record.cleanRecipeHash,
    frameCount: record.cleanCount,
    chosenAt: now(),
    ifMatchRev,
    now,
    target,
  });
}

/**
 * Every action whose current take has clean frames. A subject or take that will not read is NOT
 * dropped — that would report a broken clip as "no clip". It is emitted with an `error` code so the
 * page can show it as broken. Genuine absence (no clean artifact, take not selected) still yields
 * no row; only an actual read failure carries `error`.
 */
export function listTakes(root, { checkoutId } = {}) {
  const out = [];
  for (const entry of readLibrary(root).entries) {
    let doc;
    try {
      doc = viewFor(root, readCharacter(root, entry.id), checkoutId);
    } catch (e) {
      out.push({
        characterId: entry.id,
        displayName: entry.displayName ?? entry.id,
        error: e.code ?? "UNREADABLE",
      });
      continue;
    }
    for (const action of doc.actions) {
      const clean = action.artifacts?.clean;
      if (!clean || clean.takeId !== action.selectedTake) continue;
      const base = {
        characterId: doc.id,
        displayName: doc.displayName,
        actionId: action.id,
        takeId: clean.takeId,
        frameCount: clean.frameCount,
        thumbUrl: frameUrl({
          characterId: doc.id,
          actionId: action.id,
          takeId: clean.takeId,
          set: "clean",
          index: 1,
          cleanSet: cleanSetOf(clean, clean.takeId),
        }),
        hasSelection: Boolean(action.artifacts.selection),
      };
      let record;
      try {
        record = readTakeRecord(root, doc.id, action.id, clean.takeId);
      } catch (e) {
        out.push({ ...base, sourceFps: null, source: null, error: e.code ?? "UNREADABLE" });
        continue;
      }
      if (!record) {
        out.push({ ...base, sourceFps: null, source: null, error: "NO_RECORD" });
        continue;
      }
      out.push({
        ...base,
        sourceFps: record.sourceFps ?? null,
        source: record.source ?? null,
        ...takeFacts(record),
      });
    }
  }
  return out;
}

const MAX_PROMPT = 400;
/**
 * What the Sprites toolbar filters and sorts a clip by, from its take record: when it was made,
 * how (an import names its source; a generated take is a job record with provenance), the model
 * and actor of a generated take, and the start of its prompt (search only).
 */
function takeFacts(record) {
  const meta = record.provenanceMeta ?? null;
  const a = meta?.actor;
  const actor =
    a && typeof a === "object" && a.type ? (a.name ? `${a.type}:${a.name}` : a.type) : null;
  const prompt = record.request?.prompt;
  return {
    createdAt: typeof record.createdAt === "string" ? record.createdAt : null,
    origin: record.source ?? (meta || record.kind === "take" ? "generated-video" : null),
    model: meta?.modelId ?? record.request?.modelId ?? null,
    actor,
    prompt: typeof prompt === "string" ? prompt.slice(0, MAX_PROMPT) : null,
  };
}

// The clean frames' pixel size, read off the FIRST frame — display only (the picker shows the take's
// resolution). Zero frames is genuinely no clean set (null), NOT a zero-size one — distinct from a
// frame that lists but will not decode, which leaves the size null rather than collapsing the whole
// take view over a display nicety (that corruption surfaces where the frame is actually read: the
// build/gate path, not here).
function cleanSizeOf(cleanDir, count) {
  if (count === 0) return null;
  try {
    const png = decodePng(readFileSync(join(cleanDir, frameLeaf(1))));
    return { width: png.width, height: png.height };
  } catch {
    return null;
  }
}

// The take's kept source clip as a media url — only when it exists AND is a servable video (mp4 or
// webm); a clip kept as .mov/.mkv has no url and the workspace shows no player. `?v=` is the clip's
// content hash, so a re-import at the same take id (were it ever possible) can never serve stale bytes.
function clipUrlFor(ids, record) {
  const file = record?.clip?.file;
  if (!file) return null;
  const ext = extname(file).slice(1).toLowerCase();
  if (ext !== "mp4" && ext !== "webm") return null;
  const v = record.clip.sha256 ? `?v=${String(record.clip.sha256).slice(0, 12)}` : "";
  return `${clipUrl({ ...ids, ext })}${v}`;
}

/** A take's clean frames as media urls, counted on disk, plus their pixel size. */
export function takeFrames(root, { characterId, actionId, takeId, checkoutId }) {
  const doc = viewFor(root, readCharacter(root, characterId), checkoutId);
  const action = findAction(doc, actionId);
  if (!action.takes.includes(takeId)) throw new StoreError("NOT_FOUND", `no take "${takeId}"`);
  const record = readTakeRecord(root, characterId, actionId, takeId);
  // The view's own clean set for this take when its pointer names one (sprite-studio-clean-sets.mjs).
  const cleanDir = cleanDirOf(root, characterId, actionId, takeId, action.artifacts?.clean);
  const cleanSet = cleanSetOf(action.artifacts?.clean, takeId);
  const count = listFrames(cleanDir).length;
  const frames = [];
  for (let index = 1; index <= count; index++)
    frames.push({
      index,
      url: frameUrl({ characterId, actionId, takeId, set: "clean", index, cleanSet }),
    });
  return {
    rev: revFor(doc, actionId),
    characterId,
    actionId,
    takeId,
    displayName: doc.displayName,
    kind: action.kind,
    sourceFps: record?.sourceFps ?? null,
    current: action.selectedTake === takeId,
    selectedTake: action.selectedTake ?? null,
    // Every take of this action + which one is selected, so the workspace can offer the approval
    // chips. Take ids only — no filesystem path — built from the already-read action, no extra I/O.
    takes: action.takes.map((id) => ({ takeId: id, current: id === action.selectedTake })),
    cleanSize: cleanSizeOf(cleanDir, count),
    clipUrl: clipUrlFor({ characterId, actionId, takeId }, record),
    frames,
  };
}
