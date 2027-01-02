// Action STRUCTURE only. Takes, clips, frames, matte review and selection are plan 2; they
// write into takes[], selectedTake and artifacts{} through mutateCharacter and read their
// stage back through stageOf(). Nothing here stores a status string.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { assertId, StoreError } from "./sprite-studio-ids.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { stageOf } from "./sprite-studio-recipes.mjs";
import { mutateCharacter, readCharacter } from "./sprite-studio-store-core.mjs";

export const PRESETS = {
  character: ["idle", "walk", "run", "attack", "jump", "hurt", "death"],
  effect: ["loop", "burst", "impact", "trail"],
  prop: ["idle", "hit", "break"],
};

export const ACTION_KINDS = ["loop", "one-shot"];

export function addAction(root, id, opts) {
  const { actionId, label, preset, kind, ifMatchRev, now = () => new Date().toISOString() } = opts;
  assertId(actionId, "actionId");
  if (!ACTION_KINDS.includes(kind))
    throw new StoreError("BAD_FIELD", `action kind must be one of ${ACTION_KINDS.join(" | ")}`);
  if (typeof label !== "string" || !label.trim() || label.length > 120)
    throw new StoreError(
      "BAD_FIELD",
      "action label must be a non-empty string of at most 120 characters",
    );
  if (preset !== undefined && typeof preset !== "string")
    throw new StoreError("BAD_FIELD", "action preset must be a string");
  const p = paths(root);
  const out = mutateCharacter(
    root,
    id,
    (draft) => {
      if (draft.actions.some((a) => a.id.toLowerCase() === actionId.toLowerCase()))
        throw new StoreError("ID_TAKEN", `character "${id}" already has an action "${actionId}"`);
      // An explicit preset is validated against the sprite set's own kind (character / effect /
      // prop) — this store is the single mutation authority, so the check belongs here, not in a
      // caller (Task 23's HTTP handler does none). Omitting preset falls back to actionId
      // WITHOUT this check: actionId is already assertId-validated, and a caller must be able to
      // author a custom, non-preset action — forcing the fallback through PRESETS[draft.kind]
      // would make that impossible.
      if (preset !== undefined) {
        const validPresets = PRESETS[draft.kind] ?? [];
        if (!validPresets.includes(preset))
          throw new StoreError(
            "BAD_FIELD",
            `action preset must be one of ${validPresets.join(" | ")} for kind "${draft.kind}"`,
          );
      }
      const action = {
        id: actionId,
        label,
        preset: preset ?? actionId,
        kind,
        prompt: "",
        negativePrompt: "",
        generation: null,
        selectedTake: null,
        takes: [],
        registrationOverride: null,
        registrationFrame: null,
        events: [],
        eventFrame: null,
        artifacts: {},
        costUsd: 0,
        createdAt: now(),
        updatedAt: now(),
      };
      draft.actions.push(action);
      mkdirSync(join(p.actionDir(id, actionId), "takes"), { recursive: true });
      return action;
    },
    { ifMatchRev, now },
  );
  return { rev: out.rev, action: out.result };
}

// §5.9: the owner may override where ONE action registers onto the shared canvas (anchor point, in
// canvas pixels) and which source frame it is measured from (a planted frame, independent of loopIn).
// Both are validated here — the store is the single mutation authority — and both feed the normalized
// recipe (sprite-studio-sheet.mjs), so changing either re-stales that action's sheet and exports and
// ONLY that action's. `undefined` leaves a field unchanged; an explicit `null` clears it.
export function setActionRegistration(root, id, opts) {
  const { actionId, registrationOverride, registrationFrame, ifMatchRev } = opts;
  const now = opts.now ?? (() => new Date().toISOString());
  if (ifMatchRev == null)
    throw new StoreError("BAD_FIELD", "setting registration needs If-Match: <rev>");
  const isAnchorPoint = (v) =>
    v === null ||
    (v !== null &&
      typeof v === "object" &&
      !Array.isArray(v) &&
      Number.isInteger(v.x) &&
      v.x >= 0 &&
      Number.isInteger(v.y) &&
      v.y >= 0);
  if (registrationOverride !== undefined && !isAnchorPoint(registrationOverride))
    throw new StoreError(
      "BAD_FIELD",
      "registrationOverride must be null or { x, y } non-negative integer canvas pixels",
    );
  if (
    registrationFrame !== undefined &&
    registrationFrame !== null &&
    !(Number.isInteger(registrationFrame) && registrationFrame >= 1)
  )
    throw new StoreError(
      "BAD_FIELD",
      "registrationFrame must be null or a source frame number >= 1",
    );
  const out = mutateCharacter(
    root,
    id,
    (draft) => {
      const action = draft.actions.find((a) => a.id === actionId);
      if (!action)
        throw new StoreError("NOT_FOUND", `character "${id}" has no action "${actionId}"`);
      if (registrationOverride !== undefined)
        action.registrationOverride =
          registrationOverride === null ? null : { ...registrationOverride };
      if (registrationFrame !== undefined) action.registrationFrame = registrationFrame;
      action.updatedAt = now();
      return {
        registrationOverride: action.registrationOverride,
        registrationFrame: action.registrationFrame,
      };
    },
    { ifMatchRev, now },
  );
  return { rev: out.rev, ...out.result };
}

// §5.9 recovery path: choose which action is the character's ANCHOR (whose canvas is the shared one).
// It clears the canonical canvas so the next pack of the new anchor re-derives it; every existing sheet
// then reads stale (its frozen canvasRecipe no longer matches the null canvas) until rebuilt onto the
// new canvas. This is the way out of a CANVAS_OVERFLOW: re-anchor to the larger-framed action, rebuild
// it first, then the others scale down onto its bigger canvas. Also lets the owner re-measure an anchor
// (set-anchor to the same action clears the canvas, and re-packing it re-derives from current frames).
export function setAnchorAction(root, id, opts) {
  const { anchorAction, ifMatchRev } = opts;
  const now = opts.now ?? (() => new Date().toISOString());
  if (ifMatchRev == null)
    throw new StoreError("BAD_FIELD", "setting the anchor action needs If-Match: <rev>");
  const out = mutateCharacter(
    root,
    id,
    (draft) => {
      if (!draft.actions.some((a) => a.id === anchorAction))
        throw new StoreError("NOT_FOUND", `character "${id}" has no action "${anchorAction}"`);
      draft.registration = { ...(draft.registration ?? {}), anchorAction, measurement: null };
      draft.canvas = {
        ...draft.canvas,
        width: null,
        height: null,
        anchorX: null,
        anchorY: null,
        bodyHeightPx: null,
      };
      return { anchorAction };
    },
    { ifMatchRev, now },
  );
  return { rev: out.rev, ...out.result };
}

export function listActions(root, id) {
  return readCharacter(root, id).actions.map((a) => ({
    id: a.id,
    label: a.label,
    preset: a.preset,
    kind: a.kind,
    takeCount: a.takes.length,
    stage: stageOf(a),
    costUsd: a.costUsd,
  }));
}
