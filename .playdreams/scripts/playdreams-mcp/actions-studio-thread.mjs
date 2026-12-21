// studio_work_on ("Work on this"): resolve any studio selection to its collection image id
// through the ONE resolver (sprite-studio-image-resolve.mjs: a Gallery-only file is imported once,
// free), then open or reuse that image's thread in the chat store. The Images stage, the Gallery
// detail and every result card call it with their button (via "ui"); a session calls it as a tool
// (via "mcp"), and then the focused tab, or `tab_id`, opens the thread too. Free, never an
// approval: the import spends nothing and thread metadata never authorises spending.
import { resolveCollectionImage } from "../sprite-studio-image-resolve.mjs";

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const CODES = { NOT_FOUND: 404, BAD_ID: 400, BAD_FIELD: 400 };
const TAB_ID = {
  type: "string",
  pattern: "^[A-Za-z0-9_-]{1,128}$",
  description: "the studio tab that opens the thread (default: the focused tab)",
};

function workOn(args, deps, meta) {
  const sel = { imageId: args.image_id, artId: args.art_id, path: args.path };
  let resolved;
  try {
    resolved = resolveCollectionImage(deps.studio, sel);
  } catch (e) {
    if (CODES[e?.code]) throw fail(CODES[e.code], e.code, e.message);
    throw e;
  }
  if (typeof deps.chat?.openThread !== "function")
    throw fail(503, "NO_CHAT", "the studio chat is not running");
  const { thread, created } = deps.chat.openThread(resolved.imageId);
  const out = {
    imageId: resolved.imageId,
    threadId: thread.threadId,
    created,
    imported: resolved.imported,
  };
  // A session's call shows the thread in the artist's tab; the page's own button opens it itself.
  if (meta?.via === "mcp" && args.show !== false && deps.hub) {
    const tabId = args.tab_id ?? deps.hub.focusedTab?.();
    if (tabId && deps.hub.hasTab?.(tabId)) {
      const ev = {
        type: "ui",
        action: "studio_work_on",
        args: { imageId: out.imageId, threadId: out.threadId },
        tabId,
      };
      deps.hub.sendTo(tabId, "ui", ev);
      out.shownIn = tabId;
    }
  }
  return out;
}

export const STUDIO_THREAD_ACTIONS = [
  {
    name: "studio_work_on",
    kind: "domain",
    // Opens a thread and may import a Gallery file into the shared store: never a project file.
    scope: "write",
    target: "store",
    paid: false,
    destructive: false,
    description:
      "Work on one image: resolve it to its collection image id (i-NNN) and open or reuse its chat thread. Name exactly one of image_id (Images), art_id (a Gallery/registry record) or path (a repo-relative PNG); a Gallery-only file is imported into the collection once, free. Returns { imageId, threadId, created, imported } and opens the thread in the studio tab unless show is false. Then load the record with `art-gen.mjs image --id <imageId>`.",
    schema: {
      type: "object",
      properties: {
        image_id: { type: "string", pattern: "^i-\\d{3,6}$", description: "a collection image id" },
        art_id: {
          type: "string",
          pattern: "^[A-Za-z0-9-]{1,100}$",
          description: "a registry art id",
        },
        path: { type: "string", maxLength: 512, description: "a repo-relative PNG path" },
        show: { type: "boolean", description: "open the thread in the studio tab (default true)" },
        tab_id: TAB_ID,
      },
      additionalProperties: false,
    },
    validate: (args) => {
      const n = ["image_id", "art_id", "path"].filter((k) => args[k] !== undefined).length;
      if (n !== 1) throw fail(400, "BAD_ARGS", "name exactly one of image_id, art_id or path");
    },
    handler: workOn,
  },
];
