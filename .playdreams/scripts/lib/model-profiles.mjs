// Per-model profiles, split out of model-router.mjs for its 300-line cap and re-exported by it.
//
// A profile says, for a CONCRETE model, how to PROMPT it, WHEN to pick it, how to HANDLE its
// output. Advisory data; it never changes tier resolution. With model-router.mjs, this is the only
// file allowed to name a model id (model-hardcode.test.mjs allowlists both — Non-negotiable #5).
// `effort` is advisory: a Claude Task dispatch has no effort argument. `directive` is the text a
// dispatch carries for that model — opus through concise-directive-gate.mjs, sonnet/haiku/fable
// through hooks/model-directive.mjs (SubagentStart context). Source for the new profiles:
// the Task 8 model-prompting research report ("Recommended profile data").
// The concise directive is CODE a dispatch injects, not prose to remember (Non-negotiable #8): field
// use still shows the Opus-5 over-writing tendency in 5.5. Its FIRST LINE is a machine marker —
// hooks/concise-directive-gate.mjs warns (never denies) on an opus-family Task whose prompt lacks it.
// ASCII only, so a Windows console paste cannot mangle it.
export const CONCISE_MARKER = "RESPONSE STRUCTURE: bottom line first.";
export const CONCISE_DIRECTIVE = [
  CONCISE_MARKER,
  "Open with the result: what you found, changed, or decided. Then the support for it.",
  "Cut preamble, restatement of the task, and closing recaps.",
  "Keep prose tight and structured; length is set by the artifact, not by padding.",
  "Never trade accuracy for brevity — keep full detail in error output, failing tests, security",
  "findings, and the verification results you report.",
  "State findings plainly; add a caveat only when it changes what to do next.",
].join("\n");

export const MODEL_PROFILES = Object.freeze({
  "opus-5.5": Object.freeze({
    id: "opus-5.5",
    tier: "opus",
    // [stated in post] = claimed on anthropic.com/claude-opus-5-5 (marketing); [inferred] = field.
    strengths: Object.freeze([
      "Agentic coding + tool use: Terminal-Bench 4.0 66.4%, FrontierCode v1.1 54.4%, CursorBench 4.0 57.8% [stated in post]",
      "Knowledge-work reasoning ~Fable-5.1 level: GDPval-AA v2.1 Elo 1846 (Fable 5.1 1735, Opus 5 1708) [stated in post]",
      "Computer use: OSWorld 2.0 81.8% partial [stated in post]",
      "Output >30% faster than Opus 5 [stated in post]",
      "Cheaper than Opus 5: $4/$20 per Mtok in/out (vs $5/$25), cache reads $0.20 (vs $0.50), ~40% less on typical workloads [stated in post]",
      "Front-loads the key point and writes shorter/better-structured than Opus 5 (~1/3 the tokens) [stated in post]",
    ]),
    weaknesses: Object.freeze([
      "Despite the post's claims, field use shows the Opus-5 tendency to over-write, be unclear, and phrase things in an annoying way — the concise directive counters exactly this [inferred]",
      "Anthropic notes the model often suspects it is being evaluated, which weakens eval reliability; boundary-crossing attempts down ~85% but not eliminated [stated in post]",
      "No context-window figure is stated in the post [not stated]",
      "Benchmark methodology/comparability is not independently verified [inferred]",
    ]),
    // Advisory — `implement`/`review` already resolve to the opus tier.
    whenToDispatch: Object.freeze([
      "Agentic, multi-step coding and tool-use work (its strongest measured area) [stated in post]",
      "Long implementation or review passes where ~40% lower run-cost vs Opus 5 and >30% faster output pay off [stated in post]",
      "Knowledge-work reasoning/synthesis needing ~Fable-5.1 quality at lower cost [stated in post]",
      "Computer-use / GUI automation [stated in post]",
    ]),
    promptGuidance:
      "Put the goal and constraints up front; it front-loads well and needs no 'think step by step' scaffolding. Do not add 'be concise' as prose — inject conciseDirective. Skip redundant self-verification asks (it self-verifies); instead name the deterministic gate the dispatch must RUN and REPORT.",
    // outputHandling IS the injectable directive, so a caller can grab either field.
    outputHandling: CONCISE_DIRECTIVE,
    conciseDirective: CONCISE_DIRECTIVE,
    effort: Object.freeze({
      default: "medium",
      note: "API default is medium; set it explicitly; xhigh/max only where measured",
    }),
    directive: CONCISE_DIRECTIVE,
  }),
  "fable-5.2": Object.freeze({
    id: "fable-5.2",
    tier: "fable",
    effort: Object.freeze({
      default: "high",
      note: "most gain at high; xhigh only if measured; at low/medium add the finish paragraph",
    }),
    promptGuidance:
      "Descriptive, not prescriptive. It follows absolutes literally, so scope every 'never' with its exception and reason, and list the routine steps that need no approval. Do not add 'answer directly' lines (ineffective); lower effort instead. State when the USER owns the code. Ask for a stand-alone report (the reader has not seen the tool calls). Review the reported diff: the report omits small changes.",
    // HARNESS WORDING, not an Anthropic snippet: a condensation of the "Communicating clearly"
    // block on Anthropic's Fable 5.2 prompting page (see the research report). It asks for a closing
    // recap, which the opus concise directive cuts, so the two stay model-specific.
    directive:
      "REPORT STRUCTURE: stand-alone, key points first.\nWrite for a reader who has not seen your tool calls or files. Put the key points in the first few sentences. Say what the thing is; do not use terms you made up during the work. Finish with a short recap: what you found, what you did, what is next.",
  }),
  "sonnet-5.5": Object.freeze({
    id: "sonnet-5.5",
    tier: "sonnet",
    effort: Object.freeze({
      default: "high",
      note: "API default is high; start agentic coding/doc work at medium; levels recalibrated vs Sonnet 5",
    }),
    promptGuidance:
      "The keep-working/no-extras directive matters most at low/medium effort. Do not append harness text after every tool result (misread as injection). Never put user text in a tool_result. For real checks require the project's tests, type-checker or build, not a syntax-only check.",
    // VERBATIM: Anthropic's snippet, "Steer initiative and scope", platform.claude.com/docs/en/
    // build-with-claude/prompt-engineering/prompting-claude-sonnet-5-5 (re-fetched 2026-12-13).
    directive:
      "Keep working until everything the user asked for is done, and only stop to ask when you can't go on without the user or before a risky step.\n\nWhen the work the user asked for is done and checked, stop and report. Don't add features, tests, files, docs, or refactors that weren't asked for. If you think one would help, mention it at the end instead of doing it.",
  }),
  "haiku-5.5": Object.freeze({
    id: "haiku-5.5",
    tier: "haiku",
    effort: Object.freeze({
      default: "medium",
      note: "low skips checks/searches and stops early in long prompts; high for strict instruction following",
    }),
    promptGuidance:
      "Keep dispatch prompts short: a long agent prompt makes it stop early at low effort. Do not rely on 'answer directly'. For code changes require a real check before 'done'. Give today's date to any search task.",
    // VERBATIM: Anthropic's snippet, "Prevent early stopping in long agent prompts",
    // platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-haiku-5-5
    // (re-fetched 2026-12-13). Not identical to Sonnet's: no blank line, "new features, docs".
    directive:
      "Keep working until everything the user asked for is done, and only stop to ask when you can't go on without the user or before a risky step.\nWhen the work the user asked for is done and checked, stop and report. Don't add new features, docs, or refactors that weren't asked for. If you think one would help, mention it at the end instead of doing it.",
  }),
});

// FAMILY, NOT VERSION. PlayDreams needs to know a model's family (opus / sonnet / haiku / fable), not
// its version: any id of a known family resolves to that family's DEFAULT profile below, so a new
// release (Opus 5.6, a future 6.x) works with no harness update. The defaults keep the 5.5-era profile
// content, so behaviour for 5.5 is unchanged. Profile data is ADVISORY (prompting); it never selects
// the model a tier runs and never changes tier resolution.
export const FAMILY_PROFILES = Object.freeze({
  opus: "opus-5.5",
  sonnet: "sonnet-5.5",
  haiku: "haiku-5.5",
  fable: "fable-5.2",
});

// OPTIONAL per-version override: "<family>-<major>.<minor>" -> a MODEL_PROFILES key of the SAME family.
// Data only, for when a benchmark later justifies version-specific guidance. None yet. An override
// changes the profile a version gets, nothing else.
export const VERSION_OVERRIDES = Object.freeze({});

// <provider prefix.>(claude-)?<family>-<major>[.-<minor>]<suffix>. The minor is 1-2 digits so a date
// suffix (-20261201) is never read as a version. Suffixes: -date, [1m], Bedrock -v1:0, Vertex @date.
// The family must start the id or follow "claude-" / a provider "x." prefix: "myopus-5-6" is no opus.
// Legacy family-last ids (claude-3-5-sonnet-...) are deliberately not parsed: no current model uses it.
const FAMILY_ID_RE =
  /^(?:[a-z0-9]+\.)*(?:claude-)?(opus|sonnet|haiku|fable)-(\d+)(?:[.-](\d{1,2}))?(?=$|[-@:[])/;

// -> { family, major, minor } for a concrete id of a known family, else null. Never throws.
export function parseModelId(model) {
  if (typeof model !== "string") return null;
  const m = FAMILY_ID_RE.exec(model.trim().toLowerCase());
  if (!m) return null;
  return { family: m[1], major: Number(m[2]), minor: m[3] === undefined ? 0 : Number(m[3]) };
}

// The family of a concrete model id, or null (a bare tier, an unknown family, junk). Never throws.
export function familyOf(model) {
  return parseModelId(model)?.family ?? null;
}

// Model-id aliases -> profile key. A bare tier ("opus") is NOT here: tier -> model is TIER_MODELS,
// kept separate so tier resolution never blurs into profile data.
// FROZEN HISTORY: the exact ids the harness knew before family resolution. A new version needs no
// entry: it resolves through VERSION_OVERRIDES / FAMILY_PROFILES.
const PROFILE_ALIASES = Object.freeze({
  "opus-5.5": "opus-5.5",
  "opus-5-5": "opus-5.5",
  "claude-opus-5-5": "opus-5.5",
  "fable-5.2": "fable-5.2",
  "fable-5-2": "fable-5.2",
  "claude-fable-5-2": "fable-5.2",
  "sonnet-5.5": "sonnet-5.5",
  "sonnet-5-5": "sonnet-5.5",
  "claude-sonnet-5-5": "sonnet-5.5",
  "haiku-5.5": "haiku-5.5",
  "haiku-5-5": "haiku-5.5",
  "claude-haiku-5-5": "haiku-5.5",
});

// -> { key, profile, via: "alias" | "override" | "family" } or null. A non-string throws, as in rankOf.
export function profileMatch(model) {
  if (typeof model !== "string") throw new TypeError(`model must be a string, got ${typeof model}`);
  if (Object.hasOwn(PROFILE_ALIASES, model)) {
    const key = PROFILE_ALIASES[model];
    return { key, profile: MODEL_PROFILES[key], via: "alias" };
  }
  const id = parseModelId(model);
  if (!id) return null;
  const ver = `${id.family}-${id.major}.${id.minor}`;
  if (Object.hasOwn(VERSION_OVERRIDES, ver)) {
    const key = VERSION_OVERRIDES[ver];
    if (Object.hasOwn(MODEL_PROFILES, key) && MODEL_PROFILES[key].tier === id.family)
      return { key, profile: MODEL_PROFILES[key], via: "override" };
  }
  const key = FAMILY_PROFILES[id.family];
  return { key, profile: MODEL_PROFILES[key], via: "family" };
}

// The profile for a concrete model, or null (a bare tier, an unknown family). Non-string throws.
export function profileFor(model) {
  return profileMatch(model)?.profile ?? null;
}
