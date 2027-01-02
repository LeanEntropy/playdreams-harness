// The take workspace's writes as tools (plan 2026-11-20 §2 rule 14, X0): the picker page's Save
// (PUT selection/<c>/<a>), its clean-review verdict (POST frames/<c>/<a>/<t>/approve) and Build
// sprite sheet (POST sheet/<c>/<a>), over the same functions those routes call. Each is a write in
// the caller's checkout (workdir, required), whose selection state they move (plan 2026-11-18 §9.6),
// and each carries the page's If-Match as `rev`.
import { approveClean } from "../sprite-studio-matte.mjs";
import { FPS_MAX, MAX_FRAMES, saveSelection } from "../sprite-studio-selection.mjs";
import { buildSheet } from "../sprite-studio-sheet.mjs";

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const ID = { type: "string", pattern: "^[a-z][a-z0-9-]{0,62}$" };
const TAKE = { type: "string", pattern: "^t-[0-9]{3,6}$" };
const REV = { type: "integer", minimum: 0, description: "the character's revision (If-Match)" };
const closed = (properties, required) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

function run(deps, meta, fn) {
  const root = deps?.studio?.root;
  if (!root) throw fail(503, "NO_STUDIO", "the studio store is not mounted");
  if (!meta?.target?.root) throw fail(400, "WORKDIR_REQUIRED", "pass workdir: your checkout");
  try {
    return fn(root, meta.target, deps.studio.now);
  } catch (e) {
    if (typeof e?.code === "string" && !e.status) throw fail(409, e.code, e.message);
    throw e;
  }
}

const entry = (name, description, schema, handler) => ({
  name,
  kind: "domain",
  scope: "write",
  target: "checkout",
  paid: false,
  destructive: false,
  description,
  schema,
  handler,
});

export const ART_PICKER_ACTIONS = [
  entry(
    "art_save_selection",
    "Save a take's frame selection as the picker's Save does: frames (clean-frame numbers in play order; a repeat is a hold), fps, pingpong, stride, events ({ name, pos }) and optional per-position durationsMs (If-Match: rev).",
    closed(
      {
        characterId: ID,
        actionId: ID,
        takeId: TAKE,
        rev: REV,
        frames: {
          type: "array",
          minItems: 1,
          maxItems: MAX_FRAMES,
          items: { type: "integer", minimum: 1 },
        },
        fps: { type: "integer", minimum: 1, maximum: FPS_MAX },
        pingpong: { type: "boolean" },
        stride: { type: "integer", minimum: 1 },
        events: {
          type: "array",
          maxItems: 64,
          items: closed(
            { name: { type: "string", maxLength: 64 }, pos: { type: "integer", minimum: 0 } },
            ["name", "pos"],
          ),
        },
        durationsMs: {
          type: "array",
          maxItems: MAX_FRAMES,
          items: { type: "integer", minimum: 1 },
        },
      },
      ["characterId", "actionId", "takeId", "rev", "frames", "fps"],
    ),
    (a, deps, meta) =>
      run(deps, meta, (root, target, now) => {
        const { rev, ...sel } = a;
        const out = saveSelection(root, {
          ...sel,
          pingpong: a.pingpong ?? false,
          target,
          ifMatchRev: rev,
          now,
        });
        return { ok: true, rev: out.rev, selection: out.selection };
      }),
  ),
  entry(
    "art_approve_clean",
    "Record the clean review of a take's frames, as the picker's Approve clean does: verdict keyed-accepted (default), keyed-adjusted or opaque (If-Match: rev).",
    closed(
      {
        characterId: ID,
        actionId: ID,
        takeId: TAKE,
        rev: REV,
        verdict: { type: "string", enum: ["keyed-accepted", "keyed-adjusted", "opaque"] },
      },
      ["characterId", "actionId", "takeId", "rev"],
    ),
    (a, deps, meta) =>
      run(deps, meta, (root, target, now) => {
        const { rev, ...ids } = a;
        return { ok: true, ...approveClean(root, { ...ids, ifMatchRev: rev, now, target }) };
      }),
  ),
  entry(
    "art_build_sheet",
    "Build an action's neutral sprite sheet from its selection, as the picker's Build sprite sheet does (If-Match: rev). padding, extrude and maxColumns are optional packing options.",
    closed(
      {
        characterId: ID,
        actionId: ID,
        rev: REV,
        padding: { type: "integer", minimum: 0, maximum: 64 },
        extrude: { type: "integer", minimum: 0, maximum: 16 },
        maxColumns: { type: "integer", minimum: 1, maximum: 64 },
      },
      ["characterId", "actionId", "rev"],
    ),
    (a, deps, meta) =>
      run(deps, meta, (root, target, now) => {
        const { characterId, actionId, rev, ...options } = a;
        return {
          ok: true,
          ...buildSheet(root, { characterId, actionId, options, ifMatchRev: rev, now, target }),
        };
      }),
  ),
];
