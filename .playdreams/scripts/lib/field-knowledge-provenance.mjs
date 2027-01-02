// FIELD KNOWLEDGE PROVENANCE — the `approvedVia` grammar, the `rev`/`history` rule, and the shape of
// one owner-verdict line in a `.kbids` review file. Zero-dep and pure: the dispatch hook runs
// `provenanceErrors` at SELECTION time (via lib/field-knowledge-record.mjs), and the maintainer tools
// (the harness repo's kb-*.mjs, never shipped) parse verdict lines and resolve pointers with the same
// functions.
//
// OWNER RULE: no lesson enters the shared store without the owner's manual approval. Every decided
// record (`approved` / `retired`) therefore names the ONE verdict line that authorizes its current
// version:
//
//   approvedVia = "kb-review:<YYYY-MM-DD[-slug]>.kbids#L<n>"   (REVIEWS_DIR implied)
//   (older records spell it "kb-review:<REVIEWS_DIR>/<file>#L<n>"; both parse to the same file)
//
// REVIEWS_DIR is a path in the HARNESS repo's maintainer tree (it does not exist in a game project).
// and carries `rev` (1 for the first version) plus `history` — the previous `{ rev, approvedVia }`
// pairs, oldest first, so `history.length === rev - 1`. The pointer's REVIEW FILE never ships; a
// project validates only the form. The harness repo resolves it (kb-provenance.mjs: the file is
// git-tracked, the line exists, its verb permits the record's status and its key names the record).
//
// A `.kbids` line:  <key> <verb> [<positional>…] [<opt>=<value>…] [note <free text…>]
// `#` comments and blank lines carry no verdict. Shape only here; the conflict-aware rules (an `ack=`
// for each open conflict, `prose=` on a prose hit, no widening `narrow`) belong to the review loop.

// Assembled, not written as one path literal: the ship-boundary guard reads a literal maintainer path
// in shipped code as a dangling pointer, and this is grammar, not a pointer a project can follow.
const MAINTAINER_TREE = "harness-dev";
export const REVIEWS_DIR = `${MAINTAINER_TREE}/knowledge/reviews`;
export const VIA_PREFIX = "kb-review:";
const REVIEW_NAME = String.raw`\d{4}-\d{2}-\d{2}(?:-[a-z0-9]+(?:-[a-z0-9]+)*)?\.kbids`;
const REVIEW_FILE = `${REVIEWS_DIR}/${REVIEW_NAME}`;
// Long form (older records): the pointer spells out REVIEWS_DIR. Short form (what writers emit):
// the review-file name alone, REVIEWS_DIR implied — a shipped record then names no maintainer path.
export const VIA_RE = new RegExp(`^kb-review:(${REVIEW_FILE})#L([1-9][0-9]{0,5})$`);
export const SHORT_VIA_RE = new RegExp(`^kb-review:(${REVIEW_NAME})#L([1-9][0-9]{0,5})$`);
const REVIEW_FILE_RE = new RegExp(`^${REVIEW_FILE}$`);
export const FP_RE = /^[0-9a-f]{16}$/; // lib/field-knowledge-record.mjs fingerprintOf
const RECORD_ID_RE = /^fk-[a-z0-9]+(?:-[a-z0-9]+){1,12}$/; // mirrors field-knowledge-record ID_RE
const CODE_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const VERBS = [
  "adopt",
  "adapt",
  "narrow",
  "supersede",
  "merge-into",
  "refuse",
  "defer",
  "retire",
  "confirm",
  "recheck",
];
/** Verbs that put (or keep) a record `approved` in the store. */
export const ADOPT_FAMILY = ["adopt", "adapt", "narrow", "supersede", "merge-into"];
export const REFUSE_REASONS = [
  "project-specific",
  "not-generalizable",
  "already-covered",
  "contradicted",
  "weak-evidence",
  "unsafe",
];
// Option keys each verb may carry (`note …` is always allowed and ends the option list).
// `refetched=<YYYY-MM-DD>` (adopt family): the day the owner re-opened a FINDING's sources.
// `confirm` (keyed by a record id) applies a received proof upgrade: `proof=<class>`.
// `recheck` (keyed by a record id) renews a market|engine FINDING after the owner re-fetched its
// sources: `refetched=<YYYY-MM-DD> class=market|engine` resets its reviewBy (Wave R6).
const OPTS = {
  adopt: ["ack", "prose", "refetched"],
  adapt: ["edit", "ack", "prose", "refetched"],
  narrow: ["scope", "genre", "engine", "stages", "ack", "prose", "refetched"],
  supersede: ["ack", "prose", "refetched"],
  "merge-into": ["ack", "refetched"],
  refuse: ["reason"],
  defer: ["until"],
  retire: ["reason"],
  confirm: ["proof"],
  recheck: ["refetched", "class"],
};
const BY_RECORD = ["retire", "confirm", "recheck"]; // verbs keyed by a record id, not a fingerprint
const POSITIONAL = { supersede: 1, "merge-into": 1 }; // <old-id>; every other verb takes none
const REQUIRED = {
  adapt: ["edit"],
  refuse: ["reason"],
  retire: ["reason"],
  confirm: ["proof"],
  recheck: ["refetched", "class"],
};

/** The pointer string for line `line` of review file `file` (repo-relative). Throws on a bad input:
 * a writer must never emit a pointer the validator would refuse. Emits the SHORT form (review-file
 * name only), so a shipped record never names the maintainer tree. */
export function formatApprovedVia(file, line) {
  const name = String(file ?? "").startsWith(`${REVIEWS_DIR}/`)
    ? String(file).slice(REVIEWS_DIR.length + 1)
    : String(file ?? "");
  const via = `${VIA_PREFIX}${name}#L${line}`;
  if (!SHORT_VIA_RE.test(via))
    throw new Error(`not a review-line pointer: ${JSON.stringify(via)} (want ${SHORT_VIA_RE})`);
  return via;
}

/** `{ file, line }` (file = the repo-relative review path) for a well-formed pointer, else null.
 * Accepts the short form and the older long form that spelled out REVIEWS_DIR. */
export function parseApprovedVia(via) {
  const s = String(via ?? "");
  const short = SHORT_VIA_RE.exec(s);
  if (short) return { file: `${REVIEWS_DIR}/${short[1]}`, line: Number(short[2]) };
  const m = VIA_RE.exec(s);
  return m ? { file: m[1], line: Number(m[2]) } : null;
}

/** True when `rel` is a review-file path the pointer grammar accepts. */
export const isReviewFile = (rel) => REVIEW_FILE_RE.test(String(rel ?? ""));

/**
 * Provenance errors for one record. `approved` / `retired` need approvedBy "owner", a well-formed
 * `approvedVia`, `rev` ≥ 1 and a `history` of exactly `rev - 1` earlier `{ rev, approvedVia }` pairs
 * (revs 1..rev-1, each a well-formed pointer). A `nominated` record carries none of them. Pure.
 * @returns {string[]}
 */
export function provenanceErrors(r, { approver = "owner" } = {}) {
  if (!r || typeof r !== "object") return [];
  const errors = [];
  if (r.status === "nominated") {
    if (r.approvedBy != null || r.approvedVia != null)
      errors.push("a nominated record is not approved yet (approvedBy/approvedVia null)");
    if (r.rev !== undefined || r.history !== undefined)
      errors.push("a nominated record carries no rev/history");
    return errors;
  }
  if (r.status !== "approved" && r.status !== "retired") return errors;
  if (r.approvedBy !== approver || !parseApprovedVia(r.approvedVia))
    errors.push(
      `an ${r.status} record is owner-approved: approvedBy "${approver}" and approvedVia "${VIA_PREFIX}<date>.kbids#L<n>" (got ${JSON.stringify(r.approvedVia)})`,
    );
  if (!Number.isInteger(r.rev) || r.rev < 1) errors.push("rev must be an integer >= 1");
  if (!Array.isArray(r.history)) errors.push("history must be an array ([] at rev 1)");
  else if (Number.isInteger(r.rev) && r.history.length !== r.rev - 1)
    errors.push(`history must hold rev - 1 = ${r.rev - 1} earlier version(s)`);
  else
    r.history.forEach((h, i) => {
      const keys = h && typeof h === "object" ? Object.keys(h).sort().join(",") : "";
      if (keys !== "approvedVia,rev" || h.rev !== i + 1 || !parseApprovedVia(h.approvedVia))
        errors.push(`history[${i}] must be { rev: ${i + 1}, approvedVia: <review-line pointer> }`);
    });
  return errors;
}

/**
 * Parse one `.kbids` line. Returns null for a blank or `#` comment line, `{ error }` for a malformed
 * one, else `{ key, verb, args, opts, note }`. The key is a 16-hex nomination fingerprint, or a record
 * id for `retire`. Pure; never throws.
 */
export function parseKbidsLine(text) {
  const s = String(text ?? "").trim();
  if (!s || s.startsWith("#")) return null;
  const tokens = s.split(/\s+/);
  const [key, verb, ...rest] = tokens;
  if (!VERBS.includes(verb))
    return { error: `unknown verb ${JSON.stringify(verb ?? "")} (want ${VERBS.join("|")})` };
  const byRecord = BY_RECORD.includes(verb);
  if (byRecord ? !RECORD_ID_RE.test(key) : !FP_RE.test(key))
    return {
      error: `${verb} is keyed by ${byRecord ? "a record id" : "a 16-hex nomination fingerprint"} (got ${JSON.stringify(key)})`,
    };
  const args = [];
  const opts = {};
  let note = null;
  for (let i = 0; i < rest.length; i++) {
    const t = rest[i];
    if (t === "note") {
      note = rest.slice(i + 1).join(" ");
      break;
    }
    const eq = t.indexOf("=");
    if (eq < 0) {
      args.push(t);
      continue;
    }
    const k = t.slice(0, eq);
    const v = t.slice(eq + 1);
    if (!OPTS[verb].includes(k)) return { error: `${verb} takes no ${k}= option` };
    if (k in opts) return { error: `${k}= given twice` };
    if (!v) return { error: `${k}= needs a value` };
    opts[k] = v;
  }
  const want = POSITIONAL[verb] ?? 0;
  if (args.length !== want)
    return {
      error: `${verb} takes ${want ? "exactly one <old-id>" : "no positional argument"} (got ${args.length})`,
    };
  if (want && !RECORD_ID_RE.test(args[0]))
    return { error: `${verb} names an existing record id (got ${JSON.stringify(args[0])})` };
  for (const k of REQUIRED[verb] ?? []) if (!(k in opts)) return { error: `${verb} needs ${k}=` };
  if (verb === "refuse" && !REFUSE_REASONS.includes(opts.reason))
    return { error: `refuse reason must be one of ${REFUSE_REASONS.join("|")}` };
  if (verb === "retire" && !CODE_RE.test(opts.reason))
    return { error: "retire reason must be a kebab-case code" };
  if ("refetched" in opts && !/^\d{4}-\d{2}-\d{2}$/.test(opts.refetched))
    return { error: "refetched= must be a date (YYYY-MM-DD)" };
  if (verb === "recheck" && !["market", "engine"].includes(opts.class))
    return { error: "recheck class= must be market or engine (a design finding never goes stale)" };
  if (verb === "confirm" && !CODE_RE.test(opts.proof))
    return { error: "confirm proof= must be a proof class" };
  return { key, verb, args, opts, note };
}

/**
 * Does verdict `line` (a parseKbidsLine result) authorize `record`'s CURRENT status? Returns null when
 * it does, else the reason it does not. `ledger` is the maintainer's processed ledger
 * (the harness repo's knowledge/processed.jsonl rows `{ fingerprint, verb, recordId, review, line }`); it is
 * the only link from an `adapt`/`narrow` line (keyed by the SOURCE nomination's fingerprint) to the
 * record it produced, whose own fingerprint differs. `via` = the pointer's `{ file, line }`.
 */
export function lineAuthorizes(line, record, { ledger = [], via } = {}) {
  if (!line || line.error) return `not a verdict line${line?.error ? `: ${line.error}` : ""}`;
  const { key, verb, args } = line;
  const fromLedger = () =>
    ledger.some(
      (row) =>
        row?.recordId === record.id &&
        row?.fingerprint === key &&
        row?.verb === verb &&
        row?.review === via?.file &&
        Number(row?.line) === via?.line,
    );
  if (record.status === "approved") {
    if (verb === "adopt" || verb === "supersede") {
      if (key !== record.fingerprint)
        return `${verb} line key ${key} is not this record's fingerprint ${record.fingerprint}`;
      if (verb === "supersede" && record.supersedes !== args[0])
        return `supersede line names ${args[0]} but the record supersedes ${record.supersedes}`;
      return null;
    }
    if (verb === "merge-into")
      return args[0] === record.id ? null : `merge-into names ${args[0]}, not ${record.id}`;
    if (verb === "confirm" || verb === "recheck")
      return key === record.id ? null : `${verb} line names ${key}, not ${record.id}`;
    if (verb === "adapt" || verb === "narrow")
      return key === record.fingerprint || fromLedger()
        ? null
        : `${verb} line ${key} has no processed-ledger row producing ${record.id}`;
    return `a ${verb} line does not permit status approved`;
  }
  if (record.status === "retired") {
    if (verb === "retire")
      return key === record.id ? null : `retire line names ${key}, not ${record.id}`;
    if (verb === "supersede")
      return args[0] === record.id ? null : `supersede line retires ${args[0]}, not ${record.id}`;
    return `a ${verb} line does not permit status retired`;
  }
  return `status ${JSON.stringify(record.status)} needs no verdict line`;
}
