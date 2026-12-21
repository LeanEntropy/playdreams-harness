import "./lib/script-run.mjs";
import { pathToFileURL } from "node:url";

// The CLI (git tracked-files, Biome block lint, argv) lives in plan-lint-cli.mjs (300-line cap).
// lintBlocksWithBiome is re-exported so plan-lint.test.mjs keeps importing it from here.
export { lintBlocksWithBiome } from "./plan-lint-cli.mjs";

// The reference-lane rules (design-provenance surfaced as a blocking plan violation) live in their
// own module; planLintVerdict appends them when the CLI supplies referenceProject + designVerdict.
import { takenFlags } from "./plan-lint-flags.mjs";
import { gutArityViolations } from "./plan-lint-gut.mjs";
import { referenceRules } from "./plan-lint-reference.mjs";
import { scopeExclusions } from "./plan-lint-scope.mjs";
import { baselinesWithoutCommand, nonAssertionReds } from "./plan-lint-tdd.mjs";

export { scopeExclusions };

// Plan lint — the two implementation-plan defects that have a DECIDABLE answer, so they are code
// and not a sentence asking the plan author to remember them (doctrine Non-negotiable #8):
//
//   1. new-file-tracked — a plan's verified-current-state block declared two test files NEW while
//      both were tracked at HEAD; the implementer's default (author it fresh) would have
//      overwritten tracked assertions. `git ls-files` answers this exactly.
//   2. embedded-code-lint — plan-verbatim implementation code is reviewed for semantics but never
//      run through the repo's own lint contract, so a plan-prescribed `(map[k] ??= []).push(x)`
//      takes the Biome gate 0 -> 1 error the moment the implementer types the plan's own snippet.
//   3. uncited-exclusion — a plan excluded a set of files from its scope with a category judgement
//      ("those are just X"); the excluded set carried the bug. Under an "Out of scope" / "Excluded"
//      / "Not in scope" heading, every list item naming a path must cite `<path>:<line>` — a line
//      that EXISTS in that file. The lint proves existence; the reviewer judges whether the cited
//      line supports the exclusion.
//   4. non-assertion-red / baseline-without-command — TDD-shape rules, see plan-lint-tdd.mjs.
//   5. new-flag-taken (plan-lint-flags.mjs); 6. gut-assert-arity (plan-lint-gut.mjs).
//
// A lint pass that could not run (Biome absent) makes the verdict `unverifiable`, never `ok`.
//
// The verdict fn is pure (injectable tracked set, block linter, exists + lineCount) so it
// unit-tests without git, Biome or the tree; the CLI supplies the real ones.

const JS_LANGS = new Set(["js", "javascript", "mjs", "cjs", "ts", "typescript", "jsx", "tsx"]);

// A plan snippet is a FRAGMENT, not a module: these rules fire on the extraction, not on the code.
const FRAGMENT_NOISE = new Set([
  "lint/correctness/noUnusedVariables",
  "lint/correctness/noUnusedImports",
  "lint/correctness/noUndeclaredVariables",
  "lint/correctness/noUnusedFunctionParameters",
  "lint/correctness/noUnusedPrivateClassMembers",
  "lint/correctness/noUnusedLabels",
]);

const NEW_CLAIM_RE = /\b(?:new file|newly created|create|creates|creating|scaffold|scaffolds)\b/i;
const NEW_TAG_RE = /\(\s*new(?:\s+file)?\s*\)/i;
// A per-path tag right after the path wins over the line's wording: `a.mjs` (new), `b.mjs` (edit).
const TAG_NEW_RE = /^\s*[(—-]\s*(?:new|created)\b/i;
const TAG_NOT_NEW_RE = /^\s*[(—-]\s*(?:edit|edited|existing|modif|updat|chang|amend|extend)/i;
// A line that says the opposite in words — "(edit, not a new file)" — is not a creation claim.
const NOT_NEW_LINE_RE = /\bnot (?:a |an )?new\b|\bexisting file\b|\(\s*edit\b/i;
const PATHY_RE = /^[\w@.][\w./@+-]*$/;

// Fenced code blocks, with the plan line the fence opened on (so a violation is locatable).
export function extractCodeBlocks(text) {
  const out = [];
  const lines = text.split(/\r?\n/);
  let open = null;
  for (let i = 0; i < lines.length; i++) {
    const fence = /^\s*```+\s*([\w-]*)/.exec(lines[i]);
    if (!fence) {
      if (open) open.code.push(lines[i]);
      continue;
    }
    if (open) {
      out.push({ lang: open.lang, line: open.line, code: open.code.join("\n") });
      open = null;
    } else {
      open = { lang: (fence[1] || "").toLowerCase(), line: i + 1, code: [] };
    }
  }
  if (open) out.push({ lang: open.lang, line: open.line, code: open.code.join("\n") });
  return out;
}

// Backticked paths on a line that claims something is new/created (prose only — never inside a
// fence, where "create" is ordinary code).
export function newFileClaims(text) {
  const claims = [];
  const lines = text.split(/\r?\n/);
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (!NEW_CLAIM_RE.test(line) && !NEW_TAG_RE.test(line)) continue;
    for (const m of line.matchAll(/`([^`\n]+)`/g)) {
      const raw = m[1].trim();
      if (!PATHY_RE.test(raw)) continue;
      if (!raw.includes("/") && !/\.\w{1,6}$/.test(raw)) continue;
      const after = line.slice(m.index + m[0].length, m.index + m[0].length + 25);
      if (TAG_NOT_NEW_RE.test(after)) continue;
      if (!TAG_NEW_RE.test(after)) {
        if (NOT_NEW_LINE_RE.test(line)) continue;
        if (!NEW_CLAIM_RE.test(line)) continue;
      }
      const norm = raw.replace(/\\/g, "/").replace(/^\.\//, "");
      if (!claims.some((c) => c.path === norm && c.line === i + 1)) {
        claims.push({ path: norm, line: i + 1 });
      }
    }
  }
  return claims;
}

// Exact match first; then a path-segment suffix match, so a plan naming `telemetry.test.mjs` still
// matches the tracked `.playdreams/scripts/telemetry.test.mjs`.
export function trackedMatch(candidate, trackedList) {
  if (trackedList.includes(candidate)) return candidate;
  const suffix = `/${candidate}`;
  return trackedList.find((t) => t.endsWith(suffix)) ?? null;
}

export function planLintVerdict(text, opts = {}) {
  // trackedFiles === null means no git: the tracked-file check is unverifiable (absent = unverifiable).
  const trackedState = opts.trackedFiles === null ? "unavailable" : "ran";
  const tracked = (opts.trackedFiles ?? []).map((p) => p.replace(/\\/g, "/"));
  const minTotalLines = opts.minTotalLines ?? 20;
  const violations = [];

  for (const claim of newFileClaims(text)) {
    const hit = trackedMatch(claim.path, tracked);
    if (!hit) continue;
    violations.push({
      rule: "new-file-tracked",
      line: claim.line,
      path: hit,
      message: `plan calls \`${claim.path}\` new, but ${hit} is TRACKED at HEAD — read it and describe an edit, not a fresh authoring`,
    });
  }

  const blocks = extractCodeBlocks(text).filter((b) => JS_LANGS.has(b.lang));
  const embeddedLines = blocks.reduce((n, b) => n + (b.code ? b.code.split("\n").length : 0), 0);
  let lintedBlocks = 0;
  let lint = "skipped";
  if (blocks.length > 0 && embeddedLines >= minTotalLines && opts.lintBlocks) {
    // A linter returns diagnostics (array) or { available, diagnostics }; { available: false }
    // means nothing was linted — unverifiable, never a silent ok (I094).
    const res = opts.lintBlocks(blocks);
    const unavailable = res?.available === false;
    lint = unavailable ? "unavailable" : "ran";
    lintedBlocks = unavailable ? 0 : blocks.length;
    const diags = unavailable ? [] : Array.isArray(res) ? res : (res?.diagnostics ?? []);
    for (const d of diags) {
      if (!opts.allRules && FRAGMENT_NOISE.has(d.rule)) continue;
      violations.push({
        rule: "embedded-code-lint",
        line: d.blockLine,
        path: `code block opened at plan line ${d.blockLine}`,
        severity: d.severity,
        message: `${d.severity}: ${d.rule} — the repo's own lint contract rejects this snippet`,
      });
    }
  }

  const exists = opts.exists ?? (() => false);
  const lineCount = opts.lineCount ?? (() => 0);
  for (const ex of scopeExclusions(text)) {
    let message = null;
    if (ex.citedLine === null)
      message = `scope exclusion \`${ex.path}\` carries no \`<path>:<line>\` citation — a category judgement is not a reason; cite the line in that file that supports leaving it out`;
    else if (!exists(ex.path))
      message = `scope exclusion cites \`${ex.path}:${ex.citedLine}\` but the file does not exist`;
    else if (ex.citedLine < 1 || ex.citedLine > lineCount(ex.path))
      message = `scope exclusion cites \`${ex.path}:${ex.citedLine}\` but the file has ${lineCount(ex.path)} line(s)`;
    if (message)
      violations.push({ rule: "uncited-exclusion", line: ex.line, path: ex.path, message });
  }

  // The reference-lane rules (Task 1.5+): design provenance, and per-declared-read video-read citation
  // (Task 1.6). Each carries its OWN `blocking` flag (advisory off the reference lane), so `...r` wins.
  for (const r of referenceRules(text, opts))
    violations.push({ line: 0, path: "docs/", blocking: true, ...r });

  violations.push(...nonAssertionReds(text), ...baselinesWithoutCommand(text));
  violations.push(...gutArityViolations(text));
  // new-flag-taken (plan-lint-flags.mjs): runs only when the CLI supplies the flag lookup.
  if (opts.cliFlags) violations.push(...takenFlags(text, opts.cliFlags));

  const blocking = violations.filter(
    (v) =>
      v.rule === "new-file-tracked" ||
      v.rule === "uncited-exclusion" ||
      v.blocking === true ||
      v.severity === "error",
  );
  const skipped = [];
  if (lint === "unavailable")
    skipped.push("embedded-code lint unavailable (Biome not found) — code blocks were NOT linted");
  if (trackedState === "unavailable")
    skipped.push(
      "tracked-file check unavailable (no git repository) — new-file claims were NOT checked",
    );
  const verdict = blocking.length ? "fail" : skipped.length ? "unverifiable" : "pass";
  return {
    ok: verdict === "pass",
    verdict,
    lint,
    tracked: trackedState,
    violations,
    stats: { blocks: blocks.length, embeddedLines, lintedBlocks, minTotalLines },
    reason: blocking.length
      ? `${blocking.length} blocking plan violation(s)`
      : skipped.join("; ") || "ok",
  };
}

// CLI: node plan-lint.mjs <plan.md> [--min-lines N] [--all]. The body lives in plan-lint-cli.mjs;
// `.then`, not `await`, because that module statically imports this one (avoids a load-cycle deadlock).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  import("./plan-lint-cli.mjs").then((m) => m.runCli(process.argv.slice(2)));
}
