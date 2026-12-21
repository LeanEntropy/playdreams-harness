// Is the Art Studio wake effectively registered in this project? pd_status.wake reports it: the
// studio-rewake waiter only waits when every registration of it (settings.json and
// settings.local.json together) carries asyncRewake (hooks/studio-rewake.mjs registeredAsync), so
// one synchronous local copy silently disables it. This names that and the other ways a project
// loses its wake: a missing event, a timeout below the 12 h ceiling, local duplicates, and the
// project-local tooling the harness replaced (tools/jen-track-session.mjs). Read-only, never throws.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SELF_RE = /(?:^|[\\/"'\s])studio-rewake\.mjs(?:["'\s]|$)/;
const SESSION_RE = /(?:^|[\\/"'\s])studio-session\.mjs(?:["'\s]|$)/;
const LEGACY_RE = /jen-track-session\.mjs|jen-session\.mjs|jen-watch/;
/** The seed timeout: the 12 h wake ceiling plus a minute. */
export const WAKE_TIMEOUT_S = 43260;

function groupsOf(root, name) {
  try {
    const hooks = JSON.parse(readFileSync(join(root, ".claude", name), "utf8"))?.hooks;
    return hooks && typeof hooks === "object" ? hooks : {};
  } catch {
    return null;
  }
}

function entries(hooks, event, re) {
  const out = [];
  for (const g of Array.isArray(hooks?.[event]) ? hooks[event] : [])
    for (const e of Array.isArray(g?.hooks) ? g.hooks : [])
      if (re.test(String(e?.command ?? ""))) out.push({ matcher: g.matcher ?? "", e });
  return out;
}

/** → { ok, events: {Stop, SessionStart}, sessionHook, problems: [string] } */
export function wakeReport(root) {
  const problems = [];
  const shared = groupsOf(root, "settings.json");
  const local = groupsOf(root, "settings.local.json");
  if (shared === null) problems.push(".claude/settings.json is missing or unreadable");
  const events = {};
  for (const event of ["Stop", "SessionStart"]) {
    const s = entries(shared, event, SELF_RE);
    const l = entries(local, event, SELF_RE);
    const all = [...s, ...l];
    const sync = all.filter((x) => x.e.asyncRewake !== true);
    events[event] = all.length > 0 && sync.length === 0;
    if (!all.length) problems.push(`studio-rewake is not registered on ${event}`);
    if (sync.length)
      problems.push(
        `studio-rewake on ${event} has ${sync.length} registration(s) without asyncRewake: the waiter never waits (remove it from ${l.some((x) => x.e.asyncRewake !== true) ? "settings.local.json" : "settings.json"})`,
      );
    const low = all.filter((x) => Number(x.e.timeout) < WAKE_TIMEOUT_S);
    if (low.length)
      problems.push(
        `studio-rewake on ${event} has a timeout below ${WAKE_TIMEOUT_S} s: Claude Code ends the wait early`,
      );
    if (l.length) problems.push(`settings.local.json repeats studio-rewake on ${event}: remove it`);
  }
  const sessionHook = entries(shared, "SessionStart", SESSION_RE).length > 0;
  if (!sessionHook) problems.push("studio-session is not registered on SessionStart");
  const legacy = [];
  for (const hooks of [shared, local])
    for (const [event, groups] of Object.entries(hooks ?? {}))
      for (const g of Array.isArray(groups) ? groups : [])
        for (const e of Array.isArray(g?.hooks) ? g.hooks : [])
          if (LEGACY_RE.test(String(e?.command ?? ""))) legacy.push(event);
  if (legacy.length)
    problems.push(
      `project-local Jen session tooling is still wired (${[...new Set(legacy)].join(", ")}): run node .playdreams/scripts/studio-jen.mjs migrate`,
    );
  return { ok: problems.length === 0, events, sessionHook, problems };
}
