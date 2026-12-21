// FIELD KNOWLEDGE RECORD CORE — the schema constants, the content fingerprint, and every record check
// that needs nothing but the record itself (fields, enums, claim shape, evidence, approval metadata,
// fingerprint). Zero-dep apart from node:crypto and the role registry (one memoized JSON read), because the dispatch hook runs it at SELECTION time
// (field-knowledge.mjs) on every persona dispatch: a hand-edited store row is dropped there, not
// trusted. field-knowledge-schema.mjs wraps it with the two authoring-time checks that cost imports
// (the taxonomy genre lookup and the project-leak scan), which `--check` runs over the whole store.
import { createHash } from "node:crypto";
import { provenanceErrors } from "./field-knowledge-provenance.mjs";
import { knowledgeRoles } from "./roles.mjs";

export const KNOWLEDGE_DIR = ".playdreams/knowledge";
// engineering is engine-scoped: its records require a concrete engine (never "any").
export const AGENTS = knowledgeRoles();
export const SCOPES = ["universal", "family", "genre"];
export const ENGINES = ["any", "godot", "unity", "web"];
// finding: a sourced claim from a research note (public sources, never a project outcome).
export const KINDS = ["rule", "method", "calibration", "pitfall", "benchmark", "finding"];
export const STATUSES = ["nominated", "approved", "retired"];
export const OUTCOMES = ["accepted", "shipped", "measured", "sourced"];
// project-log / project-doc: a project's own design/art/growth log entry or a staged doc section,
// cited by relative ref + content hash (lesson-evidence.mjs resolveKnowledgeEvidence).
export const EVIDENCE_TYPES = [
  "harness-commit",
  "harness-doc",
  "lesson",
  "measurement",
  "project-log",
  "project-doc",
  "source",
];
// OWNER RULE: no lesson enters the shared store without the owner's manual approval, so an approved
// (or retired) record names exactly this approver, plus approvedVia pointing at the owner's verdict
// line in a harness-dev .kbids review file, and rev/history (lib/field-knowledge-provenance.mjs).
export const APPROVER = "owner";
// Mirrors scope-state.mjs STAGES (a test pins the two equal); not imported, so the dispatch hook's
// import graph stays small.
export const STAGES = [
  "intake",
  "discovery",
  "visual-direction",
  "gdd",
  "engine-select",
  "tech-design",
  "implementation",
  "reconcile",
  "done",
];
const KEYS = [
  "id",
  "agent",
  "scope",
  "genre",
  "engine",
  "kind",
  "claim",
  "applyWhen",
  "evidence",
  "status",
  "approvedBy",
  "approvedVia",
  "rev",
  "history",
  "fingerprint",
  "supersedes",
  "fromFingerprints",
  "reviewBy",
];
export const ID_RE = /^fk-[a-z0-9]+(?:-[a-z0-9]+){1,12}$/;
const TAG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const HASH_RE = /^[0-9a-f]{7,64}$/;
const FP_RE = /^[0-9a-f]{16}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// Lineage (general plan Wave R1): the nomination fingerprints a record was built from or merged with.
export const LINEAGE_MAX = 20;
const ABSOLUTE_REF = /^(?:[A-Za-z]:|[\\/]|~)/;

const norm = (s) =>
  String(s ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** Content fingerprint: agent, scope, genre, engine, kind and the normalized claim. */
export function fingerprintOf(r) {
  const basis = [r.agent, r.scope, r.genre ?? "", r.engine, r.kind, norm(r.claim)].join("\n");
  return createHash("sha256").update(basis).digest("hex").slice(0, 16);
}

const oneOf = (errors, field, v, list) => {
  if (!list.includes(v))
    errors.push(`${field} must be one of ${list.join("|")} (got ${JSON.stringify(v)})`);
};

/**
 * Every self-contained record error. `genreErrors(id, scope)` checks a non-universal genre id (the
 * schema passes a taxonomy lookup; the selection path passes a cheap shape check). The fingerprint is
 * compared only when everything else passed. Pure; never throws.
 * @returns {string[]}
 */
export function recordErrors(r, { genreErrors = () => [] } = {}) {
  if (!r || typeof r !== "object" || Array.isArray(r)) return ["not an object"];
  const errors = [];
  for (const k of Object.keys(r)) if (!KEYS.includes(k)) errors.push(`unknown field "${k}"`);
  if (!ID_RE.test(String(r.id ?? ""))) errors.push(`id must match ${ID_RE}`);
  oneOf(errors, "agent", r.agent, AGENTS);
  oneOf(errors, "scope", r.scope, SCOPES);
  oneOf(errors, "engine", r.engine, ENGINES);
  oneOf(errors, "kind", r.kind, KINDS);
  oneOf(errors, "status", r.status, STATUSES);
  if (r.agent === "engineering" && r.engine === "any")
    errors.push('an engineering record needs a concrete engine (godot|unity|web), never "any"');
  if (r.scope === "universal") {
    if (r.genre != null) errors.push("a universal record carries no genre (null)");
  } else if (SCOPES.includes(r.scope)) errors.push(...genreErrors(String(r.genre ?? ""), r.scope));
  const claim = String(r.claim ?? "");
  if (typeof r.claim !== "string" || claim.trim().length < 40 || claim.length > 1200)
    errors.push("claim must be one paragraph of 40..1200 chars");
  if (/\n\s*\n/.test(claim)) errors.push("claim must be ONE paragraph");
  const aw = r.applyWhen;
  if (!aw || typeof aw !== "object" || Array.isArray(aw))
    errors.push("applyWhen must be an object");
  else {
    for (const k of Object.keys(aw))
      if (!["stages", "tags"].includes(k)) errors.push(`applyWhen: unknown field "${k}"`);
    if (!Array.isArray(aw.stages) || aw.stages.some((s) => !STAGES.includes(s)))
      errors.push(`applyWhen.stages must be an array of ${STAGES.join("|")} ([] = any stage)`);
    if (!Array.isArray(aw.tags) || aw.tags.some((t) => !TAG_RE.test(String(t))))
      errors.push("applyWhen.tags must be an array of kebab-case task tags");
  }
  if (!Array.isArray(r.evidence) || r.evidence.length === 0)
    errors.push("evidence must be a non-empty array");
  else
    r.evidence.forEach((e, i) => {
      const at = `evidence[${i}]`;
      oneOf(errors, `${at}.type`, e?.type, EVIDENCE_TYPES);
      oneOf(errors, `${at}.outcome`, e?.outcome, OUTCOMES);
      const ref = String(e?.ref ?? "");
      // a finding's source is a public URL (research-finding.mjs vets it before it travels)
      if (e?.type === "source") {
        if (!/^https?:\/\/\S+$/.test(ref)) errors.push(`${at}.ref must be an http(s) URL`);
      } else if (!ref || ABSOLUTE_REF.test(ref) || ref.split(/[\\/]/).includes(".."))
        errors.push(`${at}.ref must be a local relative reference (no absolute path, no "..")`);
      if (!HASH_RE.test(String(e?.hash ?? ""))) errors.push(`${at}.hash must be 7..64 hex chars`);
    });
  // Owner approval + the verdict line it came from (lib/field-knowledge-provenance.mjs).
  errors.push(...provenanceErrors(r, { approver: APPROVER }));
  if (r.supersedes != null && !ID_RE.test(String(r.supersedes)))
    errors.push("supersedes must be null or a record id");
  if ("fromFingerprints" in r) {
    const f = r.fromFingerprints;
    if (
      !Array.isArray(f) ||
      f.length < 1 ||
      f.length > LINEAGE_MAX ||
      f.some((x) => !FP_RE.test(String(x))) ||
      new Set(f).size !== f.length
    )
      errors.push(
        `fromFingerprints must hold 1..${LINEAGE_MAX} unique 16-char lower-hex fingerprints`,
      );
  }
  // A finding carries its review-by date (null = evergreen design); no other kind carries one.
  if (r.kind === "finding") {
    if (!("reviewBy" in r) || (r.reviewBy !== null && !DATE_RE.test(String(r.reviewBy))))
      errors.push("a finding needs reviewBy: a YYYY-MM-DD date, or null (evergreen)");
  } else if ("reviewBy" in r) errors.push("reviewBy is for a finding only");
  if (errors.length === 0 && r.fingerprint !== fingerprintOf(r))
    errors.push(`fingerprint mismatch (expected ${fingerprintOf(r)})`);
  return errors;
}
