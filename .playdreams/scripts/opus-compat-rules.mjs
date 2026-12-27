// opus-compat-rules — the rule table for converting Opus-4.8-era prompt artifacts to text that
// is correct on EVERY Opus version, Opus 5 included. Data + pure predicates only; the planner,
// differ, writer and CLI live in opus-compat-migrate.mjs.
//
// Two tiers, deliberately:
//   pairs/inserts/subs  AUTO — byte-exact 4.8-era text (or an unambiguous deprecated token). These
//                       are transcribed from this harness's own hand-done conversion, so applying
//                       them reproduces that conversion exactly. Anything else is left alone.
//   flags               MANUAL — a weaker 4.8-era signal. Reported with file:line, why it matters
//                       and a suggested replacement. NEVER rewritten.
//
// SAFETY INVARIANT (the most dangerous thing this tool could get wrong): deterministic tool gates
// — boot-smoke, validate/validate_gdscript, unity-validate, web-validate, capture, AC coverage,
// GUT, projection checks — are workflow contracts backed by real evidence, NOT reassurance prompts.
// They must survive untouched. Two mechanisms enforce that: (a) GATE_PATTERNS suppresses every
// generic flag on a line that references a gate, and (b) gatesPreserved() rejects any AUTO
// replacement whose result drops a gate reference its input had. Both are asserted by tests.

// SEVERITY (the operator's triage order, scanning a fleet). HIGH is reserved for the two things
// that fail SILENTLY — a gate that disappears without a message, and a reviewer weaker than the
// author. Prose drift is real but visible and recoverable, so it is never HIGH.
export const SEVERITY_ORDER = Object.freeze({ HIGH: 0, MEDIUM: 1, LOW: 2 });
export const DEFAULT_SEVERITY = "MEDIUM";

/** Flags, worst first; stable within a severity (file, then line). */
export function sortFlags(flags) {
  return [...flags].sort(
    (a, b) =>
      (SEVERITY_ORDER[a.severity] ?? 1) - (SEVERITY_ORDER[b.severity] ?? 1) ||
      a.rel.localeCompare(b.rel) ||
      a.line - b.line,
  );
}

/** `{ HIGH, MEDIUM, LOW }` tallies for a flag list. */
export function severityCounts(flags) {
  const out = { HIGH: 0, MEDIUM: 0, LOW: 0 };
  for (const f of flags) out[f.severity ?? DEFAULT_SEVERITY]++;
  return out;
}

// Any line matching one of these is deterministic-gate prose. Deliberately broad: a missed
// conversion is cheap, a silently weakened gate chain is not.
export const GATE_PATTERNS = [
  /\bsmoke\b/i,
  /\bvalidate\b/i,
  /validate_gdscript/i,
  /\bvalidator\b/i,
  /\bcapture\b/i,
  /\bscreenshot\b/i,
  /\bac-coverage\b/i,
  /\bGUT\b/,
  /\bprojection-build\b/i,
  /--check\b/,
  /--headless\b/,
  /\bverify-manifest\b/i,
  /\baudit-package\b/i,
  /\brelease-verify\b/i,
  /\brun-perf\b/i,
  /\bperf gate\b/i,
  /\bpreflight\b/i,
  /\barch-lint\b/i,
  /\bfeature-verify\b/i,
  /\bvfx-validate\b/i,
  /\bnode --test\b/i,
  /\bnpm test\b/i,
  /\bbiome\b/i,
  /\bgreen before merge\b/i,
  /\bexit (?:code )?0\b/i,
];

// A negation in the ~120 chars before a match means the line PROHIBITS the anti-pattern rather
// than instructing it ("Never spawn a subagent to verify your own work") — keep it.
export const NEGATION_RE =
  /(?:\bnever\b|\bnot\b|n['’]t\b|\bnor\b|\bavoid\b|\bwithout\b|\bno longer\b|instead of)/i;

/** Gate patterns (as source strings) that `text` references. */
export function matchedGates(text) {
  return GATE_PATTERNS.filter((re) => re.test(text)).map((re) => re.source);
}

/** True when `to` still references every deterministic gate `from` referenced. */
export function gatesPreserved(from, to) {
  const after = matchedGates(to);
  return matchedGates(from).every((g) => after.includes(g));
}

// --- byte-exact 4.8-era text and its all-Opus replacement -------------------

const NN7_OLD =
  "7. **Orchestrator delegates by default — access is the test, not effort.** Dispatch every task (its recon included) to a subagent; keep it inline ONLY when a subagent *can't* reach what it needs — a MAIN-SESSION-ONLY MCP (claude.ai Drive/Gmail/Calendar, Figma interactive auth), interactive auth, the live user conversation — or it's an intrinsic coordination act you single-write (stamp/read the gate ledger, a routing/model-router call). \"It's quick/light\" is never a reason to do it yourself.";

const NN7_NEW = `7. **Orchestrator delegates real work — bounded by task properties, not by effort or vibes.** Dispatch (recon included) when a task is **open-ended, parallelizable, verbose, authors code/artifacts, or needs an independent review context**. Keep it inline ONLY when it is **deterministic AND bounded** — one artifact or one known command, no open-ended discovery, no code authoring, no broad search, returns a compact result — or when a subagent *can't* reach what it needs (MAIN-SESSION-ONLY MCPs: claude.ai Drive/Gmail/Calendar, Figma interactive auth; interactive auth; the live user conversation), or it's an intrinsic coordination act you single-write (stamp/read the gate ledger, a routing/model-router call). **Dispatch if the task might materially expand your context** — that is what dispatch is for. **Never spawn a subagent merely to verify your own work**, and never spawn one to repeat a deterministic check a runtime gate already ran. Two rules survive regardless: **implementation and review are always separate dispatches** (#3), and **recon travels WITH its dispatch** — never scout in the main thread first.

8. **Prefer code to prompting.** If a rule, check, count, lookup, or transformation has a decidable answer, implement it as a **hook, validator, schema, or test** — not as a sentence asking a model to remember it. Code is deterministic, costs no tokens, and survives a model change; prose erodes. When a prompt-enforced rule is seen failing, make it structural rather than wording it more emphatically. Prose is the fallback, not the default.`;

const ORCH_OLD =
  "You **coordinate**, and **delegation is the default** — the test for keeping a task inline is *access, not effort*. Three ways to get work done:";
const ORCH_NEW =
  "You **coordinate**, and **dispatch is the default for real work** — the test is the *task's properties* (Non-negotiable #7), not how hard it feels. Three ways to get work done:";

const DISPATCH_OLD =
  "- **Dispatch an isolated subagent / GDS workflow** — the DEFAULT for real work: implementation, research, exploration, review — anything verbose, headless, or parallelizable. The recon goes *with* it: hand the subagent the goal + light pointers and let it survey the files itself.";
const DISPATCH_NEW =
  "- **Dispatch an isolated subagent / GDS workflow** — the DEFAULT for real work: implementation, research, exploration, review — anything open-ended, verbose, headless, parallelizable, or context-hungry. The recon goes *with* it: hand the subagent the goal + light pointers and let it survey the files itself.";

const DIY_OLD =
  "- **Do it yourself** — ONLY when a subagent *can't*, or the act is intrinsically yours: MAIN-SESSION-ONLY MCPs (claude.ai Drive/Gmail/Calendar, Figma interactive auth), interactive auth, the live user conversation, and the coordination acts you single-write (stamp/read the gate ledger, a routing/model-router call). \"It's quick\" is never the reason — if a subagent has the access, dispatch it.";
const DIY_NEW =
  "- **Do it yourself** — when the task is **deterministic and bounded** (one artifact or one known command, no open-ended discovery, no code authoring, compact result), when a subagent *can't* reach what it needs (MAIN-SESSION-ONLY MCPs, interactive auth, the live user conversation), or for the coordination acts you single-write (stamp/read the gate ledger, a routing/model-router call). Spawning a subagent is not free — it costs a context hand-off and a round trip; a bounded edit you can finish in a couple of calls is cheaper done than delegated. But the moment a task turns open-ended or starts pulling files in, hand it off.";

const SKIP_CEREMONY_ANCHOR =
  "- **Skip ceremony during iteration** — in tight edit→verify loops and mechanical passes, drop Companion rounds, review-dispatch loops, and the turn-end verify gate. NOT ceremony and still enforced: production **Gates A/B/C** (STOP and ask) and the **runtime gates** (validate, boot-smoke).";

const RIGHT_SIZE =
  '- **Right-size the deliverable; finish the whole task.** Output length is set by the ARTIFACT, not by one global "be concise": chat hand-backs are tight (verdict + what changed + the one open question, never a state dump); plan/review summaries are bounded; formal documents (GDD, technical design, research reports) run as long as their schema requires — never truncate a schema-bound doc to seem brief. **Done means every requested artifact exists and every named verification actually ran and was reported** — not "I stopped when it felt sufficient". If part of the scope is blocked, finish everything else and say plainly what you left and why.';

const TRIAGE_OLD = `- **Severity triage (binding).** **HIGH** = a correctness bug, a runtime failure, security/secret
  exposure, data loss, a broken acceptance criterion, or a contradiction with \`GDD.md\` /
  \`technical-design.md\`. **MEDIUM/LOW** = style, defensive-coding-for-impossible-cases, extra
  abstraction, speculative edge cases — **non-blocking and explicitly optional unless tied to a stated
  AC.** Do not expand scope: flag only gaps affecting correctness or stated requirements; everything else
  is a suggestion, not a finding. (The GDS review's *Blind Hunter* / *Edge Case Hunter* passes generate
  candidates — this rule is what decides which of them are HIGH; only HIGH gates the fix budget.)`;

const TRIAGE_NEW = `- **Two-pass review contract (binding) — hunt broadly, publish on evidence.** Do NOT pre-filter while
  looking; a reviewer told up front to "only report high-severity" suppresses real defects.
  **Pass 1 (coverage):** enumerate every plausible issue, no severity filtering — this is what the GDS
  review's *Blind Hunter* / *Edge Case Hunter* passes are for. **Pass 2 (evidence):** try to CONFIRM each
  candidate against the code (read it, run it, probe it), then publish only what is reproducible or
  strongly evidenced. **Probing beats reading** — the defects that matter most in this harness have been
  found by executing the suspect path, not by inspecting it.
- **Every published finding carries:** severity · confidence · file:line · the violated requirement ·
  the concrete failure scenario · a specific correction. A finding without a failure scenario is a
  suggestion, not a finding.
- **Severity (binding).** **HIGH** = a correctness bug, a runtime failure, security/secret exposure, data
  loss, a broken acceptance criterion, a silently-disabled gate, or a contradiction with \`GDD.md\` /
  \`technical-design.md\`. **MEDIUM/LOW** = real but non-blocking. **Only HIGH spends the fix budget — that
  gating is enforced in code, so the report does NOT need to pre-filter to stay safe.**
- **Cap the noise, don't cap the hunt.** Publish at most the **5 most consequential non-HIGH** findings in
  the main report; put any remainder in a short appendix. Unverified hypotheses go in a clearly-labelled
  "unconfirmed" section (max 5) and are never counted as findings. HIGH is never capped.`;

const SELF_VERIFY_OLD =
  "   - Tell the subagent to self-verify: run `godot --headless --check` after writing code";
// The first replacement still prescribed the Godot check (autoload blind spot), so it is upgraded too.
const SELF_VERIFY_PRIOR =
  '   - **Require the validation gate as a DELIVERABLE, not a self-check:** the subagent runs the engine\'s validator (Godot `godot --headless --check` / `validate`; Unity `unity-validate`; web `web-validate`) and **reports the actual result**. "I checked it" is not a result — the command\'s real output is. Do NOT additionally ask it to "double-check" or "verify itself": modern models already self-verify, and a redundant verification instruction buys nothing while costing a pass.';
const SELF_VERIFY_NEW =
  '   - **Require the validation gate as a DELIVERABLE, not a self-check:** the subagent runs the engine\'s validator and **reports the actual result** — Godot: the write-time hook checks every `.gd` write, and the `validate` skill\'s compile gate is compile-truth: project-wide `node .playdreams/scripts/godot-import.mjs`, then a one-file `node .playdreams/scripts/run-smoke.mjs res://tests/<one_test>.gd --timeout-ms 120000` (never `godot --headless --check` / `--check-only`: autoload blind spot); Unity `unity-validate`; web `web-validate`. "I checked it" is not a result — the command\'s real output is. Do NOT additionally ask it to "double-check" or "verify itself": modern models already self-verify, and a redundant verification instruction buys nothing while costing a pass.';

export const DOCTRINE = ".playdreams/harness-doctrine.md";
export const WRAPPER = ".playdreams/agent-extensions/_dev-story-harness-wrapper.md";
export const EXECUTE_PLAN = ".playdreams/skills/execute-plan/SKILL.md";

export const RULES = [
  {
    id: "delegation-bound",
    title: "bound delegation by task properties",
    why: "Opus 4.8 under-delegated so harnesses added 'dispatch everything'; Opus 5 over-delegates and Anthropic's migration guidance is to remove the push and add a floor. The bounded form is correct on both.",
    severity: "MEDIUM",
    // CLAUDE.md too: a PRE-SPLIT install carries the non-negotiables inline instead of importing
    // the doctrine. The replacement is still byte-exact + gate-preserving, so it is safe there.
    files: [DOCTRINE, "CLAUDE.md"],
    marker: "bounded by task properties",
    pairs: [
      { from: NN7_OLD, to: NN7_NEW },
      { from: ORCH_OLD, to: ORCH_NEW },
      { from: DISPATCH_OLD, to: DISPATCH_NEW },
      { from: DIY_OLD, to: DIY_NEW },
    ],
    flagScope: "all",
    flags: [
      /delegate\s+(?:every|all|each)\s+task/i,
      /dispatch\s+every\s+task/i,
      /access is the test,?\s*not effort/i,
      /delegat\w*\s+(?:is\s+)?(?:the\s+)?(?:by\s+)?default\b/i,
      /["']?it['’]?s quick(?:\/light)?["']?\s+is never/i,
      /never\s+do\s+(?:it|the work|task work)\s+yourself/i,
    ],
    suggestion:
      "State BOTH bounds: dispatch when a task is open-ended / parallelizable / authors artifacts / needs an independent review context; stay inline when it is deterministic AND bounded. Keep 'implementation and review are separate dispatches' and 'recon travels with its dispatch'.",
    negationGuard: false,
  },
  {
    id: "lean-right-size",
    title: "right-size the deliverable; finish the whole task",
    why: "Opus 5 writes longer deliverables by default and effort does not shorten them, and it can report completion early — both need an explicit instruction.",
    severity: "LOW",
    files: [DOCTRINE, "CLAUDE.md"],
    marker: "Right-size the deliverable",
    inserts: [{ after: SKIP_CEREMONY_ANCHOR, insert: RIGHT_SIZE }],
    flagScope: "targets",
    flags: [],
    fileFlag: {
      absent: "Right-size the deliverable",
      // The ABSENCE flag is doctrine-only. A thin CLAUDE.md that @imports the doctrine legitimately
      // has no lean-execution section, and flagging every one of those is pure noise.
      onlyFiles: [DOCTRINE],
      anchorRe: /^## Lean execution/m,
      why: "No deliverable-length or finish-the-whole-task guidance found. Opus 5 runs long by default and can stop early; both need to be said explicitly.",
    },
    suggestion: `Add to the lean-execution list:\n${RIGHT_SIZE}`,
    negationGuard: false,
  },
  {
    id: "review-two-pass",
    title: "coverage-first two-pass review contract",
    why: "A review prompt that pre-filters by severity is followed literally and suppresses real defects. Hunt broadly, then publish on evidence; only HIGH spends the fix budget, and that gating is already enforced in code.",
    severity: "MEDIUM",
    files: [WRAPPER],
    marker: "Two-pass review contract",
    pairs: [{ from: TRIAGE_OLD, to: TRIAGE_NEW }],
    flagScope: "all",
    flags: [
      /only report (?:the )?high[- ]severity/i,
      /everything else is a suggestion,? not a finding/i,
      /flag only gaps affecting/i,
      /\bbe conservative\b/i,
      /report only (?:critical|blocking|high)/i,
      /don['’]?t nitpick/i,
    ],
    suggestion:
      "Two passes: pass 1 enumerates every plausible issue with no severity filter; pass 2 confirms each against the code and publishes only what is evidenced. Every finding carries severity, confidence, file:line, the violated requirement, a failure scenario and a correction. Cap non-HIGH at 5 + appendix; never cap HIGH.",
    negationGuard: true,
    lookaheadSkip: /suppress/i,
  },
  {
    id: "verification-prose",
    title: "drop prompted self-verification, keep every deterministic gate",
    why: "Opus 5 verifies its own work unprompted; carried-over 'self-verify / double-check / add a final verification step / use a subagent to verify' instructions cause over-verification and buy nothing. Tool-backed gates are NOT this and are never touched.",
    severity: "LOW",
    files: [EXECUTE_PLAN],
    marker: "--timeout-ms 120000` (never",
    pairs: [
      { from: SELF_VERIFY_OLD, to: SELF_VERIFY_NEW },
      { from: SELF_VERIFY_PRIOR, to: SELF_VERIFY_NEW },
    ],
    flagScope: "all",
    flags: [
      /\bself-verif(?:y|ies|ied|ication)\b/i,
      /\bdouble-check\b/i,
      /\bfinal verification step\b/i,
      /\b(?:use|dispatch|spawn|launch)\s+(?:a\s+|another\s+)?(?:final\s+)?(?:sub-?agent|reviewer|verifier)\s+to\s+(?:verify|double-check|re-?check|confirm)/i,
      /\bverify\s+(?:your|its|their)\s+own\s+work\b/i,
      /\bre-?check\s+your\s+(?:work|answer|output)\b/i,
    ],
    suggestion:
      "Name the deterministic gate the dispatch must RUN and REPORT (its real output is the deliverable) instead of asking the model to verify itself. Never remove a tool-backed gate.",
    negationGuard: true,
  },
  {
    id: "deprecated-task-mode",
    title: "strip the deprecated Task `mode` parameter",
    why: "The Task tool's `mode` parameter has been deprecated and ignored since Claude Code 2.1.212; subagents inherit the parent session's permission mode.",
    severity: "LOW",
    files: [],
    marker: null,
    subs: [
      { re: /,\s*`mode: ?"bypassPermissions"`/g, to: "" },
      { re: /`mode: ?"bypassPermissions"`,\s*/g, to: "" },
      { re: /,\s*"?mode"?: ?"bypassPermissions"/g, to: "" },
      { re: /^\s*"?mode"?: ?"bypassPermissions",?\s*\r?\n/gm, to: "" },
    ],
    flagScope: "all",
    flags: [/bypassPermissions/],
    suggestion:
      "Remove the `mode` argument from the Task dispatch; it is ignored. Subagents inherit the parent session's permission mode.",
    negationGuard: false,
  },
];

// ---------------------------------------------------------------------------
// The reviewer floor: CODE rules, not prose rules.
//
// An untouched stock `model-router.mjs` auto-refreshes on update and gets the floor for free, and an
// edit inside its TIERS table moves to config.json `routing` (lib/routing-convert.mjs). A router
// edited anywhere else is preserved and the new one is parked at `model-router.mjs.harness-new`. Those projects silently keep `review: sonnet`
// — sonnet reviewing opus-authored code — and, worse, any refreshed STOCK module that imports a
// floor symbol by name lands beside a router that does not export it: an ESM link-time SyntaxError.
//
// Both are FLAGGED, never auto-applied. The migrator's auto tier is byte-exact prose replacement
// with a gate-preservation guard; a router is executable code the project deliberately owns, every
// copy diverges, and a wrong edit changes which model runs every future dispatch. There is no
// byte-exact 4.8-era router to match on, so an "auto" fix would have to be a semantic rewrite of
// project-owned code — exactly the class of change this tool refuses to make unattended.
// ---------------------------------------------------------------------------

export const ROUTER_REL = ".playdreams/scripts/model-router.mjs";

/** The exports `canReview`/`resolveReview`/`modelFor(review,{authoredBy})` need to exist. */
export const FLOOR_EXPORTS = ["TIER_RANK", "DEFAULT_REVIEW_TIER", "rankOf", "resolveReview"];

// Local copy of the tier ordering, so a router WITHOUT the floor can still be ranked (it exports
// no TIER_RANK, which is the whole finding). Matches model-router.mjs: opus and fable are peers.
export const FLOOR_TIER_RANK = Object.freeze({ haiku: 0, sonnet: 1, opus: 2, fable: 2 });

export const FLOOR_PATCH = [
  "Add the floor API to .playdreams/scripts/model-router.mjs, keeping YOUR tier map:",
  "  export const TIER_RANK = Object.freeze({ haiku: 0, sonnet: 1, opus: 2, fable: 2 });",
  '  export const DEFAULT_REVIEW_TIER = "opus";  // no declared author -> the safe tier',
  "  export function rankOf(tier) {",
  '    if (typeof tier !== "string" || !Object.hasOwn(TIER_RANK, tier)) throw new TypeError("unknown model tier: " + tier);',
  "    return TIER_RANK[tier];",
  "  }",
  "  export function canReview(reviewerTier, authoredBy) { return rankOf(reviewerTier) >= rankOf(authoredBy); }",
  '  export function resolveReview({ taskType = "review", authoredBy, prefer } = {}) { /* raise `prefer` to the author\'s tier */ }',
  "then set TIERS.review = DEFAULT_REVIEW_TIER and route review/screenshot-review tasks in",
  "modelFor() through resolveReview() so `modelFor('review', { authoredBy })` floors the reviewer.",
  "If your router is otherwise unmodified stock, adopt the updated one instead: diff and replace it",
  "with the model-router.mjs.harness-new sidecar the last update left beside it.",
].join("\n");

const GATE_LOSS =
  "projection-build.mjs imports that module, so it throws at load; the turn-end projection-drift-gate hook FAILS OPEN on a crash (the gate silently disappears) and CLAUDE.md's generated model-routing block can no longer be re-synced. Nothing in the session reports any of this";

/** Flag when the project's router cannot enforce the reviewer floor. Pure; input is a probe. */
export function routerFloorFindings(probe) {
  const line = probe.tiersLine ?? 1;
  if (!probe.present) {
    // No script layer at all = a partial install, not a lost gate: there is no projection-build.mjs
    // to die either. The survey reports the partial install; claiming a HIGH here would be a lie.
    if (!probe.scriptLayer) return [];
    return [
      {
        rel: ROUTER_REL,
        line: 1,
        rule: "router-missing",
        severity: "HIGH",
        text: "no model-router.mjs in this project",
        why: `Every dispatch resolves its model through this file, and ${GATE_LOSS}.`,
        suggestion:
          "Reinstall the harness scripts (or copy .playdreams/scripts/model-router.mjs from the harness). Choose models with the `routing` section of .playdreams/config.json, not in this file.",
      },
    ];
  }
  const missing = FLOOR_EXPORTS.filter((n) => !probe.exports.has(n));
  if (missing.length && probe.star) {
    // `export * from …` + the static-parse fallback: the parse HONESTLY reports that this file's
    // surface is not knowable from this file alone. Claiming HIGH "no floor exports" there is a
    // false positive — say what is actually true and tell the operator how to settle it.
    return [
      {
        rel: ROUTER_REL,
        line,
        rule: "router-surface-unknown",
        severity: "MEDIUM",
        text: "router re-exports with `export * from …` and could not be imported — surface unknown",
        why: "The reviewer floor could not be verified either way: this router forwards part of its export surface from another module, and it could not be loaded, so only a static parse of THIS file was possible. The floor may well be present.",
        suggestion: `Settle it directly: \`node -e "import('./${ROUTER_REL}').then(m=>console.log(Object.keys(m)))"\` and confirm ${FLOOR_EXPORTS.join("/")} are there (or that \`modelFor('review',{authoredBy:'opus'})\` returns opus). If the import throws, fix that first — the same failure kills projection-build.mjs.`,
      },
    ];
  }
  if (missing.length) {
    const impl = probe.tiers?.implement ?? "opus";
    const review = probe.tiers?.review ?? "sonnet";
    return [
      {
        rel: ROUTER_REL,
        line,
        rule: "reviewer-floor",
        severity: "HIGH",
        text: `router exports no ${missing.join("/")} — no reviewer floor`,
        why: `A reviewer must never be weaker than the model that authored the work. Without the floor API, \`review\` is a flat table lookup: code reviews run at ${review} against ${impl}-authored code, and \`modelFor('review', { authoredBy })\` cannot raise it. The under-powered review is silent — the report still arrives, it is just weaker than the work it judges.`,
        suggestion: FLOOR_PATCH,
      },
    ];
  }
  // Floor API present: check the tier map itself (only possible when the router really loaded).
  const t = probe.tiers;
  const rank = (tier) => (typeof tier === "string" ? FLOOR_TIER_RANK[tier] : undefined);
  const reviewRank = rank(t?.review);
  const implRank = rank(t?.implement);
  if (reviewRank !== undefined && implRank !== undefined && reviewRank < implRank) {
    return [
      {
        rel: ROUTER_REL,
        line,
        rule: "reviewer-floor",
        severity: "HIGH",
        text: `TIERS.review = "${t.review}" but TIERS.implement = "${t.implement}"`,
        why: `The floor API is present but the customized tier map defaults \`review\` BELOW \`implement\`: an undeclared-author review resolves to ${t.review} against ${t.implement}-authored code. The floor only raises a reviewer when the caller declares \`authoredBy\`; the table default is what most dispatches actually get.`,
        suggestion:
          "Set TIERS.review = DEFAULT_REVIEW_TIER (the safe tier for an undeclared author), and pass `{ authoredBy }` from the dispatch site so the floor can do the rest.",
      },
    ];
  }
  return [];
}

// --- module surface parsing (pure) -----------------------------------------

const BLOCK_COMMENT_RE = /\/\*[\s\S]*?\*\//g;
const EXPORT_DECL_RE =
  /^[ \t]*export\s+(?:(?:async\s+)?function\s*\*?\s*|const\s+|let\s+|var\s+|class\s+)([A-Za-z_$][\w$]*)/gm;
const EXPORT_LIST_RE = /^[ \t]*export\s*\{([^}]*)\}/gm;
const EXPORT_STAR_AS_RE = /^[ \t]*export\s*\*\s*as\s+([A-Za-z_$][\w$]*)/gm;
const EXPORT_STAR_RE = /^[ \t]*export\s*\*\s*from\s*["']/m;
const EXPORT_DEFAULT_RE = /^[ \t]*export\s+default\b/m;

/**
 * The names a module source exports, by static parse. Used when the module cannot be imported
 * (it throws, or the caller injected a virtual fs). `star` means `export * from …` was seen and
 * the surface is therefore NOT knowable from this file alone.
 */
export function parseModuleExports(source) {
  const src = String(source ?? "").replace(BLOCK_COMMENT_RE, "");
  const names = new Set();
  for (const m of src.matchAll(EXPORT_DECL_RE)) names.add(m[1]);
  for (const m of src.matchAll(EXPORT_STAR_AS_RE)) names.add(m[1]);
  for (const m of src.matchAll(EXPORT_LIST_RE)) {
    for (const part of m[1].split(",")) {
      const t = part.trim();
      if (!t) continue;
      const bits = t.split(/\s+as\s+/);
      const name = (bits[1] ?? bits[0]).trim();
      if (/^[A-Za-z_$][\w$]*$/.test(name)) names.add(name);
    }
  }
  return { names, hasDefault: EXPORT_DEFAULT_RE.test(src), star: EXPORT_STAR_RE.test(src) };
}

// The clause between `import`/`export` and `from` is deliberately a STRICT character class
// (identifiers, braces, `*`, `as`, commas, whitespace) rather than `[\s\S]*?`. The permissive
// version matched across statements: an `export const …` line followed hundreds of lines later by
// a string ending in "model-router.mjs" was read as one giant import clause, and every word in the
// intervening prose was reported as a missing named import. Excluding `=`, quotes and `;` makes
// the match stop at the statement it started in.
const ROUTER_IMPORT_RE =
  /(?:^|\n)[ \t]*(?:import|export)\s+([\w$\s{},*]*?)\bfrom\s*["']([^"'\n]+)["']/g;

/**
 * Static `import`/`export … from "…/model-router.mjs"` clauses in a source file.
 * Returns `{ rel, line, named[], defaultName, namespace, raw }` per clause. Comments are stripped
 * first — a commented-out import is not a link-time hazard and must never be reported as one.
 */
export function parseRouterImports(source, rel) {
  const src = String(source ?? "").replace(BLOCK_COMMENT_RE, (m) => m.replace(/[^\n]/g, " "));
  const out = [];
  for (const m of src.matchAll(ROUTER_IMPORT_RE)) {
    if (!/(?:^|\/)model-router\.mjs$/.test(m[2])) continue;
    const clause = m[1].trim();
    const entry = {
      rel,
      line: src.slice(0, m.index).split("\n").length + (m[0].startsWith("\n") ? 1 : 0),
      named: [],
      defaultName: null,
      namespace: false,
      raw: m[0].trim().split("\n").join(" ").slice(0, 160),
    };
    const braced = clause.match(/\{([\s\S]*)\}/);
    if (braced) {
      for (const part of braced[1].split(",")) {
        const t = part.trim();
        if (!t) continue;
        const name = t.split(/\s+as\s+/)[0].trim();
        if (/^[A-Za-z_$][\w$]*$/.test(name)) entry.named.push(name);
      }
    }
    const head = (braced ? clause.slice(0, clause.indexOf("{")) : clause).replace(/,/g, " ");
    if (/\*\s*as\s+[A-Za-z_$][\w$]*/.test(head)) entry.namespace = true;
    const bare = head
      .replace(/\*\s*as\s+[A-Za-z_$][\w$]*/, "")
      .replace(/\*/g, "")
      .trim();
    if (/^[A-Za-z_$][\w$]*$/.test(bare) && bare !== "type") entry.defaultName = bare;
    if (entry.named.length || entry.defaultName || entry.namespace) out.push(entry);
  }
  return out;
}

/**
 * Flag every static import of a router symbol the router does not export. This is the hazard that
 * is worse than a stale router: it is fatal at LINK time, before a line of code runs.
 * `*.test.mjs` importers are MEDIUM — a failing test is loud; a dead projection gate is not.
 */
export function importHazardFindings(entries, surface) {
  if (!surface?.exports?.size || surface.star) return []; // unknowable surface: never guess
  const out = [];
  for (const e of entries) {
    const missing = e.named.filter((n) => !surface.exports.has(n));
    if (e.defaultName && !surface.hasDefault) missing.push("default");
    if (!missing.length) continue;
    const isTest = /\.test\.mjs$/.test(e.rel);
    const floorNames = missing.filter((n) => FLOOR_EXPORTS.includes(n));
    out.push({
      rel: e.rel,
      line: e.line,
      rule: "floor-import-hazard",
      severity: isTest ? "MEDIUM" : "HIGH",
      text: `imports { ${missing.join(", ")} } from ${ROUTER_REL}, which exports none of them`,
      why: isTest
        ? `This test file imports ${missing.join("/")} from the project-owned router, which does not export it: the module fails to link and \`node --test\` reports a SyntaxError instead of running. Loud rather than silent, but the suite is dead until the router is updated.`
        : `ESM resolves named imports at LOAD time, so this is a SyntaxError before a single line runs${floorNames.length ? ` (${floorNames.join("/")} ${floorNames.length > 1 ? "are" : "is"} the reviewer-floor API a refreshed stock module expects)` : ""} — and ${GATE_LOSS}.`,
      suggestion: floorNames.length
        ? `Two fixes, either is sufficient: (1) give the router the floor API — ${ROUTER_REL} — see the reviewer-floor finding; or (2) make the importer tolerant: \`import * as router from "./model-router.mjs"\` plus \`const X = router.X ?? <fallback>\`, so a missing export degrades instead of detonating. Do (1) — (2) alone leaves the reviews under-powered.`
        : `Either export ${missing.join("/")} from ${ROUTER_REL}, or switch the importer to a namespace import (\`import * as router\`) with an explicit fallback so a missing export degrades instead of throwing at load.`,
    });
  }
  return out;
}

// Verified against the Claude Code changelog (code.claude.com/docs/en/changelog):
//   CLAUDE_CODE_MAX_SUBAGENTS_PER_SESSION  2.1.212, per-session spawn cap, default 200
//   CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH   2.1.217/2.1.219, nesting depth, default 3; 1 disables
// The "dynamic workflow size" guideline is a /config setting with NO documented env var name, so
// none is written here. CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS (2.1.217, default 20) is verified but
// never written: how many subagents run at once is each user's call for their own machine.
export const CONFIG_CAPS = [
  {
    key: "CLAUDE_CODE_MAX_SUBAGENTS_PER_SESSION",
    value: "50",
    why: "per-session subagent spawn cap (Claude Code default 200) — moves the eagerness delta into config instead of prose",
  },
  {
    key: "CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH",
    value: "1",
    why: "subagent nesting depth (Claude Code default 3) — this harness's doctrine says only the orchestrator may kill a child, so nesting is a deadlock surface",
  },
];
