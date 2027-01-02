// mcp-wrap/tool-names.mjs — the capability seam between the harness and the installed Unity-MCP.
//
// WHY: Unity-MCP 1.0.0 removed every per-action scene/gameobject/assets/console/editor tool in
// favour of RQL (`rql-query` / `rql-mutate` / `rql-schema`), dropped the reflection tools and
// renamed `script-execute` to `csharp-exec`. Calling a tool the plugin does not have logs a
// console ERROR in the editor (which then fails unity-validate), so the wrapper never guesses:
// it reads which tools the installed plugin lists and picks the first candidate it has. When
// none is listed — or the listing is unreadable — it refuses with UnityCapabilityError before
// anything is dispatched.
//
// This is the ONE place (with mcp-tools.json and tests) that names the removed ids; a policy
// test (unity-removed-tool-ids.test.mjs) keeps them out of every other shipped Unity file.

// Upstream table "Tools removed in 1.0.0" (docs/default-mcp-tools.md at tag 2.0.1) plus the
// reflection tools, removed in 1.x.
export const REMOVED_IN_1_0 = Object.freeze([
  "scene-list-opened",
  "scene-get-data",
  "scene-create",
  "scene-open",
  "scene-save",
  "scene-set-active",
  "scene-unload",
  "gameobject-create",
  "gameobject-duplicate",
  "gameobject-destroy",
  "gameobject-find",
  "gameobject-set-parent",
  "gameobject-modify",
  "object-modify",
  "gameobject-component-add",
  "gameobject-component-get",
  "gameobject-component-modify",
  "gameobject-component-destroy",
  "gameobject-component-list-all",
  "assets-find",
  "assets-get-data",
  "assets-modify",
  "assets-material-create",
  "assets-create-folder",
  "assets-copy",
  "assets-move",
  "assets-delete",
  "assets-refresh",
  "assets-prefab-create",
  "assets-prefab-open",
  "assets-prefab-save",
  "assets-prefab-close",
  "assets-prefab-instantiate",
  "assets-shader-list-all",
  "console-get-logs",
  "console-clear-logs",
  "editor-application-get-state",
  "editor-application-set-state",
  "editor-selection-get",
  "editor-selection-set",
  "reflection-method-find",
  "reflection-method-call",
]);

// The pre-1.0 reflection tools the zero-Roslyn batch path uses where a plugin still has them.
export const REFLECTION_TOOLS = Object.freeze({
  find: "reflection-method-find",
  call: "reflection-method-call",
});

const PLAY_STATE_QUERY = "editor | select isPlaying isPaused isCompiling";

// Each capability: candidates in preference order, and the arguments each candidate takes.
export const CAPABILITIES = Object.freeze({
  exec: {
    candidates: ["csharp-exec", "script-execute"],
    args: (_tool, { csharpCode, isMethodBody } = {}) =>
      isMethodBody ? { csharpCode, isMethodBody: true } : { csharpCode },
  },
  refresh: {
    candidates: ["assets-refresh", "rql-mutate"],
    args: (tool) => (tool === "rql-mutate" ? { query: "editor | call RefreshAssets()" } : {}),
  },
  playStateGet: {
    candidates: ["editor-application-get-state", "rql-query"],
    args: (tool) => (tool === "rql-query" ? { query: PLAY_STATE_QUERY } : {}),
  },
  playStateSet: {
    candidates: ["editor-application-set-state", "rql-mutate"],
    args: (tool, { playing } = {}) =>
      tool === "rql-mutate"
        ? { query: `editor | set isPlaying = ${playing === true}` }
        : { isPlaying: playing === true, isPaused: false },
  },
  verifySample: {
    candidates: ["rql-query", "editor-application-get-state"],
    args: (tool) => (tool === "rql-query" ? { query: PLAY_STATE_QUERY } : {}),
  },
});

export class UnityCapabilityError extends Error {
  constructor(candidates, listed) {
    const seen = listed == null ? "the tool listing was unreadable" : `the plugin lists ${listed.size} tool(s)`;
    super(
      `Unity-MCP offers none of [${candidates.join(", ")}] (${seen}); nothing was sent. ` +
        "Run `node .playdreams/engines/unity/mcp-wrap/cli.mjs version` with the editor open and " +
        "check the installed Unity-MCP plugin version (see .playdreams/engines/unity/VERSION.md).",
    );
    this.name = "UnityCapabilityError";
    this.candidates = [...candidates];
  }
}

const asSet = (listed) => (listed == null ? null : listed instanceof Set ? listed : new Set(listed));

// First candidate the plugin lists; throws (nothing dispatched) on a null/empty listing or none listed.
export function pick(listed, candidates) {
  const set = asSet(listed);
  const hit = set && set.size > 0 ? candidates.find((c) => set.has(c)) : undefined;
  if (!hit) throw new UnityCapabilityError(candidates, set);
  return hit;
}

// { tool, args } for a named capability against a listing (throws like pick).
export function request(capability, listed, input = {}) {
  const cap = CAPABILITIES[capability];
  if (!cap) throw new Error(`unknown Unity capability '${capability}'`);
  const tool = pick(listed, cap.candidates);
  return { tool, args: cap.args(tool, input) };
}

const ID_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/;
const LINE_ID_RE = /^\s*(?:[-*|]\s*)?`?([a-z][a-z0-9]*(?:-[a-z0-9]+)+)`?(?=[\s|,:(]|$)/gm;

function collectNames(node, out) {
  if (typeof node === "string") {
    if (ID_RE.test(node)) out.add(node);
    return;
  }
  if (Array.isArray(node)) {
    for (const n of node) collectNames(n, out);
    return;
  }
  if (!node || typeof node !== "object") return;
  for (const k of ["name", "Name", "id", "Id"])
    if (typeof node[k] === "string" && ID_RE.test(node[k])) out.add(node[k]);
  for (const [k, v] of Object.entries(node)) {
    if (k === "text" && typeof v === "string") collectText(v, out);
    else if (v && typeof v === "object") collectNames(v, out);
  }
}

function collectText(text, out) {
  try {
    collectNames(JSON.parse(text), out);
    return;
  } catch {
    /* not JSON — read it as a line listing */
  }
  for (const m of text.matchAll(LINE_ID_RE)) out.add(m[1]);
}

// The tool ids in a `unity-tool-list` result (structured, JSON-in-text or plain text); null if none.
export function parseToolList(data) {
  const out = new Set();
  if (typeof data === "string") collectText(data, out);
  else collectNames(data, out);
  return out.size > 0 ? out : null;
}

// { isPlaying, isPaused, isCompiling } from either generation's play-state result; null if unreadable.
function textsOf(node, out = []) {
  if (typeof node === "string") out.push(node);
  else if (Array.isArray(node)) for (const n of node) textsOf(n, out);
  else if (node && typeof node === "object") for (const v of Object.values(node)) textsOf(v, out);
  return out;
}

// An RQL `select` answer is a table: a `|`-separated header row naming the columns, then the values.
function readTable(texts, key) {
  for (const t of texts) {
    const lines = t.split(/\r?\n/);
    for (let i = 0; i + 1 < lines.length; i++) {
      const col = lines[i].split("|").findIndex((h) => h.trim().toLowerCase() === key.toLowerCase());
      if (col < 0) continue;
      const v = (lines[i + 1].split("|")[col] ?? "").trim().toLowerCase();
      if (v === "true" || v === "false") return v === "true";
    }
  }
  return undefined;
}

export function parsePlayState(data) {
  const text = typeof data === "string" ? data : JSON.stringify(data ?? "");
  const texts = textsOf(data);
  const read = (key) => {
    const m = new RegExp(`\\\\?"?${key}\\\\?"?\\s*[:=]\\s*\\\\?"?(true|false)`, "i").exec(text);
    return m ? m[1].toLowerCase() === "true" : readTable(texts, key);
  };
  const s = { isPlaying: read("isPlaying"), isPaused: read("isPaused"), isCompiling: read("isCompiling") };
  return typeof s.isPlaying === "boolean" ? s : null;
}

// Wait until the editor reads isCompiling false on `quiet` consecutive polls (an unreadable read is
// busy). A refresh returns before its compile starts (live plugin 2.0.1: ~0.4 s later), and wait-for-ready
// answers at once while the relay is up, so a console read right after a refresh sees the console
// the compile is about to rewrite. Polls the play-state tool (an exec sent mid-compile is refused AND
// logged as a console error). No play-state tool listed => skipped.
export async function waitIdle(call, opts, listed, { quiet = 3, intervalMs = 500, timeoutMs = 180_000 } = {}) {
  let req;
  try {
    req = request("playStateGet", listed);
  } catch {
    return { ok: true, skipped: true };
  }
  const start = Date.now();
  for (let streak = 0; ; ) {
    const r = await call(req.tool, req.args, opts);
    const s = r?.kind === "success" ? parsePlayState(r.data) : null;
    streak = s && s.isCompiling !== true ? streak + 1 : 0;
    if (streak >= quiet) return { ok: true };
    if (Date.now() - start > timeoutMs)
      return { ok: false, reason: `the editor was still compiling after ${Math.round(timeoutMs / 1000)} s` };
    await new Promise((res) => setTimeout(res, intervalMs));
  }
}

let _discovered = null; // a non-null listing, read once per process

export function resetDiscovery() {
  _discovered = null;
}

// The tools the installed plugin lists: the relay's /api/tools, else `unity-tool-list` (which every
// known plugin version has), else null. A successful read is kept for the rest of the process.
export async function discoverTools(opts = {}, deps = {}) {
  if (_discovered) return _discovered;
  const listTools = deps.listTools ?? (async (o) => (await import("./gate.mjs")).listedTools(o));
  const callTool = deps.callTool ?? (async (t, a, o) => (await import("./client.mjs")).call(t, a, o));
  let listed = null;
  try {
    listed = asSet(await listTools(opts));
  } catch {
    listed = null;
  }
  if (!listed || listed.size === 0) {
    try {
      const r = await callTool("unity-tool-list", {}, opts);
      listed = r?.kind === "success" ? parseToolList(r.data) : null;
    } catch {
      listed = null;
    }
  }
  if (listed && listed.size > 0) _discovered = listed;
  return listed && listed.size > 0 ? listed : null;
}
