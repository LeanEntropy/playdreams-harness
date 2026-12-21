// mcp-hook-matchers — a project's OWN hooks whose matcher still names an old pd- MCP tool id. After
// the switch to the unified `playdreams` server (config.json `mcp.unified: true`) those tools are
// gone, so such a hook silently never fires again. The updater rewrites the stock matchers and the
// migration renames permissions.allow; nothing rewrites a user's hook, so this only WARNS.
// Stock entries (a command under .playdreams/hooks/ — settings-hooks-merge's hookFileOf) are skipped.
// The rename itself is lib/pd-tool-names.mjs's toUnified (one mapping, lib/mcp-renamed.mjs).
// Cheap by design: the checker stats three files and returns the cached answer unless one changed;
// only a miss reads them (and loads the heavier hookFileOf module). No spawn. Fail-open.
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { unifiedPrefixOf } from "./mcp-renamed.mjs";
import { toUnified } from "./pd-tool-names.mjs";

export const CACHE_REL = ".playdreams/var/state/mcp-hook-matchers.json";
export const SETTINGS_FILES = Object.freeze([
  ".claude/settings.json",
  ".claude/settings.local.json",
]);
const CONFIG_REL = ".playdreams/config.json";
// A literal tool id in a matcher. A server name never holds `__`; `[_-]` / `[-_]` classes are
// collapsed to `-` first, so a regex spelling of a server name still reads as that name.
const TOOL_ID_RE = /mcp__([A-Za-z0-9-]+(?:_[A-Za-z0-9-]+)*)__([\w.*+?-]*)/g;

// Does `matcher` already match `toolId` the way Claude Code matches (whole-name regex)?
function matches(matcher, toolId) {
  try {
    return new RegExp(`^(?:${matcher})$`).test(toolId);
  } catch {
    return matcher.includes(toolId);
  }
}

/** Every old pd- tool id named in one matcher → [{ from, to }]; [] when none or all already covered. */
export function staleRenames(matcher) {
  const m = String(matcher ?? "");
  const out = [];
  for (const [from, server, rest] of m.replace(/\[_-\]|\[-_\]/g, "-").matchAll(TOOL_ID_RE)) {
    if (!unifiedPrefixOf(server)) continue;
    const tool = toUnified(server, rest || ".*");
    if (!tool) continue;
    const to = `mcp__playdreams__${tool}`;
    // A literal tool is probed as-is; a pattern by one concrete sample of its group.
    const probe = /^\w+$/.test(rest) ? to : `mcp__playdreams__${toUnified(server, "probe")}`;
    if (!matches(m, probe) && !out.some((r) => r.from === from)) out.push({ from, to });
  }
  return out;
}

/**
 * The user-owned hook groups in one parsed settings object whose matcher names an old pd- tool:
 * [{ event, matcher, hooks, renames }] (`hooks` = the user entries in that group). `isStock(entry)`
 * says an entry is harness-owned. Pure.
 */
export function staleHookMatchers(settings, { isStock = () => false } = {}) {
  const found = [];
  const hooks = settings?.hooks;
  if (!hooks || typeof hooks !== "object") return found;
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) continue;
    for (const g of groups) {
      if (typeof g?.matcher !== "string" || !Array.isArray(g.hooks)) continue;
      const own = g.hooks.filter((e) => e && typeof e === "object" && !isStock(e)).length;
      if (!own) continue;
      const renames = staleRenames(g.matcher);
      if (renames.length) found.push({ event, matcher: g.matcher, hooks: own, renames });
    }
  }
  return found;
}

/** The one banner line for `findings` ([{ file, event, renames, hooks }]), or null. Pure. */
export function warningLine(findings) {
  if (!findings?.length) return null;
  const n = findings.reduce((s, f) => s + f.hooks, 0);
  const pairs = findings.flatMap((f) =>
    f.renames.map((r) => `${f.event} ${r.from} -> ${r.to} (${f.file})`),
  );
  const shown = pairs.slice(0, 3).join("; ");
  const more = pairs.length > 3 ? `; +${pairs.length - 3} more` : "";
  const hooks = n === 1 ? "hook still matches" : "hooks still match";
  return `[mcp] ${n} of your ${hooks} old pd-* tools and no longer fire${n === 1 ? "s" : ""}: ${shown}${more}. Update the matcher (node .playdreams/scripts/mcp-env-doctor.mjs re-checks).`;
}

const readJson = (fsLike, p) => {
  try {
    return JSON.parse(fsLike.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
};
const stamp = (fsLike, p) => {
  try {
    const s = fsLike.statSync(p);
    return `${s.mtimeMs}:${s.size}`;
  } catch {
    return "-";
  }
};

/** Findings for `root` from disk, uncached: [] unless the project is on the unified server. */
export async function scanProject(root, { fsLike = nodeFs, isStock } = {}) {
  if (readJson(fsLike, join(root, CONFIG_REL))?.mcp?.unified !== true) return [];
  const { inHarnessRepo } = await import("../paths.mjs");
  if (inHarnessRepo(root)) return [];
  let stock = isStock;
  if (!stock) {
    const { hookFileOf } = await import("../settings-hooks-merge.mjs");
    stock = (e) => hookFileOf(e.command) !== null;
  }
  const out = [];
  for (const file of SETTINGS_FILES) {
    const s = readJson(fsLike, join(root, file));
    for (const f of staleHookMatchers(s, { isStock: stock })) out.push({ file, ...f });
  }
  return out;
}

/**
 * The checker: findings for `root`, served from CACHE_REL while config.json and both settings files
 * are unchanged (mtime + size). `cache: false` always rescans and writes nothing. Never throws.
 * → { findings, cached }
 */
export async function checkHookMatchers(root, { fsLike = nodeFs, cache = true, isStock } = {}) {
  try {
    const key = [CONFIG_REL, ...SETTINGS_FILES].map((r) => stamp(fsLike, join(root, r))).join("|");
    const cacheP = join(root, CACHE_REL);
    if (cache) {
      const c = readJson(fsLike, cacheP);
      if (c?.key === key && Array.isArray(c.findings))
        return { findings: c.findings, cached: true };
    }
    const findings = await scanProject(root, { fsLike, isStock });
    if (cache) {
      try {
        fsLike.mkdirSync(dirname(cacheP), { recursive: true });
        fsLike.writeFileSync(cacheP, `${JSON.stringify({ key, findings })}\n`);
      } catch {
        /* an unwritable cache only costs a rescan next session */
      }
    }
    return { findings, cached: false };
  } catch {
    return { findings: [], cached: false };
  }
}

/** The banner line for `root` (cached), or null. */
export async function hookMatcherLine(root, opts) {
  return warningLine((await checkHookMatchers(root, opts)).findings);
}

/** The doctor's on-demand lines (uncached): the warning plus one line per offending group. */
export async function hookMatcherLines(root, opts = {}) {
  const { findings } = await checkHookMatchers(root, { ...opts, cache: false });
  if (!findings.length) return ["[mcp] hook matchers: no project hook names an old pd-* tool."];
  return [
    warningLine(findings),
    ...findings.map((f) => `  ${f.file} ${f.event} matcher "${f.matcher}"`),
  ];
}
