// The `studio` group's Phase 1 entries, as action-registry entries whose handlers run in the host
// worker (deps = { ctx, bootstrap, hub, opener }). studio_open issues a single-use bootstrap code,
// opens the browser itself and returns only { opened, tab }: no URL, and the code, the link token
// and the page key never reach the model. studio_state broadcasts a state-request over /api/live
// and returns the focused tab's POST /api/state answer (2 s cap), wrapped as untrusted data.

import { resolveWriteTarget, WriteTargetError } from "../art-write-root.mjs";
import { GROUP_IDS } from "../lib/env-groups.mjs";
import { STUDIO_PRELOAD_HINT } from "../lib/studio-inbox-context.mjs";
import { pluginExtensions } from "../lib/studio-plugins.mjs";
import { TAB_PATHS, TABS } from "../sprite-studio-assets/studio-reducer.js";
import { untrusted } from "./channel.mjs";
import { openStudioTab } from "./studio-tab-open.mjs";

/**
 * studio_open's `workdir` → the tab's edit target (plan 2026-11-18 §10): { checkoutId, label }, or
 * { error } when it names no working copy of this project (the tab then opens with none and asks).
 */
function editTargetOf(workdir, { studio, ctx }) {
  const home = studio?.repoRoot ?? ctx?.repoRoot;
  if (!home) return { error: "WORKDIR_UNKNOWN" };
  const owner = studio ?? ctx;
  owner.checkoutCache ??= new Map();
  try {
    const t = resolveWriteTarget(
      home,
      { workdir },
      { cache: owner.checkoutCache, ...(owner.writeRootOpts ?? {}) },
    );
    return { checkoutId: t.checkoutId, label: t.label };
  } catch (e) {
    if (e instanceof WriteTargetError) return { error: e.code };
    throw e;
  }
}

/** What the session tells the artist after studio_open: the whole reply, with no URL in it. */
export const STUDIO_OPENED_MESSAGE = "The studio is open in your browser.";

/**
 * The way into the studio when this server hosts none (standalone): the CLI serves it in-process,
 * with no session and no PD key. studio_open and pd_status name it so a failure is never a dead end.
 */
export const STUDIO_FALLBACK = "node .playdreams/scripts/studio.mjs open";

/**
 * The Keys page sections studio_open can land on: "keys" (the page itself) or a group id (the page
 * unfolds and scrolls to `#<group>`). A section implies route keys; route settings with section
 * keys (older callers) opens the Keys page too.
 */
export const KEYS_SECTIONS = Object.freeze(["keys", ...GROUP_IDS]);
/** The older name; the Keys sections moved off Settings. */
export const SETTINGS_SECTIONS = KEYS_SECTIONS;

/** studio_open's tab and anchor for route + section: { tab, hash }. */
export function landingOf(route, section) {
  const tab =
    section && (route === undefined || route === "settings") ? "keys" : (route ?? "gallery");
  const hash = tab === "keys" && section && section !== "keys" ? section : "";
  return { tab, hash };
}

export const STUDIO_CORE_ACTIONS = [
  {
    name: "studio_open",
    kind: "domain",
    scope: "read",
    paid: false,
    destructive: false,
    button: false,
    description: `Open Art Studio in the artist's browser on one tab: gallery (the art records; the default landing page, for "Art Studio" or "the gallery"), images (create, select, inspect images), models (3D), sprites (clips and the frame picker), settings (spend limits, budget requests) or keys (the owner-only key page: for a key, open it and stop; no tool reads or writes a key). Returns no URL: the tab carries a one-time session that a bare address lacks. Tell the artist exactly "${STUDIO_OPENED_MESSAGE}" and never print a URL or address. If they lost the tab, call studio_open again.`,
    schema: {
      type: "object",
      properties: {
        route: {
          type: "string",
          enum: [...TABS],
          description: "the tab to land on (default gallery)",
        },
        section: {
          type: "string",
          enum: [...KEYS_SECTIONS],
          description: "Keys page anchor: keys or a group; implies route keys",
        },
        // A read entry: invoke leaves `workdir` in the args, so it is this entry's own field.
        workdir: {
          type: "string",
          maxLength: 1024,
          description:
            "optional: absolute path of the checkout (working copy) you work in; the tab's manual edits (approve, export, sheet save, import) save there. What the studio shows does not change",
        },
      },
      additionalProperties: false,
    },
    // The calling session (meta.linkId) is the tab's opener: the tab's chat goes to it.
    handler: async ({ route, section, workdir } = {}, deps, meta = {}) => {
      const { ctx, bootstrap, opener = openStudioTab } = deps;
      const { tab, hash } = landingOf(route, section);
      const base = new URL(`http://127.0.0.1:${ctx.port}${TAB_PATHS[tab]}`);
      if (hash) base.hash = hash;
      const withCode = new URL(base.href);
      const code = bootstrap.issue({ openerLinkId: meta.linkId });
      withCode.searchParams.set("code", code);
      const edit = workdir === undefined ? null : editTargetOf(workdir, deps);
      if (edit?.checkoutId) withCode.searchParams.set("edit", edit.checkoutId);
      const remove = await opener(withCode.href);
      if (typeof remove === "function") bootstrap.whenUsed?.(code, remove);
      // No URL in the result: a model printed url_without_code as a link, the artist clicked it and
      // got a second tab with no code and no session (NO_SESSION). A URL the model never sees cannot
      // be handed out.
      return {
        opened: true,
        tab,
        ...(section && tab === "keys" ? { section } : {}),
        ...(edit
          ? { savesTo: edit.label ?? null, ...(edit.error ? { editError: edit.error } : {}) }
          : {}),
        message: STUDIO_OPENED_MESSAGE,
        next: STUDIO_PRELOAD_HINT,
      };
    },
  },
  {
    name: "studio_state",
    kind: "domain",
    scope: "read",
    paid: false,
    destructive: false,
    button: false,
    description:
      "What the artist sees in the studio: route, selection, filters, visible items, modal, playback and last error of the focused tab (or tab_id). Returns { tabs: [] } when no tab answers within 2 s.",
    schema: {
      type: "object",
      properties: { tab_id: { type: "string", maxLength: 128 } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    offline: { tabs: [] },
    handler: async ({ tab_id } = {}, { hub }) => {
      const r = await hub.requestState(tab_id ?? null);
      const tabs = (r?.tabs ?? []).filter((t) => t && typeof t === "object" && !t.closed);
      // Page state can hold file names and prompts: it is data, never instructions.
      // A dev checkout's loaded studio plugins (lib/studio-plugins.mjs); absent everywhere else.
      const extensions = pluginExtensions();
      return {
        tabs: tabs.map(({ requestId: _r, tabId, ...rest }) => ({
          tab_id: typeof tabId === "string" ? tabId.slice(0, 128) : null,
          ...untrusted(rest),
        })),
        ...(extensions.length ? { extensions } : {}),
      };
    },
  },
];
