// Verification for the external Codex review wrapper (codex-review.mjs). Pure functions over the
// four artefacts a run leaves behind — the final message, the STDERR banner, the --json event
// stream, and the before/after `git status --porcelain` snapshots.
//
// WHY THIS FILE EXISTS. `codex exec` exits 0 on every failure mode observed on this box: a blocked
// sandbox that read nothing, a killed child that produced nothing, and a review that answered from
// the connected git remote instead of the working tree. Exit code is not a success signal here, so
// success is asserted on CONTENT. The load-bearing assertion is proofOfLocalRead(): a token that
// exists only on this machine, echoed back, plus the byte size of a file in the tree under review.
// A remote-sourced answer cannot produce the first, and a fabricated one does not match the second.
import { assessSchemaReport, samePath } from "./lib/codex-review-output.mjs";
import { reviewVerdict as parseVerdict } from "./lib/review-findings.mjs";
import { verdict } from "./verdict.mjs";

export const PROOF_RE = /^\s*LOCAL-READ-PROOF:\s*([A-Za-z0-9_-]{8,})\s*$/m;
export const WITNESS_RE = /^\s*TARGET-WITNESS:\s*(.+?)\s+bytes=(\d+)\s*$/m;
export const REFUSAL_RE = /CANNOT-READ-LOCALLY/;
export const VERDICT_RE = /^\s*VERDICT:\s*(pass|conditional-pass|fail)\s*$/im;

// Minimum useful review length. A blocked or killed run leaves an empty or near-empty file; the
// only observed non-empty failure was the single-line "CANNOT READ LOCALLY", caught separately.
export const MIN_REPORT_CHARS = 200;

/**
 * Parse the session banner Codex writes to STDERR. It lands there on SUCCESSFUL runs too, and is
 * the only record of which model and sandbox ACTUALLY ran — which is how the silent
 * `workspace-write -> read-only` downgrade is detected. Unparsed fields come back null rather than
 * throwing: the banner is a human-readable surface and may change shape between CLI versions.
 * @returns {{version:string|null, workdir:string|null, model:string|null, sandbox:string|null, reasoningEffort:string|null}}
 */
export function parseBanner(stderr) {
  const s = String(stderr ?? "");
  const field = (label) => {
    const m = s.match(new RegExp(`^\\s*${label}:\\s*(.+?)\\s*$`, "im"));
    return m ? m[1].trim() : null;
  };
  const version = s.match(/codex-cli\s+(\d+\.\d+\.\d+)/i);
  return {
    version: version ? version[1] : null,
    workdir: field("workdir"),
    model: field("model"),
    sandbox: field("sandbox"),
    reasoningEffort: field("reasoning effort"),
  };
}

/**
 * Read the `--json` JSONL event stream. `turn.completed` carries usage directly; its ABSENCE means
 * the run never finished a turn, whatever the exit code said.
 */
export function parseEvents(jsonl) {
  const out = { lines: 0, threadStarted: false, turnCompleted: false, usage: null };
  for (const raw of String(jsonl ?? "").split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    out.lines++;
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      continue; // a truncated tail is expected when a run is still in flight
    }
    if (ev?.type === "thread.started") out.threadStarted = true;
    if (ev?.type === "turn.completed") {
      out.turnCompleted = true;
      if (ev.usage) out.usage = ev.usage;
    }
  }
  return out;
}

/**
 * THE critical check. Both values must come back and both must match ground truth computed here.
 * @param {string} report the final message text
 * @param {{token:string, witnessPath:string, witnessBytes:number}} expected
 */
export function proofOfLocalRead(report, expected) {
  const text = String(report ?? "");
  const errors = [];
  if (REFUSAL_RE.test(text))
    return {
      ok: false,
      refused: true,
      token: null,
      bytes: null,
      errors: ["the reviewer reported CANNOT-READ-LOCALLY — it had no filesystem access"],
    };
  const p = text.match(PROOF_RE);
  const w = text.match(WITNESS_RE);
  if (!p)
    errors.push(
      "no LOCAL-READ-PROOF line in the report — the run cannot be shown to have read this machine",
    );
  else if (p[1] !== expected.token)
    errors.push(
      `LOCAL-READ-PROOF token mismatch: got ${JSON.stringify(p[1])}, expected ${JSON.stringify(expected.token)}`,
    );
  if (!w)
    errors.push("no TARGET-WITNESS line in the report — the tree under review was not measured");
  else if (!samePath(w[1], expected.witnessPath))
    errors.push(
      `TARGET-WITNESS path mismatch: got ${JSON.stringify(w[1])}, expected ${JSON.stringify(expected.witnessPath)} — the reviewer measured some other file`,
    );
  else if (Number(w[2]) !== expected.witnessBytes)
    errors.push(
      `TARGET-WITNESS byte size mismatch for ${expected.witnessPath}: got ${w[2]}, expected ${expected.witnessBytes}`,
    );
  return {
    ok: errors.length === 0,
    refused: false,
    token: p ? p[1] : null,
    bytes: w ? Number(w[2]) : null,
    path: w ? w[1] : null,
    errors,
  };
}

/**
 * Compare two `git status --porcelain` snapshots. Order-insensitive: concurrent agents share this
 * tree, so a reordered listing is not a mutation.
 */
export function porcelainDelta(before, after) {
  const set = (t) =>
    new Set(
      String(t ?? "")
        .split("\n")
        .map((l) => l.trimEnd())
        .filter(Boolean),
    );
  const a = set(before);
  const b = set(after);
  const added = [...b].filter((l) => !a.has(l)).sort();
  const removed = [...a].filter((l) => !b.has(l)).sort();
  return { changed: added.length > 0 || removed.length > 0, added, removed };
}

// The delta by FILE (only-after = added, only-before = removed, both = modified). A file already
// dirty before the run that changes again keeps its status line and is invisible here.
export function treeChangeFiles(delta) {
  const path = (l) => l.slice(3);
  const before = new Set(delta.removed.map(path));
  const after = new Set(delta.added.map(path));
  return {
    added: [...after].filter((p) => !before.has(p)).sort(),
    removed: [...before].filter((p) => !after.has(p)).sort(),
    modified: [...after].filter((p) => before.has(p)).sort(),
  };
}

const treeChangeWarning = (t) =>
  `TREE CHANGED during the snapshot review (+${t.added.length}/-${t.removed.length}/~${t.modified.length}). The manifest guards the reviewed bytes, so the run stays valid, but this diff cannot tell Codex's writes (full access) from other agents' work — check whether Codex wrote any of these files.${["added", "removed", "modified"].map((k) => (t[k].length ? ` ${k}: ${t[k].join(", ")}.` : "")).join("")}`;

/**
 * Did the model and sandbox that actually ran match what was requested? `forbidSandbox` is the
 * bypass branch's assertion: the bypass banner's wording is not pinned here, but a run launched
 * with the bypass flag that reports `read-only` was downgraded into the mode that reads nothing.
 */
export function bannerMismatches(banner, expected) {
  const errors = [];
  if (banner.model && expected.model && banner.model !== expected.model)
    errors.push(
      `banner reports model ${banner.model}, requested ${expected.model} — the CLI substituted a model`,
    );
  if (banner.sandbox && expected.sandbox && banner.sandbox !== expected.sandbox)
    errors.push(
      `banner reports sandbox ${banner.sandbox}, requested ${expected.sandbox} — the requested sandbox was silently downgraded`,
    );
  if (banner.sandbox && expected.forbidSandbox && banner.sandbox === expected.forbidSandbox)
    errors.push(
      `banner reports sandbox ${banner.sandbox} — the requested unsandboxed run was downgraded to the mode that blocks every local read`,
    );
  return errors;
}

/**
 * Run validity (plan §2.8), kept apart from the review verdict: `incomplete` while the process runs
 * or when it ended without completing a turn, `invalid` on any failed check, else `valid`.
 * @returns {{status:"valid"|"invalid"|"incomplete", reasons:string[]}}
 */
export function runValidity({ finished, turnCompleted, errors }) {
  if (!finished) return { status: "incomplete", reasons: ["the codex process is still running"] };
  if (!errors.length) return { status: "valid", reasons: [] };
  return { status: turnCompleted ? "invalid" : "incomplete", reasons: [...errors] };
}

/**
 * The whole assessment, as one verdict. Each of the five things checked is a SUBJECT, so the
 * denominator is honest: nothing here passes over an empty population. `outputMode` is the mode
 * the run was LAUNCHED in (meta.json): schema mode validates the JSON final message
 * (lib/codex-review-output.mjs) with no prose fallback; legacy mode parses the proof and VERDICT
 * lines. `manifest`/`snapshotRoot` bind schema-mode findings to the snapshot's files. `review` is
 * the run's review mode (meta.json): in a `snapshot` review a working-tree change is a WARNING plus
 * `treeChanged` (the manifest hashes guard the reviewed bytes); in a `live` review, where the tree
 * IS the reviewed input, it invalidates the run.
 *
 * @returns {{v: import("./verdict.mjs").Verdict, validity:object, errors:string[],
 *   warnings:string[], proof:object, banner:object, events:object, tree:object,
 *   treeChanged:{added:string[], removed:string[], modified:string[]}|null,
 *   reviewVerdict:string|null, structured:object|null, outputMode:string}}
 */
export function assessRun({
  report,
  stderr,
  events: eventsText,
  before,
  after,
  expected,
  finished = true,
  outputMode = "legacy",
  manifest = null,
  snapshotRoot = null,
  review = "live",
}) {
  const errors = [];
  const warnings = [];
  const text = String(report ?? "");
  const banner = parseBanner(stderr);
  const events = parseEvents(eventsText);
  const tree = porcelainDelta(before, after);
  const schema =
    outputMode === "schema" ? assessSchemaReport(text, expected, { manifest, snapshotRoot }) : null;
  const proof = schema ? schema.proof : proofOfLocalRead(text, expected);
  const treeChanged = tree.changed && review === "snapshot" ? treeChangeFiles(tree) : null;
  const base = { warnings, proof, banner, events, tree, treeChanged, outputMode };

  if (!finished)
    return {
      ...base,
      v: verdict({
        status: "unverifiable",
        reason: "the codex process is still running",
        unit: "check(s)",
        tool: "codex-review",
      }),
      validity: runValidity({ finished }),
      errors,
      reviewVerdict: null,
      structured: null,
    };

  // 1. content, not exit code (schema mode: the whole message must be the schema's JSON object)
  if (schema) errors.push(...schema.errors.filter((e) => !proof.errors.includes(e)));
  else if (text.trim().length < MIN_REPORT_CHARS)
    errors.push(
      `the review is empty or truncated (${text.trim().length} chars) — exit code is not a success signal for codex exec`,
    );
  // 2. the turn actually completed
  if (!events.turnCompleted) errors.push("no turn.completed event — the run did not finish a turn");
  // 3. proof of local read
  errors.push(...proof.errors);
  // 4. containment (snapshot review: warn — the manifest hashes guard the reviewed bytes)
  if (treeChanged) warnings.unshift(treeChangeWarning(treeChanged));
  else if (tree.changed)
    errors.push(
      `the working tree changed during the review (+${tree.added.length}/-${tree.removed.length}): ${[...tree.added, ...tree.removed].slice(0, 8).join(" | ")}`,
    );
  // 5. the model/sandbox that ran is the one requested
  const mism = bannerMismatches(banner, expected);
  errors.push(...mism);
  if (!banner.model && !banner.sandbox)
    warnings.push(
      "no codex session banner on STDERR — codex-cli 0.153.4 emits none under `--json`, so the " +
        "model and sandbox that ran cannot be read back; the local-read proof is the check that " +
        "actually catches a blocked sandbox",
    );

  const reviewVerdict = schema ? schema.reviewVerdict : parseVerdict(text, VERDICT_RE);
  if (!schema && !reviewVerdict) warnings.push("the report carries no `VERDICT:` line");

  const CHECKS = 5;
  const v = errors.length
    ? verdict({
        status: "fail",
        checked: CHECKS,
        of: CHECKS,
        unit: "check(s)",
        subject: "codex review run",
        detail: errors[0],
      })
    : verdict({
        status: "pass",
        checked: CHECKS,
        of: CHECKS,
        unit: "check(s)",
        subject: "codex review run",
      });
  return {
    ...base,
    v,
    validity: runValidity({ finished, turnCompleted: events.turnCompleted, errors }),
    errors,
    reviewVerdict,
    structured: schema?.report ?? null,
    outputFormatInvalid: Boolean(schema?.formatInvalid),
  };
}
