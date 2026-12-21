#!/usr/bin/env node
// SKILL-GAP DETECTION — "the agent had no recipe for this", as a staged PROPOSAL and nothing more.
//
//   node .playdreams/scripts/skill-gap-detect.mjs --report    # what would be proposed, and what was suppressed
//   node .playdreams/scripts/skill-gap-detect.mjs --propose   # emit the candidates
//
// THE SIGNAL ALREADY EXISTED and was only ever narrated. `log-mcp.mjs` records every MCP call with
// the query and whether it hit; `telemetry.mjs verdict` records the agent's own direct/partial/none;
// `log-knowledge.mjs` marks a game-code file authored by hand. This turns those rows into a
// candidate a human decides on. It proposes; it never writes a skill, and there is deliberately no
// cadence trigger — N tool iterations is a complexity proxy, a `none` verdict NAMES the missing thing.
//
// THE THRESHOLD IS THE WHOLE DESIGN, and it is ROLE-CONDITIONAL (see the constants). It also FAILS
// CLOSED: while a catalogue index cannot be read, nothing is proposed and the verdict is unverifiable.
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { KNOWLEDGE_TOOLS } from "../hooks/log-mcp.mjs";
import { gapRoleFor } from "./lesson-routes.mjs";
import { inHarnessDevRepo } from "./lib/dev-repo.mjs";
import { HARNESS_ROOT, TELEMETRY_LOG } from "./paths.mjs";
import { addGapCandidate, gapCandidates, shouldPropose } from "./skill-gap.mjs";
import { coveredBy, loadCatalogue } from "./skill-gap-catalogue.mjs";
import { queryKey, slugFor } from "./skill-gap-keys.mjs";
import { readEvents } from "./telemetry.mjs";
import { report, unverifiable, verdict } from "./verdict.mjs";

// ── the thresholds, each with the one reason it is what it is ────────────────────────────────
// Two sessions: within ONE session a miss is indistinguishable from a badly-phrased question the
// agent then rephrased; a second session asking the same thing is the harness lacking it.
export const MIN_SESSIONS = 2;
// CODE gaps (routed to the architect: recipes, blueprints, templates) have a decidable corroborator
// — a game-code file was AUTHORED BY HAND in one of those sessions. So for that role the miss alone
// never proposes: misses AND authored-from-scratch, both required.
export const CODE_ROLES = new Set(["architect"]);
// KNOWLEDGE gaps (civi/jen/dani/harness: design, art, growth, doctrine) have no "authored from
// scratch" event — nothing is written to game code when the design KB misses — so the corroborator
// is more repetition: a third distinct session asking the same thing.
export const MIN_SESSIONS_KNOWLEDGE = 3;
// At least one outright miss: a key that always half-matched is a ranking problem, not an absence.
export const MIN_MISSES = 1;
// ...unless it half-matched three separate times, which is an absence in slow motion.
export const PARTIALS_AS_MISS = 3;
// Evidence is quoted verbatim into the candidate; past a handful more rows say nothing new.
export const MAX_EVIDENCE = 8;

const isMcp = (e) => e?.kind === "mcp" && KNOWLEDGE_TOOLS.has(e.tool);
const ts = (e) => String(e?.ts ?? "");

/** The outcome of one row: a miss, a partial, or a hit — or null when the row says nothing. */
export function outcomeOf(e) {
  if (typeof e.match === "string") return e.match === "direct" ? "hit" : e.match; // partial | none
  if (e.hit === false) return "none";
  if (e.hit === true) return "hit";
  return null;
}

function blank(key) {
  return {
    key,
    queries: [],
    sessions: new Set(),
    misses: 0,
    partials: 0,
    hits: 0,
    asks: 0,
    servers: new Map(),
    tools: new Set(),
    firstAt: "",
    lastAt: "",
    evidence: [],
  };
}

/**
 * Group every knowledge-tool row by query key.
 *
 * A verdict row carries no query of its own unless the agent passed one — it is the judgment on
 * the call that just ran. So a keyless row inherits the key of the last keyed call for the same
 * session+server+tool: the same call, not a guess. A row with neither a query nor a predecessor
 * is dropped rather than keyed on nothing.
 */
export function collectGroups(events) {
  const groups = new Map();
  const lastKey = new Map();
  for (const e of events) {
    if (!isMcp(e)) continue;
    const outcome = outcomeOf(e);
    if (!outcome) continue;
    const session = String(e.session ?? "");
    const slot = `${session}|${e.server}|${e.tool}`;
    const key = e.query ? queryKey(e.query) : (lastKey.get(slot) ?? "");
    if (!key) continue;
    if (e.query) lastKey.set(slot, key);
    if (!groups.has(key)) groups.set(key, blank(key));
    const g = groups.get(key);
    if (e.query && !g.queries.includes(e.query)) g.queries.push(e.query);
    if (session) g.sessions.add(session);
    g.asks++;
    if (outcome === "none") g.misses++;
    else if (outcome === "partial") g.partials++;
    else g.hits++;
    g.servers.set(e.server, (g.servers.get(e.server) ?? 0) + 1);
    g.tools.add(e.tool);
    if (!g.firstAt || ts(e) < g.firstAt) g.firstAt = ts(e);
    if (ts(e) > g.lastAt) g.lastAt = ts(e);
    if (outcome !== "hit" && g.evidence.length < MAX_EVIDENCE)
      g.evidence.push(
        `mcp ${e.server}/${e.tool} ${outcome}${e.query ? ` query="${e.query}"` : ""} session=${session || "?"} ${ts(e)}`,
      );
  }
  return groups;
}

/** Sessions in which a game-code file was authored by hand — the corroborating half of the signal. */
export function authoredSessions(events) {
  const by = new Map();
  for (const e of events)
    if (e?.kind === "knowledge" && e.event === "authored" && e.session)
      if (!by.has(e.session)) by.set(e.session, `authored ${e.path} session=${e.session} ${ts(e)}`);
  return by;
}

const dominant = (m) =>
  [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? "";

/** Whose knowledge a group's misses point at — the same mapping the candidate carries. */
export const roleOf = (g) => gapRoleFor(dominant(g.servers), [...g.tools].sort()[0] ?? "");

/** The sessions of this group in which game code was hand-authored (the architect's corroborator). */
export const authoredIn = (g, authored = new Map()) =>
  [...g.sessions].filter((s) => authored.has(s));

/**
 * Does a group meet the threshold? Misses (or enough partials) in ≥MIN_SESSIONS sessions, PLUS the
 * role's corroborator: an authored-from-scratch session for a code role, a third session otherwise.
 */
export function qualifies(g, authored = new Map()) {
  const missed = g.misses >= MIN_MISSES || g.partials >= PARTIALS_AS_MISS;
  if (!missed || g.sessions.size < MIN_SESSIONS) return false;
  if (CODE_ROLES.has(roleOf(g))) return authoredIn(g, authored).length > 0;
  return g.sessions.size >= MIN_SESSIONS_KNOWLEDGE;
}

/** The candidate fields for one qualifying group. Evidence only — no judgment about the gap. */
export function fieldsFor(g, authored) {
  const hit = authoredIn(g, authored)
    .map((s) => authored.get(s))
    .find(Boolean);
  return {
    role: roleOf(g),
    proposedName: slugFor(g.queries[0] ?? g.key) || g.key.replaceAll(" ", "-"),
    covers: g.queries.join("; ") || g.key,
    queryKey: g.key,
    evidence: [...g.evidence, ...(hit ? [hit] : [])],
    sessions: [...g.sessions].sort(),
    misses: g.misses,
    partials: g.partials,
    asks: g.asks,
    authoredFromScratch: !!hit,
    firstEvidenceAt: g.firstAt,
    lastEvidenceAt: g.lastAt,
  };
}

/**
 * What would be proposed, and what would not. Pure over the events + the live catalogue + the
 * candidates already on disk; `--propose` does nothing this did not already decide. While any
 * catalogue source is unavailable every qualified group is suppressed and `unavailable` says why.
 */
export function detect(root = ".", { events, fsLike = nodeFs, catalogue } = {}) {
  const rows = events ?? readEvents(join(root, TELEMETRY_LOG));
  const groups = [...collectGroups(rows).values()].sort(
    (a, b) => b.misses + b.partials - (a.misses + a.partials) || a.key.localeCompare(b.key),
  );
  const authored = authoredSessions(rows);
  const loaded = catalogue
    ? { entries: catalogue, unavailable: [] }
    : loadCatalogue(root, { fsLike });
  const existing = gapCandidates(root, { fsLike });
  const proposals = [];
  const suppressed = [];
  const qualified = groups.filter((g) => qualifies(g, authored));
  for (const g of qualified) {
    if (loaded.unavailable.length) {
      suppressed.push({
        key: g.key,
        reason: `catalogue unavailable: ${loaded.unavailable.map((u) => `${u.source} (${u.reason})`).join("; ")}`,
      });
      continue;
    }
    const cov = coveredBy(g.key, loaded.entries);
    if (cov) {
      suppressed.push({ key: g.key, reason: `covered-by ${cov.id}` });
      continue;
    }
    const s = shouldPropose(
      existing.filter((c) => c.queryKey === g.key),
      g.lastAt,
    );
    if (!s.propose) {
      suppressed.push({ key: g.key, reason: s.reason });
      continue;
    }
    proposals.push({ group: g, fields: fieldsFor(g, authored) });
  }
  return { groups, qualified, proposals, suppressed, unavailable: loaded.unavailable };
}

export function renderReport(r) {
  const out = [
    "SKILL-GAP DETECTION — proposals only. Approval writes no skill; it prints the authoring dispatch.",
    "",
    `${r.groups.length} query group(s); ${r.qualified.length} met the threshold (>=${MIN_MISSES} miss or >=${PARTIALS_AS_MISS} partials in >=${MIN_SESSIONS} sessions, plus: a hand-authored game-code session for a code gap, >=${MIN_SESSIONS_KNOWLEDGE} sessions for a knowledge gap)`,
  ];
  for (const u of r.unavailable ?? [])
    out.push(
      `CATALOGUE UNAVAILABLE: ${u.source} — ${u.reason}; nothing is proposed until it reads`,
    );
  out.push("", `would propose (${r.proposals.length})`);
  for (const p of r.proposals)
    out.push(
      `  ${p.fields.proposedName}  [${p.fields.role}]  key="${p.fields.queryKey}"  ${p.fields.misses} miss / ${p.fields.partials} partial over ${p.fields.asks} ask(s), ${p.fields.sessions.length} session(s)${p.fields.authoredFromScratch ? ", authored by hand" : ""}`,
    );
  if (!r.proposals.length) out.push("  (none)");
  out.push("", `suppressed (${r.suppressed.length})`);
  for (const s of r.suppressed) out.push(`  key="${s.key}"  suppressed: ${s.reason}`);
  if (!r.suppressed.length) out.push("  (none)");
  return out.join("\n");
}

/** Emit the candidates `detect` decided on. Idempotent by construction — it re-runs `detect`. */
export function propose(root = ".", r, opts = {}) {
  return r.proposals.map((p) => addGapCandidate(root, p.fields, opts).candidate);
}

const UNIT = "query group(s)";

export function runCli(argv, root = HARNESS_ROOT) {
  const r = detect(root);
  const lines = [renderReport(r)];
  let emitted = [];
  if (argv.includes("--propose")) {
    emitted = propose(root, r);
    // A gap stays where it was found: a project offers it to its user, the dev repo to its owner.
    const by = (c) => (inHarnessDevRepo(root) ? c.owner : "user");
    lines.push(
      "",
      ...emitted.map(
        (c) =>
          `[skill-gap] proposed ${c.id} (${c.proposedName}) — offered: node .playdreams/scripts/skill-author.mjs approve ${c.id} --by ${by(c)}`,
      ),
    );
    if (!emitted.length) lines.push("[skill-gap] nothing proposed");
  }
  let v;
  if (!r.groups.length)
    v = unverifiable(
      "no knowledge-tool rows in the telemetry log — nothing has asked an MCP knowledge tool yet, so no gap is decidable",
      { unit: UNIT },
    );
  else if (r.unavailable.length)
    v = unverifiable(
      `catalogue unavailable — ${r.unavailable.map((u) => `${u.source} (${u.reason})`).join("; ")}; coverage cannot be checked, so nothing is proposed`,
      { unit: UNIT },
    );
  else
    v = verdict({
      status: "pass",
      checked: r.groups.length,
      of: r.groups.length,
      unit: UNIT,
      detail: `${r.qualified.length} over threshold, ${r.proposals.length} proposable, ${r.suppressed.length} suppressed`,
    });
  return { text: lines.join("\n"), verdict: v };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const i = argv.indexOf("--root");
  const root = i >= 0 && argv[i + 1] ? argv[i + 1] : HARNESS_ROOT;
  let out;
  try {
    await (await import("./gdk-cache.mjs")).ensureCatalogue({ root }); // the lazy refresh
    out = runCli(argv, root);
  } catch (e) {
    process.exit(report("skill-gap-detect", verdict({ status: "fail", reason: e.message })));
  }
  console.log(out.text);
  process.exit(report("skill-gap-detect", out.verdict));
}
