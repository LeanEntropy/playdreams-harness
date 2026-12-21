// feature-contract-core — the PURE model of a feature contract (`feature-contract/1`). No I/O here:
// feature-contract.mjs (the only writer) loads, calls one mutator, bumps the revision and saves.
//
//   Rule    — one owner statement, verbatim, with date and source. IMMUTABLE once added.
//   Clause  — one testable expectation derived from a rule: active | superseded (by a named clause)
//             | exception (narrows a named ACTIVE clause, which stays active).
//   Check   — an executable test the contract requires (gut | scenario | timing); a regression check
//             names the known bad revision (`regression.badRevision`; proof it fails is Stage 3).
export const SCHEMA = "feature-contract/1";
export const PROVENANCE = ["direct", "second-hand", "restated", "inferred"];
export const CHECK_KINDS = ["gut", "scenario", "timing"];
export const CLAUSE_STATUS = ["active", "superseded", "exception"];
export const FEATURE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
export const ISO_DATE_RE =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const SHA_RE = /^[0-9a-f]{7,40}$/i;

export class ContractError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ContractError";
    this.code = code;
  }
}
const fail = (code, msg) => {
  throw new ContractError(code, msg);
};

export function assertFeatureId(id) {
  if (typeof id !== "string" || !FEATURE_ID_RE.test(id))
    fail("BAD_FEATURE", `feature id must match ${FEATURE_ID_RE} (got ${JSON.stringify(id)})`);
  return id;
}

export const isIsoDate = (d) =>
  typeof d === "string" && ISO_DATE_RE.test(d) && !Number.isNaN(Date.parse(d));

export function emptyContract(feature) {
  return {
    schema: SCHEMA,
    feature: assertFeatureId(feature),
    revision: 0,
    updatedAt: null,
    status: "in-progress",
    paths: { own: [], shared: [] },
    rules: [],
    clauses: [],
    reference: {
      integrated: { id: null, commit: null, approvalEvent: null, scenarios: {} },
      assets: [],
    },
    checks: [],
  };
}

const nextNum = (ids, prefix) =>
  1 +
  ids.reduce((m, id) => {
    const n = id.startsWith(prefix) ? Number(id.slice(prefix.length)) : Number.NaN;
    return Number.isInteger(n) && n > m ? n : m;
  }, 0);

/** The rule's own input checks (the CLI runs them before the provenance check). Returns the quote. */
export function assertRuleInput({ quote, date, source }) {
  const q = String(quote ?? "").replace(/(?:\r?\n)+$/, ""); // a piped quote's trailing newline only
  if (!q.trim()) fail("EMPTY_QUOTE", "a rule needs the owner's words: the quote is empty");
  if (!source || !String(source).trim()) fail("NO_SOURCE", "a rule needs --source <id>");
  if (!date) fail("NO_DATE", "a rule needs --date <ISO date>");
  if (!isIsoDate(date)) fail("BAD_DATE", `--date must be an ISO date (got ${date})`);
  return q;
}

/** Append one rule. Never edits an existing one. Returns the new rule. */
export function addRule(c, { id, quote, date, source, provenance = "direct", note, evidence }) {
  const q = assertRuleInput({ quote, date, source });
  if (!PROVENANCE.includes(provenance))
    fail("BAD_PROVENANCE", `--provenance must be one of ${PROVENANCE.join("|")}`);
  const rid =
    id ??
    `R${nextNum(
      c.rules.map((r) => r.id),
      "R",
    )}`;
  if (c.rules.some((r) => r.id === rid))
    fail("DUP_RULE", `rule ${rid} already exists — rules are immutable; add a new one`);
  if (c.rules.some((r) => r.quote === q && r.source === source))
    fail("DUP_RULE", `this quote from ${source} is already recorded as a rule`);
  const rule = { id: rid, date, source: String(source), provenance, note: note ?? null, quote: q };
  if (evidence) rule.evidence = evidence; // what the direct-provenance check matched
  c.rules.push(rule);
  return rule;
}

/** Add one clause; `supersedes` flips the old clause in the same write. Returns { clause, orphans }. */
export function addClause(c, { id, rule, expect, exceptionOf = null, supersedes = null }) {
  if (!c.rules.some((r) => r.id === rule)) fail("NO_RULE", `rule ${rule} does not exist`);
  if (!expect || !String(expect).trim()) fail("NO_EXPECT", "a clause needs --expect <text>");
  const byId = (cid) => c.clauses.find((k) => k.id === cid);
  if (exceptionOf) {
    const t = byId(exceptionOf);
    if (!t) fail("NO_CLAUSE", `--exception-of ${exceptionOf}: no such clause`);
    if (t.status !== "active")
      fail("BAD_TARGET", `--exception-of ${exceptionOf}: an exception narrows an ACTIVE clause`);
  }
  let old = null;
  if (supersedes) {
    old = byId(supersedes);
    if (!old) fail("NO_CLAUSE", `--supersedes ${supersedes}: no such clause`);
    if (old.status === "superseded")
      fail("BAD_TARGET", `${supersedes} is already superseded by ${old.supersededBy}`);
    if (supersedes === exceptionOf) fail("BAD_TARGET", "a clause cannot narrow what it replaces");
  }
  const cid =
    id ??
    `${rule}.${nextNum(
      c.clauses.map((k) => k.id),
      `${rule}.`,
    )}`;
  if (byId(cid)) fail("DUP_CLAUSE", `clause ${cid} already exists`);
  // addedRevision / supersededRevision: the revision this write produces (revalidate diffs on them).
  const rev = (c.revision ?? 0) + 1;
  const clause = { id: cid, rule, expect: String(expect), status: "active", checks: [] };
  clause.addedRevision = rev;
  if (exceptionOf) Object.assign(clause, { status: "exception", exceptionOf });
  c.clauses.push(clause);
  if (old) {
    old.status = "superseded";
    old.supersededBy = cid;
    old.supersededRevision = rev;
  }
  const orphans = old
    ? c.clauses.filter((k) => k.status === "exception" && k.exceptionOf === old.id).map((k) => k.id)
    : [];
  return { clause, orphans };
}

export function setPaths(c, { own, shared }) {
  if (!own?.length) fail("NO_GLOBS", "paths needs --own <glob>…");
  c.paths = { own: [...own], shared: shared ? [...shared] : (c.paths?.shared ?? []) };
  return c.paths;
}

/** Add or replace check `id`; keeps every clause's `checks` list in step. */
export function upsertCheck(c, { id, kind, target, clauses, badRevision = null, required = true }) {
  if (!id) fail("NO_ID", "check needs --id <check id>");
  if (!CHECK_KINDS.includes(kind)) fail("BAD_KIND", `--kind must be ${CHECK_KINDS.join("|")}`);
  if (!target) fail("NO_TARGET", "check needs --target");
  if (kind === "gut" && !/\.gd::test_\w+$/.test(target))
    fail("BAD_TARGET", "a gut target is <file>.gd::test_<name>");
  if (!clauses?.length) fail("NO_CLAUSES", "check needs --clauses <C>…");
  for (const cid of clauses)
    if (!c.clauses.some((k) => k.id === cid)) fail("NO_CLAUSE", `--clauses ${cid}: no such clause`);
  if (badRevision && !SHA_RE.test(badRevision))
    fail("BAD_REVISION", `--bad-revision must be a commit sha (got ${badRevision})`);
  const check = { id, kind, required, target, clauses: [...clauses] };
  check.revision = (c.revision ?? 0) + 1; // the revision of this write (revalidate)
  if (badRevision) check.regression = { badRevision, provenFailing: null };
  const at = c.checks.findIndex((k) => k.id === id);
  if (at >= 0) c.checks[at] = check;
  else c.checks.push(check);
  for (const k of c.clauses) {
    const linked = clauses.includes(k.id);
    k.checks = (k.checks ?? []).filter((x) => x !== id);
    if (linked) k.checks.push(id);
  }
  return check;
}

const quoteLines = (q) =>
  q
    .split(/\r?\n/)
    .map((l) => `    > ${l}`)
    .join("\n");

/**
 * The dispatch-injection text. Every active + exception clause with its rule verbatim; superseded
 * clause text is NEVER rendered (only counted). `clauses` narrows; over `budget` chars it THROWS
 * (code OVER_BUDGET, with .size and .available) — never truncates.
 */
export function renderContract(c, { budget = null, clauses = null, blob = null } = {}) {
  const live = c.clauses.filter((k) => k.status !== "superseded");
  let shown = live;
  if (clauses?.length) {
    for (const cid of clauses) {
      const k = c.clauses.find((x) => x.id === cid);
      if (!k) fail("NO_CLAUSE", `--clauses ${cid}: no such clause`);
      if (k.status === "superseded")
        fail("SUPERSEDED", `${cid} is superseded by ${k.supersededBy}; it is never rendered`);
    }
    shown = live.filter((k) => clauses.includes(k.id));
  }
  // The blob sha is the pin (feature-contract-gate, log-dispatch), so it is shown even when untracked.
  const blobTxt = !blob?.tracked
    ? blob?.sha
      ? `${blob.sha} (untracked)`
      : "untracked"
    : `${blob.sha}${blob.dirty ? " (uncommitted edits)" : ""}`;
  const out = [`FEATURE CONTRACT ${c.feature} — revision ${c.revision} — blob ${blobTxt}`];
  out.push("Rules are the owner's words, verbatim. Every clause below is binding.");
  for (const k of shown) {
    const r = c.rules.find((x) => x.id === k.rule);
    const tag = k.status === "exception" ? `exception to ${k.exceptionOf}` : "active";
    out.push(`- ${k.id} [${tag}] ${k.expect}`);
    if (r)
      out.push(
        `  rule ${r.id} (${r.date}, source ${r.source}, ${r.provenance}):`,
        quoteLines(r.quote),
      );
  }
  const ref = c.reference?.integrated ?? {};
  out.push(`Integrated reference: ${ref.id ? `${ref.id} @ ${ref.commit ?? "no commit"}` : "none"}`);
  const shownIds = new Set(shown.map((k) => k.id));
  const req = c.checks.filter((k) => k.required && k.clauses.some((x) => shownIds.has(x)));
  out.push(`Required checks: ${req.length ? req.map((k) => k.id).join(", ") : "none"}`);
  const sup = c.clauses.length - live.length;
  out.push(
    `Superseded clauses: ${sup} (not shown) — full history: node .playdreams/scripts/feature-contract.mjs history ${c.feature}`,
  );
  const text = out.join("\n");
  if (budget != null && text.length > budget) {
    const e = new ContractError(
      "OVER_BUDGET",
      `render ${c.feature}: ${text.length} chars exceeds the budget of ${budget}. Nothing was truncated. ` +
        `Narrow it with a "CLAUSES: <ids>" line in the dispatch (render --clauses <ids>); ` +
        `live clauses: ${shown.map((k) => k.id).join(" ")}`,
    );
    e.size = text.length;
    throw e;
  }
  return text;
}

// The sentinels around the block feature-contract-gate injects into a dispatch, and the pins its
// headers carry (log-dispatch records them on the dispatch row).
export const BLOCK_OPEN =
  "<<<FEATURE CONTRACTS — injected by feature-contract-gate; the owner's words verbatim; do not edit>>>";
export const BLOCK_CLOSE = "<<<END FEATURE CONTRACTS>>>";
const HEADER_RE = /^FEATURE CONTRACT (\S+) — revision (\d+) — blob (\S+)/gm;

/** [{ feature, revision, blob }] from the first injected block in `text` ([] when none). */
export function pinsOf(text) {
  const s = String(text ?? "");
  const a = s.indexOf(BLOCK_OPEN);
  const b = a < 0 ? -1 : s.indexOf(BLOCK_CLOSE, a);
  if (b < 0) return [];
  return [...s.slice(a, b).matchAll(HEADER_RE)].map((m) => ({
    feature: m[1],
    revision: Number(m[2]),
    blob: m[3],
  }));
}

/** A narrowing list plus every exception that narrows one of its clauses (order kept, no dups). */
export function expandClauses(c, ids) {
  const out = [...new Set(ids)];
  for (const k of c.clauses)
    if (k.status === "exception" && out.includes(k.exceptionOf) && !out.includes(k.id))
      out.push(k.id);
  return out;
}

/** Everything, superseded text included — for humans, never for injection. */
export function renderHistory(c) {
  const out = [`FEATURE CONTRACT ${c.feature} — revision ${c.revision} — updated ${c.updatedAt}`];
  out.push(
    `paths.own: ${c.paths.own.join(" ") || "-"}`,
    `paths.shared: ${c.paths.shared.join(" ") || "-"}`,
  );
  out.push("RULES");
  for (const r of c.rules) {
    out.push(`${r.id} ${r.date} ${r.source} ${r.provenance}${r.note ? ` — ${r.note}` : ""}`);
    out.push(quoteLines(r.quote));
  }
  out.push("CLAUSES");
  for (const k of c.clauses) {
    const s =
      k.status === "superseded"
        ? `superseded by ${k.supersededBy}`
        : k.status === "exception"
          ? `exception to ${k.exceptionOf}`
          : "active";
    out.push(
      `${k.id} (rule ${k.rule}) [${s}] ${k.expect} — checks: ${k.checks?.join(", ") || "-"}`,
    );
  }
  out.push("CHECKS");
  for (const k of c.checks)
    out.push(
      `${k.id} ${k.kind}${k.required ? "" : " (optional)"} ${k.target} -> ${k.clauses.join(", ")}` +
        (k.regression
          ? ` bad=${k.regression.badRevision} provenFailing=${k.regression.provenFailing}`
          : ""),
    );
  return out.join("\n");
}
