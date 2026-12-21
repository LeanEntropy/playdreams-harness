// What the shell's own HTML carries so the interface and the chat paint before any page script or
// data fetch has run (owner, 2026-12-15: "load the interface and the chat first and only then
// populate"). Three pieces, all server-built and data-free:
//
//   pageSkeleton(route)  #ss-root's first content: the page title and placeholder blocks shaped like
//                        the page (a tile grid or settings rows). The page script replaces it when it
//                        renders; nothing reads it.
//   chatPlaceholder(tab) the chat frame (header with a "connecting" dot, an empty log, a disabled
//                        composer) docked where the live panel goes. studio-chat-view.js swaps it for
//                        the live panel; a page with no chat session removes it. A classic inline
//                        script applies the remembered fold and width before paint and defines
//                        SS_CHAT_SETTLED, the promise heavy loaders (the 3D runtime, model downloads)
//                        wait on. It fetches nothing.
//   modulePreloads(names) <link rel="modulepreload"> for the whole static import graph of the given
//                        entry modules. Without it the browser discovers the graph one import level
//                        per round trip (every asset is no-store), so the chat appeared only after
//                        the deepest chain had arrived. The graph is read from the allowlisted files
//                        at first use; a name outside the allowlist is never emitted.
import { readFileSync } from "node:fs";
import { assetFile } from "./sprite-studio-shell-assets.mjs";

const esc = (s) =>
  String(s).replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
  );

const PAGES = Object.freeze({
  gallery: [
    "Gallery",
    "Every registered piece of art, where it lives and how it was made.",
    "grid",
  ],
  models: [
    "3D",
    "Every 3D model in the project (glb, gltf, fbx). Select one to open it in the viewer.",
    "grid",
  ],
  images: [
    "Images",
    "Every image in the studio collection: make one, pick one, look closely.",
    "grid",
  ],
  studio: ["Sprites", "Pick a clip, then pick its frames.", "grid"],
  characters: ["3D Character Studio", "Character library", "grid"],
  settings: ["Settings", "", "rows"],
  keys: ["Keys", "", "rows"],
});

const tiles = (n) => '<div class="ss-skel ss-skel-tile"></div>'.repeat(n);
const rows = (n) => '<div class="ss-skel ss-skel-row"></div>'.repeat(n);

/** The route's placeholder layout for #ss-root (an unknown route gets the plain grid). */
export function pageSkeleton(route) {
  const [title, sub, shape] = PAGES[route] ?? [route, "", "grid"];
  const subHtml = sub ? `<p class="screen-sub">${esc(sub)}</p>` : "";
  const body =
    shape === "rows"
      ? rows(6)
      : `<div class="ss-skel ss-skel-bar"></div><div class="g-grid ss-skel-grid">${tiles(12)}</div>`;
  return `<div class="ss-skeleton" data-skeleton aria-busy="true"><header class="screen-head"><h1 class="screen-title">${esc(title)}</h1>${subHtml}</header>${body}</div>`;
}

/** The chat frame shown until the live panel replaces it, plus the pre-paint fold/width script. */
export function chatPlaceholder(tab) {
  const key = JSON.stringify(`ss.widths.${tab}`);
  return `<aside class="sc-panel" id="sc-panel" data-skeleton aria-label="Chat" aria-busy="true"><div class="sc-body"><header class="sc-head"><span class="sc-dot" data-state="connecting" role="img" aria-label="Connecting"></span><h2 class="sc-title">Chat</h2></header><div class="sc-log"><div class="sc-empty">Connecting to the studio&hellip;</div></div><form class="sc-composer"><textarea class="sc-input" rows="1" placeholder="Type a message&hellip;" aria-label="Message" disabled></textarea><button class="sc-send" type="submit" disabled aria-label="Send message">&uarr;</button></form></div></aside>
<script>window.SS_CHAT_SETTLED = new Promise((r) => { window.SS_CHAT_SETTLE = r; });
try { const o = localStorage.getItem("ss.chat.open"), p = document.getElementById("sc-panel");
  if (o === "0" || (o === null && matchMedia("(max-width: 760px)").matches)) p.classList.add("sc-collapsed");
  const w = Number(JSON.parse(localStorage.getItem(${key}) || "{}").chat);
  if (w > 0) document.querySelector(".app").style.setProperty("--w-chat", Math.min(720, Math.max(280, Math.round(w))) + "px");
} catch {}</script>`;
}

// One static import or re-export of a sibling module: `import x from "./a.js"`, `import "./a.js"`,
// `export { y } from "./a.js"`, across lines. Dynamic import() is deliberately not followed.
const IMPORT_RE =
  /(?:^|[\n;])\s*(?:import|export)\s*(?:[\w*{}\s,$]*?\s*from\s*)?["']\.\/([a-z][a-z0-9-]*\.js)["']/g;
const graphs = new Map();

function importsOf(name) {
  if (graphs.has(name)) return graphs.get(name);
  const file = assetFile(name);
  let text = "";
  try {
    text = file ? readFileSync(file, "utf8") : "";
  } catch {}
  const deps = [...text.matchAll(IMPORT_RE)]
    .map((m) => m[1])
    .filter((d) => assetFile(d) !== undefined);
  graphs.set(name, deps);
  return deps;
}

/** Every allowlisted module the entries reach statically, breadth-first, entries' order kept. */
export function moduleGraph(entries) {
  const seen = new Set();
  const queue = entries.filter((e) => assetFile(e) !== undefined);
  while (queue.length) {
    const n = queue.shift();
    if (seen.has(n)) continue;
    seen.add(n);
    queue.push(...importsOf(n));
  }
  return [...seen];
}

/** The <link rel="modulepreload"> tags for the entries' graph; `asset(name)` builds each URL. */
export const modulePreloads = (entries, asset) =>
  moduleGraph(entries)
    .map((n) => `<link rel="modulepreload" href="${asset(n)}" fetchpriority="low">`)
    .join("\n");
