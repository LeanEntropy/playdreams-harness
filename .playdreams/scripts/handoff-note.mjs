// THE "WHERE YOU LEFT OFF" NOTE — a short, TYPED handoff with fixed fields, written to
// `.playdreams/var/memory/handoff.md` and printed FIRST by SessionStart.
//
// Derived in CODE, not by a model: the PreCompact hook (and the save-context skill) rebuilds it from
// `.git/HEAD` and the scope ledger: file reads only, no process spawn, so the hot hooks pay nothing for
// it. The conversation is not read. The session writes the other fields in its own words through `set`
// (what the save-context-with-prompt skill runs); they stand for FRESH_MS.
//
// Storage goes through boundedWrite like every memory file (`_memory-budget.md`); the format caps
// each field, so the note never reaches its budget in practice.
import "./lib/script-run.mjs";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import { clean, deriveHandoff } from "./lib/handoff-derive.mjs";
import { boundedWrite, overflowPathFor } from "./memory-write.mjs";
import { HANDOFF_NOTE, HARNESS_ROOT } from "./paths.mjs";

export { deriveHandoff, gitBranchAt } from "./lib/handoff-derive.mjs";

// The game fields (launch, lastVerified, spend, knownIssue) come from records:
// lib/handoff-game.mjs derives them and the caller passes them in as `game` (lazy, off SessionStart).
export const HANDOFF_FIELDS = [
  "goal",
  "state",
  "next",
  "waiting",
  "blockers",
  "where",
  "launch",
  "lastVerified",
  "spend",
  "knownIssue",
];
// Per-field caps (chars): the injected body stays under ~1,150 in the worst case, ~400 typically.
const FIELD_CAP = {
  goal: 100,
  state: 110,
  next: 100,
  waiting: 100,
  blockers: 80,
  where: 110,
  launch: 100,
  lastVerified: 120,
  spend: 90,
  knownIssue: 100,
};
export const HANDOFF_MAX_CHARS = 1400; // the whole file, meta comment included
export const HANDOFF_HEADER = "=== WHERE YOU LEFT OFF";
const META_RE = /^<!-- handoff (.*?) -->$/;
const LINE_RE = new RegExp(`^- (${HANDOFF_FIELDS.join("|")}): (.+)$`);

const cap = (s, n) => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`);
const metaValue = (s) => String(s ?? "").replace(/[\s=]+/g, "_");

/** The note as written to disk: one meta comment, then `- field: value` lines in fixed order. */
export function formatHandoff(fields = {}, meta = {}) {
  const m = Object.entries(meta)
    .filter(([, v]) => v != null && v !== "" && !(Array.isArray(v) && !v.length))
    .map(([k, v]) => `${k}=${metaValue(Array.isArray(v) ? v.join(",") : v)}`);
  const lines = HANDOFF_FIELDS.filter((k) => clean(fields[k])).map(
    (k) => `- ${k}: ${cap(clean(fields[k]), FIELD_CAP[k])}`,
  );
  return `${[`<!-- handoff ${m.join(" ")} -->`, ...lines].join("\n")}\n`;
}

export function parseHandoff(text = "") {
  const fields = {};
  const meta = {};
  for (const line of String(text).split(/\r?\n/)) {
    const mm = META_RE.exec(line.trim());
    if (mm) {
      for (const kv of mm[1].split(" ")) {
        const i = kv.indexOf("=");
        if (i > 0) meta[kv.slice(0, i)] = kv.slice(i + 1);
      }
      continue;
    }
    const l = LINE_RE.exec(line);
    if (l) fields[l[1]] = l[2];
  }
  meta.typed = meta.typed ? meta.typed.split(",").filter((k) => HANDOFF_FIELDS.includes(k)) : [];
  return { fields, meta };
}

const FRESH_MS = 12 * 60 * 60 * 1000;
/** The derived fields, with the session's own words over them while they are fresh. */
function keepTyped(root, derived, now) {
  const prev = readNote(root);
  const fresh = now - Date.parse(prev?.meta.saved ?? "") < FRESH_MS;
  const typed = fresh ? prev.meta.typed.filter((k) => prev.fields[k]) : [];
  const own = Object.fromEntries(typed.map((k) => [k, prev.fields[k]]));
  return { fields: { ...derived, ...own }, typed };
}

function readNote(root) {
  try {
    return parseHandoff(readFileSync(join(root, HANDOFF_NOTE), "utf8"));
  } catch {
    return null;
  }
}

function save(root, fields, meta) {
  const r = boundedWrite({
    path: join(root, HANDOFF_NOTE),
    content: formatHandoff(fields, meta),
    budgetChars: HANDOFF_MAX_CHARS,
    label: HANDOFF_NOTE,
    overflowPath: join(root, overflowPathFor(HANDOFF_NOTE)),
  });
  if (r.warning) console.log(r.warning);
  return r;
}

/** Re-derive and write the note (PreCompact / manual save). Never throws on a missing input. */
export function writeHandoff(
  root,
  { trigger = "compaction", now = new Date(), scope, game = {} } = {},
) {
  const { fields, typed } = keepTyped(root, { ...deriveHandoff({ root, scope }), ...game }, now);
  save(root, fields, { saved: now.toISOString(), via: trigger, typed });
  return fields;
}

/** The session's own words for some fields (what /save-context-with-prompt writes). */
export function setTyped(root, typed = {}, { now = new Date(), game = {} } = {}) {
  const bad = Object.keys(typed).filter((k) => !HANDOFF_FIELDS.includes(k));
  if (bad.length)
    throw new Error(`unknown field(s): ${bad.join(", ")} — use ${HANDOFF_FIELDS.join(", ")}`);
  const given = Object.keys(typed).filter((k) => clean(typed[k]));
  if (!given.length)
    throw new Error(`no field given — pass at least one of --${HANDOFF_FIELDS.join(" --")}`);
  const base = keepTyped(root, { ...deriveHandoff({ root }), ...game }, now);
  const fields = { ...base.fields };
  for (const k of given) fields[k] = typed[k];
  const all = HANDOFF_FIELDS.filter((k) => given.includes(k) || base.typed.includes(k));
  save(root, fields, { saved: now.toISOString(), via: "session", typed: all });
  return fields;
}

/** The SessionStart section: `{ header, content }`, or null when the note says nothing. */
export function injectHandoff(text) {
  const { fields, meta } = parseHandoff(text);
  const lines = HANDOFF_FIELDS.filter((k) => fields[k]).map((k) => `- ${k}: ${fields[k]}`);
  if (!lines.length) return null;
  const when = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(meta.saved ?? "")
    ? `saved ${meta.saved.slice(0, 10)} ${meta.saved.slice(11, 16)} UTC`
    : "";
  const label = [when, meta.via].filter(Boolean).join(", ");
  return {
    header: `${HANDOFF_HEADER}${label ? ` (${label})` : ""} ===`,
    content: lines.join("\n"),
  };
}

/** The SessionStart section read straight from `root`'s note (null when absent or empty). */
export function readHandoffSection(root) {
  try {
    const path = join(root, HANDOFF_NOTE);
    return existsSync(path) ? injectHandoff(readFileSync(path, "utf8")) : null;
  } catch {
    return null; // SessionStart must never block on the note
  }
}

// CLI: `set --goal "…" --next "…" [--root <dir>]` · `show`.
if (isEntrypoint(import.meta.url)) {
  const argv = process.argv.slice(2);
  const flag = (n) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : undefined);
  const root = flag("root") || process.env.HARNESS_PROJECT_DIR || HARNESS_ROOT;
  try {
    if (argv[0] === "set") {
      const typed = Object.fromEntries(
        HANDOFF_FIELDS.filter((k) => flag(k) !== undefined).map((k) => [k, flag(k)]),
      );
      for (const a of argv.filter((a) => a.startsWith("--")))
        if (![...HANDOFF_FIELDS, "root"].includes(a.slice(2))) throw new Error(`unknown flag ${a}`);
      const { deriveGameFields } = await import("./lib/handoff-game.mjs");
      setTyped(root, typed, { game: deriveGameFields(root) });
    } else if (argv[0] !== "show") {
      throw new Error('usage: handoff-note.mjs set --<field> "…" | show');
    }
    const s = readHandoffSection(root);
    console.log(s ? `${s.header}\n${s.content}` : "[handoff] no note yet");
  } catch (err) {
    console.error(`[handoff] ${err.message}`);
    process.exitCode = 1;
  }
}
