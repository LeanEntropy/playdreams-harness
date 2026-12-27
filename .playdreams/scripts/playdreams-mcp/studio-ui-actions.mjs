// The studio group's `ui` entries (Task 2.2). Each handler runs in the host worker (deps.hub) and
// sends ONE page event { type: "ui", action, args, tabId } over /api/live to one tab: `tab_id` when
// given, else the most recently focused tab. The page applies it through studio-reducer.js, the
// same reducer its own buttons call, and the schemas below come from that module's constants.

import { quickRange } from "../sprite-studio-assets/list-toolbar.js";
import { PANE_IDS, PANES } from "../sprite-studio-assets/studio-panes.js";
import {
  APPROVED,
  BGS,
  CATEGORIES,
  FILTERS_BY_TAB,
  LOCATIONS,
  MAX_CLIP,
  MAX_IDS,
  MAX_TEXT,
  TABS,
  withCategory,
  ZOOMS,
} from "../sprite-studio-assets/studio-reducer.js";

const TAB_ID = {
  type: "string",
  pattern: "^[A-Za-z0-9_-]{1,128}$",
  description: "the studio tab to act on (from studio_state); default: the focused tab",
};
const text = (description) => ({ type: "string", maxLength: MAX_TEXT, description });
const DAY = { type: "string", pattern: "^(\\d{4}-\\d{2}-\\d{2})?$" };
/** studio_filter's quick ranges → the page's quickRange names (Today, Yesterday, This week). */
const RANGES = Object.freeze({ today: "today", yesterday: "yesterday", "this-week": "week" });
const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
/** The Keys page is the owner's alone: no UI tool but studio_navigate acts on it (Keys plan G1). */
const KEYS_TAB_REFUSAL =
  "Keys are set by the owner on the Keys page; no tool acts on it. For keys, open the Keys page (studio_open route keys) and stop.";

function send(action) {
  return (args, { hub }) => {
    const { tab_id, ...rest } = args;
    const tabId = tab_id ?? hub.focusedTab();
    if (!tabId) throw fail(409, "NO_TAB", "no studio tab is open: call studio_open first");
    if (!hub.hasTab(tabId)) throw fail(404, "UNKNOWN_TAB", `tab ${tabId} is not open`);
    if (action !== "studio_navigate" && hub.tabPage?.(tabId) === "keys")
      throw fail(403, "OWNER_ONLY_ENV", KEYS_TAB_REFUSAL);
    const event = { type: "ui", action, args: rest, tabId };
    hub.sendTo(tabId, "ui", event);
    return event;
  };
}

const entry = (name, description, properties, required = []) => ({
  name,
  kind: "ui",
  scope: "read",
  paid: false,
  destructive: false,
  description,
  schema: {
    type: "object",
    properties,
    ...(required.length ? { required } : {}),
    additionalProperties: false,
  },
  handler: send(name),
});

export const STUDIO_UI_ACTIONS = [
  entry(
    "studio_navigate",
    "Switch the studio tab to images (create, select, inspect), models (3D models only), sprites (clips, frame picker), characters, gallery, settings or keys (owner-only key page: open it and stop; no tool reads or writes a key).",
    { tab: { type: "string", enum: [...TABS] }, tab_id: TAB_ID },
    ["tab"],
  ),
  entry(
    "studio_select",
    "Select items in the studio: art ids or path ids (p-…) in the gallery (one id opens its detail), a take key character/action/take in sprites (opens the picker). An empty list clears the selection.",
    {
      ids: { type: "array", maxItems: MAX_IDS, items: { type: "string", maxLength: 256 } },
      tab_id: TAB_ID,
    },
    ["ids"],
  ),
  {
    ...entry(
      "studio_filter",
      "Filter the gallery, 3D, images or sprites page in the focused studio tab. `tab` names whose filters (gallery: category, kind, origin, actor, model, text; images: subject, tag, op, approved, model, text; sprites (clips): character, action, origin, actor, model, text; models: gallery's but kind). All also take from / to (local days YYYY-MM-DD), range or clear. Without `tab` the facets must be of one tab and apply to the page shown. Only given facets change; an empty string clears one.",
      {
        tab: { type: "string", enum: Object.keys(FILTERS_BY_TAB) },
        category: {
          type: "string",
          enum: [...CATEGORIES],
          description:
            "gallery: game (in build), marketing, progress (worktree/branch), starred, nosource, agent (untracked), screenshots; empty = All",
        },
        location: {
          type: "string",
          enum: [...LOCATIONS],
          description: "gallery, legacy: build = category game, marketing = marketing, else All",
        },
        kind: text("gallery: art kind, e.g. sprite"),
        origin: text(
          "how it was made; gallery: generated, derived, imported, unknown, ...; sprites: generated-video, imported-video, imported-frames",
        ),
        actor: text("gallery, sprites: who made it"),
        character: text("sprites: character (subject) id"),
        action: text("sprites: action id, e.g. walk"),
        subject: text("images: subject slug"),
        tag: text("images: tag"),
        op: text("images: how made, e.g. generate"),
        approved: { type: "string", enum: [...APPROVED], description: "images: yes, no or all" },
        model: text("generating model"),
        text: text("free-text search"),
        from: { ...DAY, description: "made (gallery: or changed) on or after this day" },
        to: { ...DAY, description: "made (gallery: or changed) on or before this day" },
        range: {
          type: "string",
          enum: Object.keys(RANGES),
          description: "quick range: sets From and To",
        },
        clear: {
          type: "boolean",
          description: "true clears From and To",
        },
      },
    ),
    // A legacy `location` is sent as its category, so the page only ever sees the four. A quick
    // range (or clear) becomes the From / To the page's own button sets (gallery-view quickRange).
    handler: (args, deps) => {
      const { location, range, clear, ...rest } = args;
      const mapped = location === undefined ? rest : { ...withCategory({ location }), ...rest };
      delete mapped.location;
      if (range || clear)
        Object.assign(
          mapped,
          quickRange(clear ? "clear" : RANGES[range], new Date(deps.now?.() ?? Date.now())),
        );
      return send("studio_filter")(mapped, deps);
    },
    validate: (args) => {
      if ((args.range || args.clear) && (args.from !== undefined || args.to !== undefined))
        throw fail(400, "BAD_ARGS", "give range or clear, or from / to, not both");
      if (args.range && args.clear) throw fail(400, "BAD_ARGS", "give range or clear, not both");
      // legacy facet, and the date shortcuts (they set from / to)
      const alias = (k) =>
        k === "location" ? "category" : k === "range" || k === "clear" ? "from" : k;
      const facets = Object.keys(args)
        .filter((k) => k !== "tab" && k !== "tab_id")
        .map(alias);
      const fits = (t) => facets.every((k) => FILTERS_BY_TAB[t].includes(k));
      if (args.tab ? fits(args.tab) : Object.keys(FILTERS_BY_TAB).some(fits)) return;
      const off = args.tab ? facets.filter((k) => !FILTERS_BY_TAB[args.tab].includes(k)) : facets;
      throw fail(
        400,
        "BAD_ARGS",
        args.tab
          ? `${off.join(", ")} ${off.length === 1 ? "is not a facet" : "are not facets"} of the ${args.tab} tab`
          : `${off.join(", ")} mix facets of different tabs: name the tab`,
      );
    },
  },
  {
    ...entry(
      "studio_set_view",
      "Set the view in the focused studio tab: the picker's zoom, background behind transparent pixels and onion skin (previous frame under the current one), the Gallery 3D viewer (textures, wireframe, reset framing, play an animation, set the thumbnail from the view), whether the docked chat sidebar is open or folded, and pane widths (the draggable dividers; saved per page).",
      {
        zoom: { type: "integer", enum: [...ZOOMS] },
        bg: { type: "string", enum: [...BGS] },
        onion: { type: "boolean" },
        textures: { type: "boolean", description: "3D: false shows plain clay" },
        wireframe: { type: "boolean" },
        frame: { type: "boolean", description: "3D: true resets the camera to fit the model" },
        animation: {
          type: "string",
          maxLength: MAX_CLIP,
          description: '3D: a clip name to play, "first" for the first clip, "" stops',
        },
        thumbnail: {
          type: "string",
          enum: ["set"],
          description: "3D: save the current view as the thumbnail",
        },
        chat: {
          type: "boolean",
          description: "true opens the chat sidebar, false folds it to its strip",
        },
        widths: {
          type: "object",
          description:
            "pane widths in px, each clamped to its bounds; null resets that pane to its default",
          properties: Object.fromEntries(
            PANE_IDS.map((id) => [
              id,
              {
                // An integer or null (the schema subset has no type unions: validate checks it).
                minimum: PANES[id].min,
                maximum: PANES[id].max,
                description: `${PANES[id].label} (${PANES[id].min}-${PANES[id].max} px)`,
              },
            ]),
          ),
          additionalProperties: false,
        },
        resetWidths: {
          type: "boolean",
          description: "true resets every pane on this page to its default width first",
        },
      },
    ),
    validate: (args) => {
      for (const [id, v] of Object.entries(args.widths ?? {}))
        if (v !== null && !Number.isInteger(v))
          throw fail(400, "BAD_ARGS", `widths.${id} must be a whole number of px or null`);
    },
  },
];
