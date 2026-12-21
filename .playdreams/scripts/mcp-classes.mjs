// MCP noise classification (plan 1.5). Every `mcp` telemetry event is tagged `class: game|tooling`
// at write time (hooks/log-mcp.mjs) so reports can default to game work without dropping anything:
// browser automation, Claude Desktop connectors and the Figma plugin are the operator's tooling,
// not the game-building signal the harness is measured by. Rows written before the tag existed are
// classified at report time by the same rules — one table, one place.
//
// Verdict coverage: only the knowledge/asset servers owe a Direct/Partial/No-match verdict after a
// call (doctrine § MCP consultation), so coverage is counted over those servers alone.

import { RENAMED } from "./lib/mcp-renamed.mjs";

// [test, why] — first match wins; anything unmatched is `game`.
export const TOOLING_RULES = [
  [(s) => s === "claude-in-chrome", "browser automation (Claude in Chrome)"],
  [(s, t) => s === "Claude_Browser" || t.startsWith("Claude_Browser"), "built-in browser"],
  [(s) => s.startsWith("ccd_"), "Claude Desktop connector"],
  [(s) => s.startsWith("plugin_figma"), "Figma plugin"],
];

export const CLASSES = ["game", "tooling"];

/** `game` | `tooling` for one MCP server/tool pair. */
export function mcpClass(server, tool = "") {
  const s = String(server ?? "");
  const t = String(tool ?? "");
  return TOOLING_RULES.some(([test]) => test(s, t)) ? "tooling" : "game";
}

/** An event's class: its own tag, else the rules (legacy rows). */
export const classOfEvent = (e) =>
  CLASSES.includes(e?.class) ? e.class : mcpClass(e?.server, e?.tool);

// A renamed server keeps its history: the old name reads as the new one. Names are compared with
// `_` folded to `-` first (some runtimes rewrite one to the other), then mapped through the aliases.
export const SERVER_ALIASES = RENAMED;
export function canonicalServer(s) {
  const folded = String(s ?? "").replaceAll("_", "-");
  return SERVER_ALIASES[folded] ?? folded;
}

// The servers whose every consultation owes a verdict (design KB, engineering, asset bank,
// code templates), by canonical name.
export const VERDICT_SERVERS = [
  "pd-game-design-knowledge",
  "pd-godot-engineering",
  "pd-asset-bank",
  "pd-code-templates",
];
export const expectsVerdict = (server) => VERDICT_SERVERS.includes(canonicalServer(server));

/**
 * Per expected server: calls made, verdicts recorded, coverage share (null when no calls — absence
 * of calls is not 0% coverage). Input: local `mcp` events (calls carry `ok`, verdicts `match`).
 * Auto-emitted `none` verdicts (log-mcp, empty/errored results) count: they are verdicts.
 */
export function verdictCoverage(events = []) {
  const g = Object.fromEntries(VERDICT_SERVERS.map((s) => [s, { calls: 0, verdicts: 0 }]));
  for (const e of events) {
    if (e?.kind !== "mcp" || !expectsVerdict(e.server)) continue;
    const row = g[canonicalServer(e.server)];
    if (e.match !== undefined) row.verdicts++;
    else if (e.ok !== undefined) row.calls++;
  }
  return VERDICT_SERVERS.map((server) => ({
    server,
    ...g[server],
    coverage: g[server].calls ? Math.min(1, g[server].verdicts / g[server].calls) : null,
  }));
}

/**
 * Pre-aggregated rows (the collector's mcp/gaps rows) of one class, with each server read through
 * canonicalServer; rows that then share every `keys` field are merged, their `sums` fields added.
 */
export function foldServerRows(rows = [], cls = "game", keys = ["server"], sums = []) {
  const g = new Map();
  for (const x of rows ?? []) {
    if (cls !== "all" && classOfEvent(x) !== cls) continue;
    const y = { ...x, server: canonicalServer(x.server) };
    const k = JSON.stringify(keys.map((f) => y[f]));
    const prev = g.get(k);
    if (prev) for (const f of sums) prev[f] = Number(prev[f] ?? 0) + Number(y[f] ?? 0);
    else g.set(k, y);
  }
  return [...g.values()];
}

/** Keep the events of one class; `all` keeps everything. Non-mcp events pass through. */
export function filterClass(events = [], cls = "game") {
  if (cls === "all") return events;
  return events.filter((e) => e?.kind !== "mcp" || classOfEvent(e) === cls);
}
