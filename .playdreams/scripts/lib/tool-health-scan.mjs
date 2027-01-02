// tool-health-scan — the install health (lib/tool-health.mjs) of every external tool THIS project
// uses, and the one wording each surface gives it (plan E2):
//   status     the row's status column says broken / unsafe / unverifiable, with the reasons and fix
//   preflight  a broken or unsafe tool is reported with the fix; the external-tools check is false
//   banner     one critical `toolsHealth` part for broken and unsafe (never dismissed or snoozed)
//   launcher   unsafe: refuse before any spawn; broken: one stderr line, then start anyway
//              (launchHealth in lib/tool-health.mjs: the launcher stays off tool-detect's imports)
// A healthy tree adds nothing anywhere. File reads only, no spawn: safe on the SessionStart path.
import nodeFs from "node:fs";
import { projectContext } from "../tool-detect.mjs";
import { projectUses, TOOLS } from "../tool-registry.mjs";
import { EXTERNAL_DIR, resolveInstalled } from "./local-pkg.mjs";
import { toolHealth } from "./tool-health.mjs";

const FIX_SHORT = "run tool-currency.mjs install";
const BAD = new Set(["broken", "unsafe"]);

/**
 * [{ id, name, pkg, from, version, status, reasons, fix }] for every installed external tool the
 * project uses (a tool with no install is left to the "not installed" paths). Never throws.
 */
export function healthScan(root, { fs = nodeFs, env = process.env } = {}) {
  const out = [];
  try {
    const ctx = projectContext(root, { fs });
    for (const [id, t] of Object.entries(TOOLS)) {
      if (t.tree !== EXTERNAL_DIR || t.hidden || !projectUses(t, ctx)) continue;
      const { hit } = resolveInstalled(t.pkg, t.bin, { root, env, fs });
      if (!hit) continue;
      const h = toolHealth(t, hit, { fs });
      out.push({ id, name: t.name, pkg: t.pkg, from: hit.from, version: hit.version, ...h });
    }
  } catch {
    /* a health read never blocks a session */
  }
  return out;
}

/** The banner's `toolsHealth` part: one line per broken or unsafe tool, or null. */
export function healthBanner(scan) {
  const lines = scan
    .filter((h) => BAD.has(h.status))
    .map(
      (h) =>
        `[tools] ${h.status === "unsafe" ? "unsafe: " : ""}${h.reasons.join("; ")} — ${FIX_SHORT}`,
    );
  return lines.length ? lines.join("\n") : null;
}

/** `tool-currency.mjs status`: the status cell and bracketed detail for a non-ok tool, or null. */
export function statusCell(h) {
  if (!h || h.status === "ok") return null;
  const detail = [...h.reasons, h.fix].filter(Boolean).join("; ");
  return `${h.status}  [${detail}]`;
}

/** Status rows for non-ok tools that have no reading of their own (a global or PATH install). */
export function extraStatusRows(scan, items, pad) {
  const seen = new Set(items.map((i) => i.id));
  return scan
    .filter((h) => h.status !== "ok" && !seen.has(h.id))
    .map((h) => `${pad(h.id, 34)} ${pad(h.version ?? "?", 14)} ${pad(h.from, 9)} ${statusCell(h)}`);
}
