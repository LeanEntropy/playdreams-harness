// The parity manifest (plan 2026-11-20 §2 rule 14, X0): everything the Studio page can do has a
// tool the chat can call, under the same rules. studio-parity.test.mjs reads the page's shipped
// sources (studio-parity-scan.mjs) and, through studio-parity-rules.mjs, fails when a data-action
// value, a write the page sends or a control has no entry here, when an entry names a tool the
// registry lacks, or when the rules differ. Entry: { id, page, control, action? (a data-action
// value), route? (a scanned write, "POST sprite/save"), tool | exempt (why not), rules[] }. Rules:
//   editTarget  the write lands in the tab's edit target        → the tool requires workdir
//   pageKey     only the artist's own click (the page key)       → a confirm card (destructive), a
//                                                                  paid approval, owner ask or budget request
//   confirm     an in-page confirm (big raise, in build, ...)    → a confirm arg, owner ask, approval
//   paid        spends money (an approval card)                  → a paid tool
// A control that changes only what this tab shows carries data-local and needs no entry.
import { characterEntries } from "./studio-parity-characters.mjs";
import { ownerControls } from "./studio-parity-owner.mjs";

const E = (id, page, control, tool, rules = [], extra = {}) => ({
  id,
  page,
  control,
  tool,
  rules,
  ...extra,
});
const act = (action, page, control, tool, rules) =>
  E(action, page, control, tool, rules, { action });
const route = (r, page, control, tool, rules) => E(r, page, control, tool, rules, { route: r });
const exempt = (r, page, control, why, rules = []) => ({
  id: r,
  page,
  control,
  route: r,
  exempt: why,
  rules,
});

const OWNER =
  "owner-only: the artist's own decision on the page; an agent files the request and the owner decides";
const ENV_OWNER =
  'owner-only: env keys (secret or not) are managed by code on the Keys page alone; no agent or MCP tool reads, writes or edits one. For keys, the chat path is "open the Keys page" (studio_open / studio_navigate route keys)';
const TRANSPORT = "transport: the chat and the page talking to the host, not a Studio action";
const ownerAct = (id, control) =>
  E(id, "settings", control, null, ["pageKey"], { action: id, exempt: OWNER });

export const PAGE_ACTIONS = [
  // Gallery
  act(
    "studio_filter",
    "gallery, images",
    "category chips, facet selects, search, From / To, quick ranges",
    "studio_filter",
  ),
  act("studio_select", "gallery, images", "a tile opens its detail", "studio_select"),
  act("studio_navigate", "all", "the page links including 3D Character Studio", "studio_navigate"),
  act("studio_set_view", "sprites, gallery", "picker view; 3D viewer toolbar", "studio_set_view"),
  act("studio_work_on", "gallery, images", "Work on this", "studio_work_on"),
  act("gallery_rescan", "gallery, sprites", "Rescan", "art_list"),
  act("art_scan_stop", "gallery", "Stop scanning", "art_scan_stop"),
  route("POST gallery/scan/stop", "gallery", "Stop scanning", "art_scan_stop"),
  act("art_delete", "gallery", "Delete, Delete anyway", "art_delete", ["editTarget", "confirm"]),
  act("art_trash_empty", "gallery", "Empty trash and its confirm", "art_trash_empty", ["confirm"]),
  act("art_import_version", "gallery", "Import to <target>, Replace", "art_import_version", [
    "editTarget",
    "confirm",
  ]),
  route("POST gallery/delete", "gallery", "Delete", "art_delete", [
    "editTarget",
    "confirm",
    "pageKey",
  ]),
  route("POST gallery/trash/empty", "gallery", "Empty trash", "art_trash_empty", [
    "confirm",
    "pageKey",
  ]),
  route("POST gallery/import", "gallery", "Import", "art_import_version", [
    "editTarget",
    "confirm",
  ]),
  route(
    "POST gallery/rescan",
    "gallery, sprites",
    "Rescan (the same registry refresh art_list runs)",
    "art_list",
  ),
  route("POST /api/action/studio_work_on", "gallery, images", "Work on this", "studio_work_on"),
  // Images
  act("art_generate_image", "images", "the Create form and Generate", "art_generate_image", [
    "paid",
  ]),
  route("POST images/estimate", "images", "the Generate price", "art_quote"),
  route("POST images/generate", "images", "Generate", "art_generate_image", ["paid"]),
  // Sprites: opening art, the take workspace, generation
  act(
    "studio_sprites_open",
    "sprites",
    "Open from gallery, upload, start / end frame, sheet frames",
    "studio_sprites_open",
  ),
  route(
    "POST open/image",
    "sprites",
    "a start / end frame from the gallery",
    "studio_sprites_open",
  ),
  route("POST open/sheet", "sprites", "a sheet's frames", "studio_sprites_open"),
  route(
    "POST open/sheet/save",
    "sprites",
    "Save the kept frames as a new sheet",
    "studio_sprites_open",
    ["editTarget"],
  ),
  route(
    "POST character/:p/reference",
    "sprites",
    "upload a start / end frame",
    "studio_sprites_open",
  ),
  route(
    "POST upload/:p/:p",
    "sprites",
    "Upload a clip (a gallery clip: mode clip)",
    "studio_sprites_open",
  ),
  act("art_generate_take", "sprites", "the Generate takes form", "art_generate_take", [
    "pageKey",
    "confirm",
    "paid",
  ]),
  route("POST generate", "sprites", "Generate", "art_generate_take", [
    "pageKey",
    "confirm",
    "paid",
  ]),
  act("art_cancel", "sprites", "Cancel a take", "art_cancel", ["pageKey"]),
  route("POST job/:p/:p/:p/cancel", "sprites", "Cancel", "art_cancel", ["pageKey"]),
  act(
    "art_save_selection",
    "sprites",
    "frames, fps, ping-pong, loop, stride, events, Save",
    "art_save_selection",
    ["editTarget"],
  ),
  route("PUT selection/:p/:p", "sprites", "Save", "art_save_selection", ["editTarget"]),
  act("art_reclean", "sprites", "key tolerance and size, Re-clean", "art_reclean", ["editTarget"]),
  route("POST frames/:p/:p/:p/reclean", "sprites", "Re-clean", "art_reclean", ["editTarget"]),
  act("art_approve_clean", "sprites", "matte verdict, Approve clean", "art_approve_clean", [
    "editTarget",
  ]),
  route("POST frames/:p/:p/:p/approve", "sprites", "Approve clean", "art_approve_clean", [
    "editTarget",
  ]),
  act("art_approve_take", "sprites", "Approve take", "art_approve_take", ["editTarget"]),
  route("POST takes/:p/:p/:p/approve", "sprites", "Approve take", "art_approve_take", [
    "editTarget",
  ]),
  act("art_build_sheet", "sprites", "Build sprite sheet", "art_build_sheet", ["editTarget"]),
  route(
    "POST sheet/:p/:p",
    "sprites",
    "Build sprite sheet (the sprite export builds it too)",
    "art_build_sheet",
    ["editTarget"],
  ),
  act("art_export", "sprites", "engine, destination, Export", "art_export", [
    "editTarget",
    "pageKey",
  ]),
  route("POST export/:p/:p", "sprites", "Export", "art_export", ["editTarget", "pageKey"]),
  // Sprites: sprite records
  act(
    "studio_sprite_open",
    "sprites",
    "a sprite record, Reload from the record",
    "studio_sprite_open",
  ),
  act(
    "studio_sprite_adopt",
    "sprites",
    "the adopt form, Save sprite, Re-adopt",
    "studio_sprite_adopt",
    ["editTarget"],
  ),
  route("POST sprite/adopt", "sprites", "Save sprite", "studio_sprite_adopt", ["editTarget"]),
  act("studio_sprite_save", "sprites", "Save", "studio_sprite_save", ["editTarget"]),
  route("POST sprite/save", "sprites", "Save", "studio_sprite_save", ["editTarget"]),
  act("studio_sprite_add_state", "sprites", "Add state from clip", "studio_sprite_add_state", [
    "editTarget",
  ]),
  route(
    "POST sprite/state-from-clip",
    "sprites",
    "a clip opens in the editor",
    "studio_sprite_add_state",
    ["editTarget"],
  ),
  route(
    "POST sprite/state/finish",
    "sprites",
    "the new state lands in the record",
    "studio_sprite_add_state",
    ["editTarget"],
  ),
  act("studio_sprite_resample", "sprites", "Re-sample at", "studio_sprite_resample", [
    "editTarget",
  ]),
  route("POST sprite/resample", "sprites", "Re-sample at", "studio_sprite_resample", [
    "editTarget",
  ]),
  act("studio_sprite_export", "sprites", "engine, Export", "studio_sprite_export", [
    "editTarget",
    "pageKey",
  ]),
  // Settings
  act(
    "studio_settings_set",
    "settings",
    "limits, off boxes, model budgets, video host, Save",
    "studio_settings_set",
    ["pageKey", "confirm"],
  ),
  route(
    "POST /api/settings/budget",
    "settings",
    "Save (and Yes, raise it)",
    "studio_settings_set",
    ["pageKey", "confirm"],
  ),
  ...[
    ["video", "video host Save"],
    ["folders", "Ignored folders"],
    ["screenshots", "Screenshots: keep the newest"],
  ].map(([p, c]) =>
    route(`POST /api/settings/${p}`, "settings", c, "studio_settings_set", ["pageKey"]),
  ),
  route("POST gallery/ignore-folder", "gallery", "Ignore this folder", "studio_settings_set", [
    "pageKey",
  ]),
  act("art_star", "gallery", "the star on a card and in the detail", "art_star"),
  route("POST gallery/star", "gallery", "the star toggle", "art_star"),
  act("art_set_source", "gallery", "Set source / Change, and its Save", "art_set_source"),
  route("POST gallery/source", "gallery", "Set source", "art_set_source"),
  ownerAct("budget_decide", "Approve / Decline / Delete a budget request"),
  ownerAct("budget_code", "Terminal code for a budget request (secret: no tool)"),
  // The Keys page: env writes are owner-only (owner decision 2026-11-30); studio_settings_set
  // refuses env keys with OWNER_ONLY_ENV, studio_settings_get reports set / unset only and the UI
  // tools refuse the Keys tab. studio-parity.test.mjs fails if any Keys control gains a tool.
  E(
    "env_settings",
    "keys",
    "Keys: Save, Yes delete, Add parameter, Yes create and link, Sign in to PlayDreams",
    null,
    ["pageKey"],
    {
      action: "env_settings",
      exempt: ENV_OWNER,
    },
  ),
  exempt("POST /api/settings/env", "keys", "Keys (project .env, publisher file)", ENV_OWNER, [
    "pageKey",
  ]),
  exempt(
    "POST /api/settings/pd-signin",
    "keys",
    "Keys: Sign in to PlayDreams, the trial banner, Switch, Sign out (lib/pd-key-signin.mjs)",
    ENV_OWNER,
    ["pageKey"],
  ),
  exempt("POST /api/approve/:p", "all", "Approve / Reject on an approval card", OWNER, ["pageKey"]),
  exempt("POST /api/approvals/cap", "all", "the auto-approve cap", OWNER, ["pageKey"]),
  exempt("POST /api/chat/retarget", "all", "Send to another session", OWNER, ["pageKey"]),
  exempt("POST /api/chat", "all", "the chat box (+ typed budget decision)", TRANSPORT, ["pageKey"]),
  exempt(
    "POST /api/state",
    "all",
    "the page reports what it shows (studio_state reads it)",
    TRANSPORT,
  ),
  exempt("POST /api/focus", "all", "the focused tab (where ui events land)", TRANSPORT),
  exempt("POST /api/capture", "all", "the page's answer to studio_screenshot", TRANSPORT),
  exempt(
    "POST gallery/model-thumb/:p/:p",
    "gallery",
    "3D thumb",
    "page render; chat: studio_set_view",
  ),
  exempt(
    "POST gallery/viewer/fetch",
    "gallery, settings",
    "the 3D viewer runtime download (first model open, Settings Download now)",
    "runtime fetch: opening a model (studio_select) makes the page ask for it; art_show reports its status",
  ),
  exempt(
    "POST /api/bootstrap",
    "all",
    "the tab's session start (studio_open's code for the token)",
    TRANSPORT,
  ),
  ...ownerControls({ E, exempt, OWNER }),
  ...characterEntries({ act, route, exempt, E, OWNER, TRANSPORT }),
];
