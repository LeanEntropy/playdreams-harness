// DOMAIN-ROUTE — the shared record for a routing miss (agents KB §9). Three detection points
// (dispatch: domain-routing-advisory; write: domain-write-check; answer: domain-answer-check) each
// write one telemetry event of kind `domain-route` carrying ENUMS ONLY — `{ point, domain, owner,
// actor }`, never a prompt, a command, a path or any text. The write and answer points also bump a
// per-session counter that the Stop hook folds into at most one systemMessage line per session per
// domain. Advisory only: nothing here blocks, and every failure resolves to "nothing recorded".
import nodeFs from "node:fs";
import { dirname, join, resolve } from "node:path";
import { HARNESS_ROOT, STATE_DIR } from "../paths.mjs";
import { appendEvent } from "../telemetry.mjs";
import { trackPersonaIds } from "./roles.mjs";
import { displayNames, domainOwner } from "./roles-derive.mjs";
import { EVENT_ENUMS } from "./telemetry-enums.mjs";

const ENUMS = EVENT_ENUMS["domain-route"];
export const POINTS = ENUMS.point;
export const ROUTE_DOMAINS = ENUMS.domain;
export const OWNERS = ENUMS.owner;
export const ACTORS = ENUMS.actor;
export const DOMAIN_OWNER = domainOwner();
export const SESSION_STATE = `${STATE_DIR}/domain-route-session.json`;
const COUNTED = new Set(["write", "answer"]);
const FIELDS = ["point", "domain", "owner", "actor"];
const NAME = displayNames(trackPersonaIds());

/** The event data, or null when any field is off its enum or any other key is present. */
export function routeEvent(fields) {
  if (!fields || typeof fields !== "object") return null;
  const keys = Object.keys(fields);
  if (keys.length !== FIELDS.length || !FIELDS.every((k) => keys.includes(k))) return null;
  const { point, domain, owner, actor } = fields;
  if (!POINTS.includes(point) || !ROUTE_DOMAINS.includes(domain)) return null;
  if (!OWNERS.includes(owner) || !ACTORS.includes(actor)) return null;
  return { point, domain, owner, actor };
}

// A hook under `node --test` must not write state into the harness's own tree (telemetry.mjs's
// rule, applied to the session counter too).
const ownRepoUnderTest = (root) =>
  !!process.env.NODE_TEST_CONTEXT && resolve(root) === resolve(HARNESS_ROOT);

function readState(root, fsLike) {
  try {
    const j = JSON.parse(fsLike.readFileSync(join(root, SESSION_STATE), "utf8"));
    return j && typeof j === "object" ? j : null;
  } catch {
    return null;
  }
}

function writeState(root, state, fsLike) {
  const p = join(root, SESSION_STATE);
  fsLike.mkdirSync(dirname(p), { recursive: true });
  fsLike.writeFileSync(p, `${JSON.stringify(state)}\n`);
}

/**
 * Record one routing miss: one telemetry row, plus the session count for write/answer. Returns the
 * event data, or null when the fields are invalid. Never throws.
 */
export function recordRoute(
  fields,
  { root = process.cwd(), session = "", append = appendEvent, fsLike = nodeFs } = {},
) {
  const data = routeEvent(fields);
  if (!data) return null;
  try {
    append("domain-route", data, { root });
  } catch {
    /* telemetry never affects the tool call */
  }
  if (!COUNTED.has(data.point) || !session || ownRepoUnderTest(root)) return data;
  try {
    const prev = readState(root, fsLike);
    const state =
      prev?.session === session ? prev : { session, counts: {}, shown: [] /* per domain */ };
    state.counts[data.domain] = (state.counts[data.domain] ?? 0) + 1;
    writeState(root, state, fsLike);
  } catch {
    /* the line is a convenience; the telemetry row is the record */
  }
  return data;
}

function lineFor(domain, n) {
  if (domain === "engineering")
    return `[domain] engineering work was done in the main session ${n}× this session — an implementer owns it by default (/write-plan → /execute-plan, or dispatch one).`;
  const owner = DOMAIN_OWNER[domain];
  return `[domain] ${domain} work was done outside ${NAME[owner]} ${n}× this session — ${NAME[owner]} owns it by default (/${owner} or dispatch ${owner}).`;
}

/** The lines not yet shown this session (at most one per domain); `commit` marks them shown. */
export function sessionLines(root, session, { commit = false, fsLike = nodeFs } = {}) {
  if (!session) return [];
  const state = readState(root, fsLike);
  if (state?.session !== session || !state.counts) return [];
  const shown = Array.isArray(state.shown) ? state.shown : [];
  const due = ROUTE_DOMAINS.filter((d) => state.counts[d] > 0 && !shown.includes(d));
  if (commit && due.length && !ownRepoUnderTest(root)) {
    try {
      writeState(root, { ...state, shown: [...shown, ...due] }, fsLike);
    } catch {
      return []; // not marked -> not shown, so it is shown at a later Stop instead of twice
    }
  }
  return due.map((d) => lineFor(d, state.counts[d]));
}

/** telemetry-report --routing: domain-route events grouped by owner × actor × point. */
export function renderRoutes(events) {
  const counts = new Map();
  for (const e of events)
    if (e?.kind === "domain-route") {
      const k = `${e.owner}\t${e.actor}\t${e.point}`;
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
  if (!counts.size) return "routing misses: no domain-route events recorded.";
  const rows = [...counts]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([k, n]) => [...k.split("\t"), String(n)]);
  const head = ["owner", "actor", "point", "n"];
  const w = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const fmt = (cells) => cells.map((c, i) => c.padEnd(w[i])).join("  ");
  return ["routing misses (domain-route):", fmt(head), ...rows.map(fmt)].join("\n");
}
