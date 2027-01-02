// FIELD KNOWLEDGE NOMINATION — the envelope the harness owner's tools (harness-dev kb-*) write and
// read, and every structural refusal. A project uses its claim limits only. The envelope carries a record
// with `status: "nominated"` and no approval fields; the harness owner decides in the harness repo.
//
//   { kind: "field-knowledge-nomination",
//     record: <schema record, status "nominated", approvedBy/approvedVia null>,
//     meta:   { nominatedOn: "YYYY-MM-DD", harnessVersion, source: lesson|harvest|manual, projectToken } }
//
// projectToken = sha256("kb:" + the _lessons.md project identity), hex — a one-way token for an
// approximate support count; the raw name never leaves. Evidence is TYPED FACTS only —
// `{ type, outcome, ref (project-relative), hash }` — never an excerpt, an absolute path, or a
// transcript/terminal source. A claim that looks like a prompt, a command or code is REFUSED with
// the reason named, never scrubbed into shape. Pure: no fs, no spawn (the writer is
// harness-dev kb-outbox.mjs).
import { createHash } from "node:crypto";
import { shapeRefusals } from "./claim-shapes.mjs";
import { ENGINES, fingerprintOf, recordErrors } from "./field-knowledge-record.mjs";
import { FINDING_PROOF, findingErrors } from "./research-finding.mjs";

export const NOMINATION_KIND = "field-knowledge-nomination"; // == field-knowledge.mjs NOMINATION_KIND
export const NOMINATION_SOURCES = ["lesson", "harvest", "manual", "agent"];
// The one claim cap: the lesson-line parser, nomination validation, the client recheck, the
// owner's intake and the worker all read this number.
export const CLAIM_MAX = 300;
const ENVELOPE_KEYS = ["kind", "meta", "record"];
export const META_KEYS = ["harnessVersion", "nominatedOn", "projectToken", "source"];
// An agent-proposed lesson (source "agent") also carries its proof class, flags and where it was
// seen. Only these labels travel — never the `ev=` ref, which names project records.
export const AGENT_META_KEYS = [...META_KEYS, "flags", "observedIn", "proof"];
export const PROOF_CLASSES = [
  "unproven",
  "feature-done",
  "gate-approved",
  "verify-smoke",
  "verify-tests",
  "verify-capture",
];
// A finding (record.kind "finding", from a research note) also carries its class and cited sources;
// its proof is always FINDING_PROOF ("sourced"), never one of PROOF_CLASSES.
export const FINDING_META_KEYS = [...AGENT_META_KEYS, "class", "sources"];
export { FINDING_PROOF };
export const FLAGS = ["tuned-value", "decision-wording", "unlisted-source"];
const EVIDENCE_KEYS = ["hash", "outcome", "ref", "type"];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TOKEN_RE = /^[0-9a-f]{64}$/;
const VERSION_RE = /^(?:\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)?$/; // "" = unknowable, never guessed
const SEGMENT = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// A line shaped like a shell command: a prompt marker, or one of these words followed by a flag or
// a script file. Pinned (a test lists it): widening it is a reviewed decision.
// biome-ignore format: one pinned list
export const COMMAND_WORDS = [
  "node", "npm", "npx", "pnpm", "yarn", "git", "python", "python3", "pip", "bash", "sh", "zsh",
  "pwsh", "powershell", "cmd", "curl", "wget", "godot", "unity", "wrangler", "codex", "claude",
  "docker", "sudo", "rm", "mv", "cp", "chmod", "cd", "ls", "cat", "echo", "export", "kubectl",
  "helm",
];
const COMMAND_RE = new RegExp(
  `(?:^|[\\s(\`"'])(?:${COMMAND_WORDS.join("|")})(?:\\s+[a-z][\\w:-]*){0,3}\\s+(?:-{1,2}[A-Za-z]|\\S+\\.(?:mjs|cjs|js|ts|sh|ps1|py|bat|cmd)\\b)`,
  "i",
);
const PROMPT_RE = /^\s*(?:\$|>|PS>|PS [A-Z]:\\[^>]*>|#!)/;
const ABSOLUTE_RE =
  /(?:^|[\s"'(`=])(?:[A-Za-z]:[\\/]|\\\\[^\s\\]|\/(?:Users|home|root|var|etc|opt|tmp|mnt|private|Volumes)\/|~[\\/])/;

/** The one-way project token: sha256("kb:" + identity), hex. */
export const projectToken = (identity) =>
  createHash("sha256")
    .update(`kb:${String(identity ?? "")}`)
    .digest("hex");

/** A record id derived from the content fingerprint, so a re-nomination keeps its id. */
export const nominationId = (r) => `fk-${r.agent}-${r.kind}-${fingerprintOf(r).slice(0, 10)}`;

/** Why a claim cannot be nominated — [] when it can. Refused, never rewritten. */
export function claimRefusals(claim) {
  const s = String(claim ?? "");
  const out = [];
  if (/[\r\n]/.test(s))
    out.push("the claim spans more than one line (a prompt or transcript, not a claim)");
  if (/```|~~~/.test(s)) out.push("the claim holds a code fence");
  if (PROMPT_RE.test(s) || COMMAND_RE.test(s)) out.push("the claim holds a shell command");
  if (ABSOLUTE_RE.test(s)) out.push("the claim holds an absolute path");
  if (s.length > CLAIM_MAX) out.push(`the claim is longer than ${CLAIM_MAX} characters`);
  out.push(...shapeRefusals(s));
  return out;
}

/** The agent-only meta labels: proof class, flags, observedIn — enums only, never free text. */
function agentMetaErrors(m, finding = false) {
  const out = [];
  if (!finding && !PROOF_CLASSES.includes(m.proof))
    out.push(`meta.proof must be one of ${PROOF_CLASSES.join("|")}`);
  const allowed = finding ? FLAGS : FLAGS.filter((f) => f !== "unlisted-source"); // a finding-only flag
  if (!Array.isArray(m.flags) || m.flags.some((f) => !allowed.includes(f)))
    out.push(`meta.flags must be an array of ${FLAGS.join("|")}`);
  const o = m.observedIn;
  const oErr = exactKeys(o, ["engine", "genre"], "meta.observedIn");
  out.push(...oErr);
  if (!oErr.length) {
    if (!ENGINES.includes(o.engine))
      out.push(`meta.observedIn.engine must be one of ${ENGINES.join("|")}`);
    if (
      o.genre !== null &&
      !String(o.genre)
        .split("/")
        .every((p) => SEGMENT.test(p))
    )
      out.push("meta.observedIn.genre must be null or a genre path");
  }
  return out;
}

/** Why an evidence ref cannot travel — [] when it can. Transcripts and terminal logs never do. */
export function evidenceRefRefusals(ref) {
  const s = String(ref ?? "").replaceAll("\\", "/");
  const out = [];
  if (/\.jsonl(?:$|[:#])/i.test(s) || /(?:^|\/)(?:transcripts?|transcript-index)(?:\/|$)/i.test(s))
    out.push(`evidence "${s}" is a transcript or log stream — cite the entry it produced instead`);
  if (/(?:^|\/)\.claude\/projects(?:\/|$)/.test(s))
    out.push(`evidence "${s}" is a session transcript`);
  return out;
}

/** Build the nominated record from validated inputs. Throws on an unknown input field. */
export function buildRecord(input) {
  const allowed = [
    "agent",
    "scope",
    "genre",
    "engine",
    "kind",
    "claim",
    "stages",
    "tags",
    "evidence",
    "supersedes",
    "reviewBy",
  ];
  for (const k of Object.keys(input ?? {}))
    if (!allowed.includes(k))
      throw new Error(`nomination refused: unknown field "${k}" (typed fields only)`);
  const r = {
    id: "",
    agent: input.agent,
    scope: input.scope,
    genre: input.scope === "universal" ? null : (input.genre ?? null),
    engine: input.engine ?? "any",
    kind: input.kind,
    claim: String(input.claim ?? "").trim(),
    applyWhen: { stages: input.stages ?? [], tags: input.tags ?? [] },
    evidence: input.evidence ?? [],
    status: "nominated",
    approvedBy: null,
    approvedVia: null,
    fingerprint: "",
    supersedes: input.supersedes ?? null,
  };
  if (r.kind === "finding") r.reviewBy = input.reviewBy ?? null;
  r.fingerprint = fingerprintOf(r);
  r.id = nominationId(r);
  return r;
}

/** The envelope around a record. */
export const buildEnvelope = (record, meta) => ({ kind: NOMINATION_KIND, record, meta });

const exactKeys = (obj, keys, where) => {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return [`${where} must be an object`];
  const extra = Object.keys(obj).filter((k) => !keys.includes(k));
  const missing = keys.filter((k) => !(k in obj));
  return [
    ...extra.map((k) => `${where}: unknown field "${k}" (typed fields only, no free text)`),
    ...missing.map((k) => `${where}: missing "${k}"`),
  ];
};

/**
 * Every STRUCTURAL error of an envelope: exact keys at each level, a nominated record that passes the
 * record core (with a shape-only genre check — the taxonomy and leak scans are the writer's), the
 * fingerprint recomputed, the claim and evidence refusals. Pure; never throws. Shared by the writer
 * and the export (which re-validates every line before it leaves).
 * @returns {string[]}
 */
export function envelopeErrors(env) {
  const errors = exactKeys(env, ENVELOPE_KEYS, "envelope");
  if (errors.some((e) => e.endsWith("must be an object"))) return errors;
  if (env.kind !== NOMINATION_KIND) errors.push(`envelope.kind must be "${NOMINATION_KIND}"`);
  const m = env.meta;
  const agent = m?.source === "agent";
  const finding = env.record?.kind === "finding";
  const keys = finding ? FINDING_META_KEYS : agent ? AGENT_META_KEYS : META_KEYS;
  const metaErrors = exactKeys(m, keys, "meta");
  errors.push(...metaErrors);
  if (!metaErrors.some((e) => e.endsWith("must be an object"))) {
    if (!DATE_RE.test(String(m.nominatedOn ?? "")))
      errors.push("meta.nominatedOn must be YYYY-MM-DD");
    if (typeof m.harnessVersion !== "string" || !VERSION_RE.test(m.harnessVersion))
      errors.push('meta.harnessVersion must be a semver string (or "" when unknowable)');
    if (!NOMINATION_SOURCES.includes(m.source))
      errors.push(`meta.source must be one of ${NOMINATION_SOURCES.join("|")}`);
    if (!TOKEN_RE.test(String(m.projectToken ?? "")))
      errors.push("meta.projectToken must be a sha256 hex token");
    if (agent) errors.push(...agentMetaErrors(m, finding));
    if (finding && !agent)
      errors.push('a finding is sent only as an agent row (meta.source "agent")');
    if (finding) {
      errors.push(...findingErrors(env.record, m, { today: m.nominatedOn }));
      for (const [i, s] of (Array.isArray(m.sources) ? m.sources : []).entries())
        for (const why of claimRefusals(s?.title))
          if (!/URI|longer than/.test(why)) errors.push(`meta.sources[${i}].title: ${why}`);
    }
  }
  const r = env.record;
  if (!r || typeof r !== "object" || Array.isArray(r))
    return [...errors, "record must be an object"];
  if (r.status !== "nominated")
    errors.push('record.status must be "nominated" (a project never approves)');
  const shapeGenre = (id) =>
    id.split("/").every((p) => SEGMENT.test(p)) ? [] : [`genre "${id}" is not a genre path`];
  errors.push(...recordErrors(r, { genreErrors: shapeGenre }));
  if (Array.isArray(r.evidence))
    r.evidence.forEach((e, i) => {
      errors.push(...exactKeys(e, EVIDENCE_KEYS, `evidence[${i}]`));
      errors.push(...evidenceRefRefusals(e?.ref));
    });
  if (typeof r.claim === "string") errors.push(...claimRefusals(r.claim));
  if (r.id !== nominationId(r) && !errors.length)
    errors.push(`record.id must be ${nominationId(r)}`);
  return errors;
}
