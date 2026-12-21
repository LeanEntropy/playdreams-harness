// THE NOMINATION OUTBOX — read, write (nominate) and export the project's field-knowledge
// nominations. The CLI is knowledge-nominate.mjs; /learn's promote (lesson-promote.mjs) writes
// through `nominate` too. Never touches the store: the outbox and the export ledger live under the
// gitignored .playdreams/var/knowledge/, and the export file goes wherever the owner says (never into
// the shipped .playdreams/ tree).
import nodeFs from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import {
  exportedFingerprints,
  KNOWLEDGE_EXPORTED,
  KNOWLEDGE_OUTBOX,
  NOMINATION_KIND,
} from "../field-knowledge.mjs";
import { validateRecord } from "../field-knowledge-schema.mjs";
import { readHarnessVersion } from "../harness-insights.mjs";
import { resolveKnowledgeEvidence } from "../lesson-evidence.mjs";
import { findLeak, leakInventory } from "../lesson-leak.mjs";
import { resolveProjectIdentity } from "../project-identity.mjs";
import {
  buildEnvelope,
  buildRecord,
  claimRefusals,
  envelopeErrors,
  projectToken,
} from "./field-knowledge-nomination.mjs";
import { recordProvenance } from "./knowledge-provenance.mjs";
import { withLock } from "./memory-lock.mjs";
import { gitUserNames } from "./outbound-scrub.mjs";
import { sourceLeakRefusals } from "./research-finding.mjs";

const OUTCOMES = ["accepted", "shipped", "measured"];

/** Every envelope in the outbox (other lines skipped). Never throws. */
export function readOutbox(root = ".", fsLike = nodeFs) {
  let text = "";
  try {
    text = fsLike.readFileSync(join(root, KNOWLEDGE_OUTBOX), "utf8");
  } catch {
    return [];
  }
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      if (e?.kind === NOMINATION_KIND) out.push(e);
    } catch {
      /* a torn line is not an envelope */
    }
  }
  return out;
}

/** The leak/outbound scan deps for `root`; a truncated inventory is UNVERIFIABLE, never a pass. */
export function leakDeps(root) {
  const inv = leakInventory(root);
  if (inv.truncated) {
    const e = new Error(
      `nomination unverifiable: asset inventory truncated at ${inv.fileCount} files; raise the cap (MAX_FILES) or narrow config.gameDir`,
    );
    e.unverifiable = true;
    throw e;
  }
  return { leakTokens: inv.tokens, userNames: gitUserNames(root) };
}

/** All errors for one envelope: structure + taxonomy genre + leak/outbound scan. */
export function nominationErrors(env, deps) {
  const errors = envelopeErrors(env);
  if (env?.record && typeof env.record === "object")
    for (const e of validateRecord(env.record, deps).errors)
      if (!errors.includes(e)) errors.push(e);
  // A finding's sources travel only in meta: each URL and title is checked against the project.
  if (env?.record?.kind === "finding" && Array.isArray(env.meta?.sources)) {
    const leak = (t) => findLeak(t, deps?.leakTokens ?? []);
    env.meta.sources.forEach((s, i) => {
      for (const why of sourceLeakRefusals(s?.url, leak)) errors.push(`meta.sources[${i}]: ${why}`);
      const hit = leak(String(s?.title ?? ""));
      if (hit)
        errors.push(`meta.sources[${i}].title names project content: "${hit.token}" (${hit.kind})`);
    });
  }
  return errors;
}

/**
 * Build, validate and append one nomination. `input` = the typed record fields (buildRecord) with
 * `evidence` already typed facts. Returns `{ envelope, appended }` (`appended: false` when the same
 * fingerprint is already in the outbox — nothing written), or `{ envelope, dryRun: true }`. Throws
 * on any refusal, naming it. `agentMeta` ({ proof, flags, observedIn }) rides only on a
 * `source: "agent"` envelope. The read-check-append runs under the outbox lock, so two writers
 * racing on one fingerprint append it once.
 */
export function nominate(
  root,
  input,
  {
    source = "manual",
    dryRun = false,
    agentMeta = null,
    now = () => new Date().toISOString(),
    fsLike = nodeFs,
  } = {},
) {
  const early = claimRefusals(input?.claim);
  if (early.length) throw new Error(`nomination refused: ${early.join("; ")}`);
  const record = buildRecord(input);
  const meta = {
    nominatedOn: now().slice(0, 10),
    harnessVersion: readHarnessVersion(root, fsLike),
    source,
    projectToken: projectToken(resolveProjectIdentity(root, { fsLike }).identity),
    ...(source === "agent" ? agentMeta : {}),
  };
  const envelope = buildEnvelope(record, meta);
  const errors = nominationErrors(envelope, leakDeps(root));
  if (errors.length) throw new Error(`nomination refused: ${errors.join("; ")}`);
  if (dryRun) return { envelope, dryRun: true };
  const same = (e) => e?.kind === NOMINATION_KIND && e.record?.fingerprint === record.fingerprint;
  return { envelope, appended: appendOnce(root, same, envelope, fsLike) };
}

/** Under the outbox lock: append `row` unless a line already matches `same`, and record its hash in
 * the provenance ledger (the send path sends only recorded rows). True when appended. */
function appendOnce(root, same, row, fsLike) {
  const p = join(root, KNOWLEDGE_OUTBOX);
  fsLike.mkdirSync(dirname(p), { recursive: true });
  const write = () => {
    if (readOutboxRows(root, fsLike).some(same)) return false;
    fsLike.appendFileSync(p, `${JSON.stringify(row)}\n`);
    recordProvenance(root, row, { fsLike });
    return true;
  };
  return withLock(p, write, { fsLike }).value;
}

/** Every parsed outbox line, envelopes and upgrade rows alike. Never throws. */
export function readOutboxRows(root = ".", fsLike = nodeFs) {
  let text = "";
  try {
    text = fsLike.readFileSync(join(root, KNOWLEDGE_OUTBOX), "utf8");
  } catch {
    return [];
  }
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      /* a torn line is not a row */
    }
  }
  return out;
}

// The exact keys of an upgrade row: no text, only the fingerprint and the stronger proof class.
export const UPGRADE_KEYS = [
  "fingerprint",
  "harnessVersion",
  "kind",
  "nominatedOn",
  "projectToken",
  "proof",
];

/**
 * A later proof for a lesson whose envelope is already in the outbox: one TEXT-FREE upgrade row.
 * Appended once per (fingerprint, proof). Returns `{ row, appended }`.
 */
export function appendUpgrade(
  root,
  { fingerprint, proof },
  { now = () => new Date().toISOString(), fsLike = nodeFs } = {},
) {
  const row = {
    kind: "upgrade",
    fingerprint,
    proof,
    nominatedOn: now().slice(0, 10),
    harnessVersion: readHarnessVersion(root, fsLike),
    projectToken: projectToken(resolveProjectIdentity(root, { fsLike }).identity),
  };
  const same = (r) => r?.kind === "upgrade" && r.fingerprint === fingerprint && r.proof === proof;
  return { row, appended: appendOnce(root, same, row, fsLike) };
}

/** `--out` must not land in the shipped tree (.playdreams/ outside var/) or clobber a file. */
function checkOut(root, out, fsLike) {
  if (!out || out === "true") throw new Error("export needs --out <file>");
  const abs = resolve(root, String(out));
  const rel = relative(resolve(root), abs).replace(/\\/g, "/");
  if (rel.startsWith(".playdreams/") && !rel.startsWith(".playdreams/var/"))
    throw new Error(`--out ${rel} is inside the shipped .playdreams/ tree — write it elsewhere`);
  if (fsLike.existsSync(abs))
    throw new Error(`--out ${abs} already exists — hand that export over, or pick a new name`);
  return abs;
}

/**
 * Write every UNEXPORTED nomination to `out` (JSONL, one envelope per line, no header; empty when
 * there is nothing new), re-validating each first: a line that no longer passes is WITHHELD — not
 * written, not marked — and reported. Then marks the written ones exported.
 */
export function exportNominations(
  root,
  out,
  { now = () => new Date().toISOString(), fsLike = nodeFs } = {},
) {
  const abs = checkOut(root, out, fsLike);
  const done = exportedFingerprints(root, fsLike);
  const fresh = readOutbox(root, fsLike).filter((e) => !done.has(e.record?.fingerprint));
  const deps = fresh.length ? leakDeps(root) : null;
  const ok = [];
  const withheld = [];
  for (const e of fresh) {
    const errors = nominationErrors(e, deps);
    if (errors.length) withheld.push({ id: String(e.record?.id ?? "?"), errors });
    else ok.push(e);
  }
  fsLike.mkdirSync(dirname(abs), { recursive: true });
  fsLike.writeFileSync(abs, ok.map((e) => `${JSON.stringify(e)}\n`).join(""));
  if (ok.length) {
    const ledger = join(root, KNOWLEDGE_EXPORTED);
    fsLike.mkdirSync(dirname(ledger), { recursive: true });
    const day = now().slice(0, 10);
    fsLike.appendFileSync(
      ledger,
      ok
        .map((e) => `${JSON.stringify({ fingerprint: e.record.fingerprint, exportedOn: day })}\n`)
        .join(""),
    );
  }
  return { file: abs, exported: ok.length, withheld };
}

const list = (v) =>
  []
    .concat(v ?? [])
    .flatMap((s) => String(s).split(","))
    .map((s) => s.trim())
    .filter((s) => s && s !== "true");

/** Throw when any of `names` was given more than once (the parser turned it into an array). */
export function refuseRepeatedFlags(flags, names = Object.keys(flags)) {
  for (const k of names)
    if (Array.isArray(flags[k])) throw new Error(`--${k} was given more than once`);
}

/** The typed record input from CLI flags (evidence resolved to facts). Shared with /learn promote. */
export function inputFromFlags(root, flags, { scopeFlag = "scope" } = {}) {
  const need = ["agent", "kind", scopeFlag, "claim"].filter(
    (k) => flags[k] === undefined || flags[k] === "true",
  );
  if (need.length) throw new Error(`nomination needs ${need.map((k) => `--${k}`).join(", ")}`);
  refuseRepeatedFlags(flags, [
    "agent",
    "kind",
    scopeFlag,
    "claim",
    "genre",
    "engine",
    "outcome",
    "supersedes",
  ]);
  const outcome = flags.outcome === undefined ? "accepted" : String(flags.outcome);
  if (!OUTCOMES.includes(outcome))
    throw new Error(`--outcome must be one of ${OUTCOMES.join("|")}`);
  const evidence = [].concat(flags.evidence ?? []).map((item) => {
    const m = /^(accepted|shipped|measured):(.+)$/.exec(String(item).trim());
    return resolveKnowledgeEvidence(root, m ? m[2] : item, { outcome: m ? m[1] : outcome });
  });
  return {
    agent: String(flags.agent),
    kind: String(flags.kind),
    scope: String(flags[scopeFlag]),
    ...(flags.genre === undefined ? {} : { genre: String(flags.genre) }),
    engine: flags.engine === undefined ? "any" : String(flags.engine),
    claim: String(flags.claim),
    stages: list(flags.stages),
    tags: list(flags.tags),
    evidence,
    ...(flags.supersedes === undefined ? {} : { supersedes: String(flags.supersedes) }),
  };
}
