// studio-secret-gate — PreToolUse core (always-on in pretool-dispatch; self-filters by tool name).
// DENIES a session's Read / Edit / Grep / Bash / PowerShell touching the studio link-token file
// (studioPaths(root).linkToken), and Bash / PowerShell / WebFetch naming the page-key routes
// (/api/approve, /api/bootstrap, the auto-approve cap). The link token is a file a session could
// read; with it alone a paid route only ever answers needs_confirmation, and the approve, bootstrap
// and cap routes need the page key.
//
// THIS IS A GUARDRAIL, NOT A TRUST BOUNDARY (as art-bypass-gate.mjs says of its own case). It stops
// the honest shortcut — a `cat` of the token, a curl to /api/approve. It cannot see a path or URL
// assembled at runtime, a script that reads the file itself, or work in an external terminal. The
// real boundary is that the page key exists only in the host worker's memory and the artist's
// browser; a session that can drive that browser is outside it, so Jen's allowlist carries no
// browser-control tool (Task 2.5).
//
// The path logic is block-secret-reads.mjs's own (pathIs, the read-operand extractor, the inline and
// fail-closed layers), imported, never copied. Never spawns. An internal error FAILS CLOSED (studio
// Keys plan G7): a guarded call whose input names the token file, the studio store or an /api/ path
// is denied, instead of the dispatcher's per-core fail-open.
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { bashIoTargets } from "../scripts/lib/bash-io-targets.mjs";
import {
  APPROVE_ROUTE,
  BOOTSTRAP_ROUTE,
  BUDGET_ROUTE,
  CAP_ROUTE,
  ENV_ROUTE,
} from "../scripts/playdreams-mcp/approvals.mjs";
import { studioPaths } from "../scripts/playdreams-mcp/studio-paths.mjs";
import { hasUnresolvableConstruct, inlineReadsMatching, pathIs } from "./block-secret-reads.mjs";

const ROUTES = [
  APPROVE_ROUTE.replace(/\/$/, ""),
  BOOTSTRAP_ROUTE,
  CAP_ROUTE,
  BUDGET_ROUTE,
  ENV_ROUTE,
];
const GLOB = /[*?[{]/;
const TOKEN_REASON =
  "BLOCKED (studio-secret-gate): this would read the studio link token. Sessions reach the studio " +
  "through the playdreams MCP tools, never with the token itself.";
const ROUTE_REASON =
  "BLOCKED (studio-secret-gate): the approve, bootstrap, spend-limit settings, Keys page and auto-approve cap routes are for the " +
  "artist's page, which holds the page key. A paid call answers needs_confirmation: ask the artist " +
  "to click Approve in the studio, then retry with approval_request. (To search code for these " +
  "routes, use the Grep tool.)";

function namesRoute(text) {
  if (typeof text !== "string" || !text) return false;
  let s = text.replaceAll("\\", "/");
  try {
    s = decodeURIComponent(s);
  } catch {}
  s = s.toLowerCase();
  return ROUTES.some((r) => s.includes(r));
}

/** Matchers for one project: the token file, and the store directory holding it. */
function matchers(cwd) {
  const token = studioPaths(cwd).linkToken;
  const rel = relative(cwd, token).replaceAll("\\", "/").toLowerCase();
  const relDir = rel.slice(0, rel.lastIndexOf("/"));
  const norm = (n) => (isAbsolute(n) ? n : resolve(cwd, n)).replaceAll("\\", "/").toLowerCase();
  const isToken = (n) => norm(n).endsWith(`/${rel}`);
  const isStore = (n) => norm(n).replace(/\/+$/, "").endsWith(`/${relDir}`);
  const opts = { cwd };
  return {
    token: (p) => pathIs(p, isToken, opts),
    tokenOrStore: (p) => pathIs(p, (n) => isToken(n) || isStore(n), opts),
    // A glob in the store directory (`.../sprite-studio/*`) can expand to the token.
    globInStore: (p) => GLOB.test(String(p).split(/[/\\]/).at(-1)) && isStore(dirname(String(p))),
  };
}

const mentionsToken = (text) => /session-token/i.test(String(text ?? ""));

function commandReadsToken(cmd, m) {
  const { readTargets } = bashIoTargets(cmd);
  if (readTargets.some((t) => m.tokenOrStore(t) || m.globInStore(t))) return true;
  if (inlineReadsMatching(cmd, mentionsToken)) return true;
  return hasUnresolvableConstruct(cmd) && mentionsToken(cmd);
}

function failClosed(tool, ti) {
  const guarded = ["WebFetch", "Bash", "PowerShell", "Read", "Edit", "Grep"].includes(tool);
  if (!guarded) return { block: false };
  try {
    const s = JSON.stringify(ti ?? {}).toLowerCase();
    if (/session-token|sprite-studio|\/api\//.test(s)) return { block: true, reason: ROUTE_REASON };
    return { block: false };
  } catch {
    return { block: true, reason: ROUTE_REASON };
  }
}

/** `deps.matchers` is a test seam for the token matchers. */
export function decide(payload, { matchers: makeMatchers = matchers } = {}) {
  try {
    const tool = payload?.tool_name ?? "";
    const ti = payload?.tool_input ?? {};
    const cwd = payload?.cwd || process.cwd();
    if (tool === "WebFetch")
      return namesRoute(ti.url) ? { block: true, reason: ROUTE_REASON } : { block: false };
    const shell = tool === "Bash" || tool === "PowerShell";
    if (shell && namesRoute(ti.command)) return { block: true, reason: ROUTE_REASON };
    if (!shell && tool !== "Read" && tool !== "Edit" && tool !== "Grep") return { block: false };
    const m = makeMatchers(cwd);
    const hit =
      ((tool === "Read" || tool === "Edit") && m.token(ti.file_path)) ||
      (tool === "Grep" && m.tokenOrStore(ti.path)) ||
      (shell && typeof ti.command === "string" && commandReadsToken(ti.command, m));
    return hit ? { block: true, reason: TOKEN_REASON } : { block: false };
  } catch {
    return failClosed(payload?.tool_name ?? "", payload?.tool_input);
  }
}
