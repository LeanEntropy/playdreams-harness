// The STRUCTURED half of an insight record: the four fields that make "is this worth
// keeping?" decidable — `scope`, `resolved`, `reproduced`, `fix`. Pure: no fs, no CLI.
// Split out of harness-insights.mjs (300-line cap) and re-exported from there.
//
// Why fields and not a text filter: the shapes worth rejecting (one-off setup noise, a
// transcript fact, a typo workaround) are NOT decidable from the wording — `installer` and
// `mcp-reliability` are first-class categories here, so a regex on "ENOENT"/"command not
// found" cannot tell transient noise from a durable installer defect. Structure the record
// instead; the observation's WORDING is never grounds for rejection.
import { createHash } from "node:crypto";
import { MAX_NAME_CHARS, NAME_RE } from "./lib/skill-check.mjs";

// Where an insight applies. The store is harness-scoped by definition (a harness insight is
// about the harness), so `any-project` is the default; `this-project` is accepted but never
// uploaded (lib/telemetry-streams.mjs): it stays in the local files as a promotion candidate —
// something a project proved that a human may still generalize.
export const SCOPES = ["this-project", "any-project"];
export const DEFAULT_SCOPE = "any-project";

// The categories whose observations ARE failures by construction: a broken assumption, a
// dropped/blocked MCP, a fired gotcha, an install/update defect, a runtime trap. For these,
// Hermes' qualification binds — a failure that RESOLVED in session is only worth keeping because
// of the step that fixed it, so `fix` is required exactly there. The other categories record a
// measurement, a fit, a doc gap or a nomination, not a failure, so they never require one.
// `runtime` is here on purpose: its only harness-side value IS the workaround, so a resolved
// runtime row without one records nothing the harness can carry. `discovery` (a better way, not a
// defect) stays out: there is nothing to fix, so it never needs a working step.
export const FAILURE_CATEGORIES = [
  "assumption",
  "mcp-reliability",
  "gotcha",
  "installer",
  "runtime",
];

// A `fix` shorter than this (normalized) cannot name a working step.
export const FIX_MIN_CHARS = 12;

// Values that look like a fix but carry no step, compared against the fix with filler words
// removed so "it was fixed" and "fixed" collapse to the same entry. Data, not a regex over
// free text: this is a whole-string match on a short list, never a substring hunt, so a real
// step that happens to contain one of these words is untouched.
const FIX_PLACEHOLDERS = [
  "n a",
  "na",
  "none",
  "see above",
  "as above",
  "fixed",
  "resolved",
  "done",
  "tbd",
  "todo",
  "unknown",
  "it works",
  "works now",
];
const FIX_FILLER = ["it", "the", "this", "that", "was", "is", "now", "already", "just"];

const norm = (s) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

const TRUE = ["true", "yes", "y", "1"];
const FALSE = ["false", "no", "n", "0"];

// Booleans arrive either from a library call (real boolean) or the CLI (a string).
export function parseBoolField(name, v) {
  if (typeof v === "boolean") return v;
  const s = String(v).trim().toLowerCase();
  if (TRUE.includes(s)) return true;
  if (FALSE.includes(s)) return false;
  throw new Error(`${name} must be yes|no (got "${v}")`);
}

// Validate + normalize the four fields. Returns ONLY the fields that should be written:
// `scope` always (defaulted), the rest omitted when absent — so an insight logged the old
// positional way keeps its old shape apart from `scope`. Throws one clean message.
export function validateInsightFields({
  category,
  observation,
  resolved,
  reproduced,
  fix,
  scope,
  promoted,
  attachment,
} = {}) {
  const out = { ...validatePromoted(promoted) };
  if (attachment !== undefined) out.attachment = validateAttachment(attachment);
  const sc = scope === undefined || scope === "" ? DEFAULT_SCOPE : String(scope);
  if (!SCOPES.includes(sc)) throw new Error(`scope must be one of: ${SCOPES.join(", ")}`);
  out.scope = sc;
  if (resolved !== undefined && resolved !== "")
    out.resolved = parseBoolField("resolved", resolved);
  if (reproduced !== undefined && reproduced !== "")
    out.reproduced = parseBoolField("reproduced", reproduced);

  const fixText = fix === undefined || fix === null ? "" : String(fix).trim();
  const required = FAILURE_CATEGORIES.includes(category) && out.resolved === true;
  if (!fixText) {
    if (required)
      throw new Error(
        `fix is required for a resolved ${category} insight (the working step IS the insight) — pass --fix "<step>"`,
      );
    return out;
  }
  const n = norm(fixText);
  const stripped = n
    .split(" ")
    .filter((w) => !FIX_FILLER.includes(w))
    .join(" ");
  if (FIX_PLACEHOLDERS.includes(stripped))
    throw new Error(`fix must name a working step, not a placeholder ("${fixText}")`);
  if (n.length < FIX_MIN_CHARS)
    throw new Error(`fix must name a working step (at least ${FIX_MIN_CHARS} characters)`);
  if (n === norm(observation))
    throw new Error("fix must name a working step, not repeat the observation");
  out.fix = fixText;
  return out;
}

// A skill nomination's full text (lib/skill-nominate.mjs), carried beside the insight. Every field
// is decidable, so every field is checked: the collector re-checks the same rules on ingest
// (telemetry-worker src/attachment.js), and insight-attachment.mjs again on read.
export const MAX_NOMINATION_BYTES = 16384;
export function validateAttachment(a) {
  const fail = (why) => {
    throw new Error(`attachment refused: ${why}`);
  };
  if (!a || typeof a !== "object" || Array.isArray(a)) fail("not an object");
  if (a.kind !== "skill-nomination") fail(`kind must be "skill-nomination"`);
  if (typeof a.name !== "string" || a.name.length > MAX_NAME_CHARS || !NAME_RE.test(a.name))
    fail("name is not a lower-case-hyphenated skill name");
  if (typeof a.body !== "string") fail("body must be a string");
  const bytes = Buffer.byteLength(a.body, "utf8");
  if (bytes > MAX_NOMINATION_BYTES) fail(`body is ${bytes} bytes, over ${MAX_NOMINATION_BYTES}`);
  if (a.bytes !== bytes) fail(`bytes (${a.bytes}) is not the body's UTF-8 length (${bytes})`);
  if (a.sha256 !== createHash("sha256").update(a.body, "utf8").digest("hex"))
    fail("sha256 does not match the body");
  return { kind: a.kind, name: a.name, sha256: a.sha256, bytes, body: a.body };
}

// PROVENANCE of a lesson an older harness promoted to an insight: which lesson, whose role, which project.
// Absent means "not promoted" — the ordinary case — so the field is validated only when present,
// and the three identifying parts are all required, because a provenance missing any of them
// cannot answer the one question it exists for: where did this come from, and can I go back?
export function validatePromoted(promoted) {
  if (promoted === undefined || promoted === null) return {};
  if (typeof promoted !== "object" || Array.isArray(promoted))
    throw new Error("promoted must be an object { lessonId, role, project }");
  const out = {};
  for (const k of ["lessonId", "role", "project"]) {
    const v = promoted[k];
    if (typeof v !== "string" || !v.trim()) throw new Error(`promoted.${k} is required`);
    out[k] = v;
  }
  // The source event never travels in clear (a feature edge carries the feature id): only its
  // kind and a sha1 of the edge id. A legacy string is kept as-is for rows written before that.
  const ev = promoted.event;
  if (ev && typeof ev === "object") {
    if (!["gate", "feature"].includes(ev.kind) || !/^[0-9a-f]{40}$/.test(String(ev.hash ?? "")))
      throw new Error("promoted.event must be { kind: gate|feature, hash: <sha1> }");
    out.event = { kind: ev.kind, hash: ev.hash };
  } else if (ev) out.event = String(ev);
  return { promoted: out };
}

/** Report decoration naming a promoted insight's origin, e.g. " [promoted from aurora/civi]". */
export function promotedTag(rec = {}) {
  const p = rec.promoted;
  return p?.project && p?.role ? ` [promoted from ${p.project}/${p.role}]` : "";
}

const FLAGS = ["--resolved", "--reproduced", "--fix", "--scope"];

// Split a CLI tail into positional args and the new field flags, so the documented positional
// form (`<category> "<obs>" ["<sug>"] [severity]`) keeps working unchanged.
export function parseInsightFlags(argv = []) {
  const positional = [];
  const fields = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!FLAGS.includes(a)) {
      if (String(a).startsWith("--")) throw new Error(`unknown flag ${a}`);
      positional.push(a);
      continue;
    }
    const v = argv[++i];
    if (v === undefined || FLAGS.includes(v)) throw new Error(`${a} requires a value`);
    fields[a.slice(2)] = v;
  }
  return { positional, fields };
}

// Compact report decoration, e.g. " [resolved, fix]". Empty when nothing to say.
export function fieldTags(rec = {}) {
  const tags = [];
  if (rec.resolved === true) tags.push("resolved");
  if (rec.resolved === false) tags.push("unresolved");
  if (rec.reproduced === true) tags.push("reproduced");
  if (rec.fix) tags.push("fix");
  return tags.length ? ` [${tags.join(", ")}]` : "";
}
