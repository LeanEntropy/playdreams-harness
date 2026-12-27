// The pd-gdk migration's probe side (split out of pd-gdk.mjs for the line cap): the composed base,
// the default probe of the shipped pd-game-design-knowledge upstream, and the probe reason → fix-line
// mapping. A cause in THIS project (a pending fragment sidecar, no shipped upstream) gets its own
// reason and a fix line naming the command that clears it — never pd-auth's "unreachable".
import nodeFs from "node:fs";
import { join } from "node:path";
import { GDK_NEW } from "../lib/mcp-renamed.mjs";
import { fixLine, REASONS } from "../lib/pd-key-reasons.mjs";
import { buildMcpConfig, MCP_FRAGMENT_PENDING, pendingFragmentLine } from "../mcp-build.mjs";
import { hostedServerEntry } from "../playdreams-mcp/hosted-support.mjs";

const RERUN = "node .playdreams/scripts/migrations/pd-gdk.mjs";
const LOCAL_FIX = {
  "mcp-fragment-pending": (p) =>
    `${pendingFragmentLine(p?.length ? p : [".playdreams/mcp-base.json.harness-new"])}; then re-run ${RERUN}`,
  "no-gdk-entry": () =>
    `no ${GDK_NEW} upstream in .playdreams/scripts/playdreams-mcp/hosted-upstreams.json — update the harness, then re-run ${RERUN}`,
};

/** The fix line for a recorded probe reason (`pending` = the sidecars, for mcp-fragment-pending). */
export const fixFor = (reason, pending) =>
  Object.hasOwn(LOCAL_FIX, reason) ? LOCAL_FIX[reason](pending) : fixLine(reason);

/** No key was found, so no request was sent (a server that refuses a key gives its own reason). */
export const noKey = (v) => /^no key/.test(String(v?.reason ?? ""));

/** A probe verdict → its reason code: a local cause, a PD key reason, else missing/unreachable. */
export const codeOf = (v) => {
  const why = String(v?.reason ?? "");
  if (REASONS.includes(why) || Object.hasOwn(LOCAL_FIX, why)) return why;
  return noKey(v) ? "missing" : "unreachable";
};

/**
 * The project's mcp-base.json servers, read raw: addPdGdkEntries takes only its pd-game-design-knowledge
 * entry from here. The shipped base no longer carries one (the unified server forwards to it), so an
 * up-to-date project gains no pd- entry; an older base still hands its own over.
 */
export function composedBase(root) {
  try {
    const base = JSON.parse(
      nodeFs.readFileSync(join(root, ".playdreams", "mcp-base.json"), "utf8"),
    );
    return { mcpServers: base?.mcpServers ?? {} };
  } catch {
    return { mcpServers: {} };
  }
}

/** The default probe: the shipped pd-game-design-knowledge upstream against the service contract. */
export async function probeFromBase(root, env) {
  const { probeHosted } = await import("../mcp-probe.mjs");
  try {
    buildMcpConfig({ root });
  } catch (e) {
    if (e?.code === MCP_FRAGMENT_PENDING)
      return { status: "unverifiable", reason: "mcp-fragment-pending", pending: e.pending };
  }
  const entry = hostedServerEntry(root, GDK_NEW);
  if (!entry) return { status: "unverifiable", reason: "no-gdk-entry" };
  return probeHosted(root, GDK_NEW, { entry: JSON.stringify(entry), osEnv: env });
}
