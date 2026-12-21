// The sprite workspace from the chat (plan 2026-11-20 §6, X0): one tool per Sprites-page action
// over the same server code its routes call (sprite-studio-api-sprite.mjs, the S5-S8 routes, and
// the sheet/export routes). Every one is a write with a REQUIRED `workdir` (invoke resolves it to
// meta.target), as the page's routes require the tab's edit target:
//   studio_sprite_open       GET sprite            load a record into the store (store-class)
//   studio_sprite_adopt      POST sprite/adopt     a sheet with a recorded grid → a record
//   studio_sprite_save       POST sprite/save      the store's sprite → its record (If-Match rev)
//   studio_sprite_add_state  POST sprite/state-from-clip, then POST sprite/state/finish (finish)
//   studio_sprite_resample   POST sprite/resample  re-extract a state's clip at a new fps
//   studio_sprite_export     POST sheet/… per state, then POST export/… (destructive: a confirm
//                            card, as the page's export needs the page key)
// Extraction runs in the import queue: poll it with studio_sprites_open mode status (upload_id).

import { adoptHints } from "../sprite-record-adopt.mjs";
import { resampleState } from "../sprite-record-clip-resample.mjs";
import { finishClipState, stateFromClip } from "../sprite-record-clip-state.mjs";
import { bundlePaths } from "../sprite-record-io.mjs";
import { adoptFromPick, openSprite, saveFromStore } from "../sprite-record-workspace.mjs";
import { runExport } from "../sprite-studio-api-export.mjs";
import { resolvePick } from "../sprite-studio-open.mjs";
import { buildSheet } from "../sprite-studio-sheet.mjs";
import { spritesQuery } from "./actions-studio-sprites.mjs";
import { actorFor } from "./art-actor.mjs";

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const ID = { type: "string", pattern: "^[a-z][a-z0-9-]{0,62}$" };
const ART_ID = {
  type: "string",
  pattern: "^[A-Za-z0-9-]{1,100}$",
  description: "a Gallery art id",
};
const SEC = (d) => ({ type: "number", minimum: 0, maximum: 36000, description: d });
const FPS = { type: "number", minimum: 1, maximum: 60, description: "frames per second sampled" };
const REV = { type: "integer", minimum: 0, description: "the record's rev (If-Match)" };
const TAB_ID = {
  type: "string",
  pattern: "^[A-Za-z0-9_-]{1,128}$",
  description: "the studio tab to show it in (default: the focused tab)",
};
const closed = (properties, required = []) => ({
  type: "object",
  properties,
  ...(required.length ? { required } : {}),
  additionalProperties: false,
});

/** Run one route body against the studio context; a store refusal keeps its code and status. */
function run(deps, meta, fn) {
  const studio = deps?.studio;
  if (!studio?.root) throw fail(503, "NO_STUDIO", "the studio store is not mounted");
  if (!meta?.target?.root) throw fail(400, "WORKDIR_REQUIRED", "pass workdir: your checkout");
  try {
    return fn(studio, meta.target);
  } catch (e) {
    if (e?.code === "CLIP_TOO_LONG")
      return { ok: false, code: e.code, error: e.message, sampling: e.detail };
    if (typeof e?.code === "string" && !e.status)
      throw fail(e.code === "NOT_FOUND" ? 404 : 409, e.code, e.message);
    throw e;
  }
}

/** Land the artist's tab on the sprite, as the page's own link would. */
function show(args, deps, out) {
  const tabId = args.tab_id ?? deps.hub?.focusedTab?.();
  if (args.show === false || !tabId || !deps.hub?.hasTab?.(tabId)) return out;
  const query = spritesQuery("sprite", out, args);
  deps.hub.sendTo(tabId, "ui", {
    type: "ui",
    action: "studio_sprites_open",
    args: { query },
    tabId,
  });
  return { ...out, shownIn: tabId };
}

const jsonRelOf = (a) => a.path ?? bundlePaths(".", a.character_id).json;
const clipBody = (a) => ({
  clipId: a.clip_id,
  characterId: a.character_id,
  name: a.name,
  inSec: a.in_sec,
  outSec: a.out_sec,
  sampledFps: a.sampled_fps,
});

function exportSprite(a, deps, meta) {
  return run(deps, meta, (studio, target) => {
    const view = openSprite(studio, { path: jsonRelOf(a) }, { target });
    let last = null;
    for (const st of view.media.states) {
      if (!st.actionId) continue;
      const ids = { characterId: view.characterId, actionId: st.actionId };
      const r = buildSheet(studio.root, {
        ...ids,
        options: {},
        ifMatchRev: st.rev,
        now: studio.now,
        target,
      });
      last = { ...ids, rev: Number.isInteger(r.rev) ? r.rev : st.rev };
    }
    if (!last) throw fail(409, "NO_FRAMES", "no state has frames to export");
    const actor = actorFor(meta, { chat: deps.chat, login: deps.login });
    const { rev, ...ids } = last;
    return { ok: true, ...runExport(studio, a.engine, ids, a.dest, rev, actor, target) };
  });
}

const entry = (name, cls, description, schema, handler, over = {}) => ({
  name,
  kind: "domain",
  scope: "write",
  target: cls,
  paid: false,
  destructive: false,
  description,
  schema,
  handler,
  ...over,
});

export const STUDIO_SPRITE_RECORD_ACTIONS = [
  entry(
    "studio_sprite_open",
    "store",
    "Open a sprite record (path: its .sprite.json, or id: an art id or sprite:<id> of a file it names) from your workdir into the sprite workspace: states, frames, source clips with in/out, prompts. Returns doc, characterId, jsonRel, missing and media; lands the studio tab on it unless show is false. reload: true replaces unsaved workspace edits with the record.",
    closed({
      path: { type: "string", maxLength: 400, description: "the record's project-relative path" },
      id: { type: "string", pattern: "^(sprite:[a-z][a-z0-9-]{0,62}|[A-Za-z0-9-]{1,100})$" },
      reload: { type: "boolean" },
      show: { type: "boolean" },
      tab_id: TAB_ID,
    }),
    (a, deps, meta) =>
      run(deps, meta, (studio, target) =>
        show(
          a,
          deps,
          openSprite(studio, { path: a.path, id: a.id }, { target, reload: a.reload === true }),
        ),
      ),
    {
      validate: (a) => {
        if (!a.path === !a.id) throw fail(400, "BAD_ARGS", "pass exactly one of path or id");
      },
    },
  ),
  entry(
    "studio_sprite_adopt",
    "checkout",
    "Adopt a Gallery sheet with a recorded grid (id: its art id; studio_sprites_open mode adopt shows the hints) into a sprite record in your workdir. Optional source_clip links the video it came from with in/out; fps sets the first state's playback rate. The sheet itself is never written.",
    closed(
      {
        id: ART_ID,
        sprite_id: ID,
        display_name: { type: "string", maxLength: 120 },
        kind: { type: "string", maxLength: 32 },
        fps: {
          type: "number",
          minimum: 1,
          maximum: 120,
          description: "the first state's playback fps",
        },
        source_clip: closed(
          { id: ART_ID, in_sec: SEC("clip in"), out_sec: SEC("clip out"), sampled_fps: FPS },
          ["id"],
        ),
      },
      ["id"],
    ),
    (a, deps, meta) =>
      run(deps, meta, (studio, target) => {
        const c = a.source_clip;
        const sourceClip = c && {
          id: c.id,
          inSec: c.in_sec,
          outSec: c.out_sec,
          sampledFps: c.sampled_fps,
        };
        const body = {
          id: a.id,
          spriteId: a.sprite_id,
          displayName: a.display_name,
          kind: a.kind,
          sourceClip,
        };
        if (a.fps) {
          // The form's Playback fps: the recorded hints with the first state's rate replaced.
          const hints = adoptHints(target.root, resolvePick(studio, { id: a.id }, "sheet").rel);
          if (hints?.states?.length) hints.states[0].fps = a.fps;
          if (hints) body.hints = hints;
        }
        return { ok: true, ...adoptFromPick(studio, body, target) };
      }),
  ),
  entry(
    "studio_sprite_save",
    "checkout",
    "Save the sprite workspace's sprite (character_id) into its record in your workdir (rev: the record's rev from studio_sprite_open; omit for a new record). Saving with no edits changes no file (changed: false).",
    closed({ character_id: ID, rev: REV }, ["character_id"]),
    (a, deps, meta) =>
      run(deps, meta, (studio, target) => ({
        ok: true,
        ...saveFromStore(studio, { characterId: a.character_id, ifMatchRev: a.rev }, target),
      })),
  ),
  entry(
    "studio_sprite_add_state",
    "checkout",
    "Add a state to a sprite from a Gallery clip (clip_id; no character_id makes a new sprite named after the clip), sampled at the clip's own fps unless sampled_fps, in_sec/out_sec trim it. Answers 202-style { characterId, actionId, uploadId }: poll studio_sprites_open mode status, then call again with character_id, action_id and finish: true to save it into the record (also after studio_sprite_resample). A clip over 1024 frames answers CLIP_TOO_LONG with sampling: give in/out or a lower rate.",
    closed({
      clip_id: ART_ID,
      character_id: ID,
      action_id: ID,
      name: { type: "string", maxLength: 80 },
      in_sec: SEC("clip in"),
      out_sec: SEC("clip out"),
      sampled_fps: FPS,
      finish: { type: "boolean", description: "save the extracted state into the record" },
    }),
    (a, deps, meta) =>
      run(deps, meta, (studio, target) =>
        a.finish
          ? {
              ok: true,
              ...finishClipState(
                studio,
                { characterId: a.character_id, actionId: a.action_id },
                target,
              ),
            }
          : { ok: true, ...stateFromClip(studio, clipBody(a), { target }) },
      ),
    {
      validate: (a) => {
        if (a.finish && !(a.character_id && a.action_id))
          throw fail(400, "BAD_ARGS", "finish needs character_id and action_id");
        if (!a.finish && !a.clip_id) throw fail(400, "BAD_ARGS", "pass clip_id (or finish: true)");
      },
    },
  ),
  entry(
    "studio_sprite_resample",
    "checkout",
    "Re-extract a sprite state's clip at a new fps in place (rev: the record's rev). Then studio_sprite_add_state with finish: true remaps the selected frames by time and reports what did not map.",
    closed({ character_id: ID, action_id: ID, fps: FPS, rev: REV }, [
      "character_id",
      "action_id",
      "fps",
      "rev",
    ]),
    (a, deps, meta) =>
      run(deps, meta, (studio, target) => ({
        ok: true,
        ...resampleState(
          studio,
          { characterId: a.character_id, actionId: a.action_id, fps: a.fps, ifMatchRev: a.rev },
          target,
        ),
      })),
  ),
  entry(
    "studio_sprite_export",
    "checkout",
    "Export a sprite (character_id, or path of its record) to an engine (godot | unity | phaser) in your workdir: builds every state's sheet, then runs the engine export under dest. Destructive (it overwrites engine files): the artist confirms in the studio; retry with approval_request.",
    closed(
      {
        character_id: ID,
        path: { type: "string", maxLength: 400, description: "the record's project-relative path" },
        engine: { type: "string", enum: ["godot", "unity", "phaser"] },
        dest: { type: "string", maxLength: 400, description: "a folder relative to the game dir" },
      },
      ["engine"],
    ),
    exportSprite,
    {
      destructive: true,
      validate: (a) => {
        if (!a.character_id && !a.path) throw fail(400, "BAD_ARGS", "pass character_id or path");
      },
    },
  ),
];
