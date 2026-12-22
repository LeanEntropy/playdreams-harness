import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import * as profiles from "./lib/model-profiles.mjs";
import {
  CONCISE_DIRECTIVE,
  CONCISE_MARKER,
  canReview,
  conciseDirective,
  currentModelFor,
  DEFAULT_REVIEW_TIER,
  directive,
  isTaskType,
  MODEL_PROFILES,
  modelFor,
  PROMPT_MODELS,
  parseCliArgs,
  profileFor,
  promptDirectiveFor,
  rankOf,
  resolveReview,
  TIER_MODELS,
  TIER_RANK,
  TIERS,
} from "./model-router.mjs";

const ALL_TIERS = ["haiku", "sonnet", "opus", "fable"];
const CLI = fileURLToPath(new URL("./model-router.mjs", import.meta.url));

// Run the CLI exactly as the doctrine documents it (no shell, so nothing is re-parsed).
function runCli(...args) {
  const r = spawnSync(process.execPath, [CLI, ...args], { windowsHide: true, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout.trim(), stderr: r.stderr.trim() };
}

// Object.prototype keys reachable by plain `obj[key]` lookup on a `{}`-literal table.
const PROTO_KEYS = ["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf"];

// Capture console.warn for the raise path (the raise is observable, not silent).
function withWarn(fn) {
  const warnings = [];
  const original = console.warn;
  console.warn = (...args) => warnings.push(args.join(" "));
  try {
    const value = fn();
    return { value, warnings };
  } finally {
    console.warn = original;
  }
}

test("task types map to tiers", () => {
  assert.equal(modelFor("gdd"), "opus");
  assert.equal(modelFor("architecture"), "opus");
  assert.equal(modelFor("plan"), "opus"); // code planning → opus
  assert.equal(modelFor("implement"), "opus"); // code authoring → opus
  assert.equal(modelFor("review"), "opus"); // reviewer tier >= author tier; implement→opus dominates
  assert.equal(modelFor("research"), "sonnet"); // web/technical research → sonnet
  assert.equal(modelFor("validation"), "haiku"); // mechanical validation → haiku
  assert.equal(modelFor("json-check"), "haiku");
});

test("tier ordering: haiku < sonnet < {opus, fable}, opus and fable are peers", () => {
  assert.ok(rankOf("haiku") < rankOf("sonnet"));
  assert.ok(rankOf("sonnet") < rankOf("opus"));
  assert.equal(rankOf("opus"), rankOf("fable"));
  assert.deepEqual(Object.keys(TIER_RANK).sort(), [...ALL_TIERS].sort());
});

test("review never resolves below the authoring tier (every author tier)", () => {
  for (const authoredBy of ALL_TIERS) {
    const model = modelFor("review", { authoredBy });
    assert.ok(
      rankOf(model) >= rankOf(authoredBy),
      `review of ${authoredBy}-authored work resolved to ${model}`,
    );
  }
});

test("no authoredBy defaults to the SAFE tier (opus), not the cheap one", () => {
  assert.equal(DEFAULT_REVIEW_TIER, "opus");
  assert.equal(modelFor("review"), "opus");
  assert.equal(resolveReview().model, "opus");
  assert.equal(resolveReview().authoredBy, null);
});

test("opus and fable may review each other (peer top tiers), both directions", () => {
  assert.equal(canReview("fable", "opus"), true);
  assert.equal(canReview("opus", "fable"), true);
  assert.equal(resolveReview({ authoredBy: "opus", prefer: "fable" }).model, "fable");
  assert.equal(resolveReview({ authoredBy: "fable", prefer: "opus" }).model, "opus");
  assert.equal(resolveReview({ authoredBy: "fable", prefer: "opus" }).raised, false);
});

test("sonnet-authored work may be reviewed by sonnet or above, never by haiku", () => {
  assert.equal(canReview("sonnet", "sonnet"), true);
  assert.equal(canReview("opus", "sonnet"), true);
  assert.equal(canReview("fable", "sonnet"), true);
  assert.equal(canReview("haiku", "sonnet"), false);
  // an explicit cheap-but-legal preference is honoured down to (not below) the author tier
  const r = resolveReview({ authoredBy: "sonnet", prefer: "sonnet" });
  assert.equal(r.model, "sonnet");
  assert.equal(r.raised, false);
});

test("sonnet must never review opus or fable output", () => {
  assert.equal(canReview("sonnet", "opus"), false);
  assert.equal(canReview("sonnet", "fable"), false);
  assert.equal(modelFor("review", { authoredBy: "opus", prefer: "sonnet" }), "opus");
  assert.equal(modelFor("review", { authoredBy: "fable", prefer: "sonnet" }), "opus");
});

test("a too-weak request is RAISED (never silently honoured) and the raise is observable", () => {
  const r = resolveReview({ authoredBy: "opus", prefer: "haiku" });
  assert.equal(r.model, "opus");
  assert.equal(r.requested, "haiku");
  assert.equal(r.raised, true);
  assert.match(r.reason, /haiku/);
  assert.match(r.reason, /opus/);
  const { value, warnings } = withWarn(() =>
    modelFor("review", { authoredBy: "opus", prefer: "haiku" }),
  );
  assert.equal(value, "opus");
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /\[model-router\]/);
});

test("an unknown tier is a programming error — it throws rather than defaulting", () => {
  assert.throws(() => rankOf("sonnett"), /unknown model tier/);
  assert.throws(() => modelFor("review", { authoredBy: "gpt-5.5" }), /unknown model tier/);
  assert.throws(() => resolveReview({ prefer: "claude-opus-5" }), /unknown model tier/);
  assert.throws(() => canReview("opus", "mystery"), /unknown model tier/);
});

test("escalation overrides to opus", () => {
  assert.equal(modelFor("implement", { escalate: true }), "opus");
  assert.equal(modelFor("review", { escalate: true }), "opus");
  // escalation still satisfies the reviewer floor for every author tier
  for (const authoredBy of ALL_TIERS) {
    const model = modelFor("review", { authoredBy, escalate: true });
    assert.ok(rankOf(model) >= rankOf(authoredBy), `${authoredBy} → ${model}`);
  }
});

test("screenshot-review keeps its cheap default but honours a declared author", () => {
  assert.equal(modelFor("screenshot-review"), "sonnet");
  assert.equal(modelFor("screenshot-review", { authoredBy: "haiku" }), "sonnet");
  assert.equal(modelFor("screenshot-review", { authoredBy: "opus" }), "opus");
});

test("non-review task types ignore authoredBy (the floor is a review rule)", () => {
  assert.equal(modelFor("research", { authoredBy: "opus" }), "sonnet");
  assert.equal(modelFor("doc-update", { authoredBy: "fable" }), "sonnet");
  assert.equal(modelFor("json-check", { authoredBy: "opus" }), "haiku");
});

test("unknown task type falls back to sonnet", () => {
  assert.equal(modelFor("mystery"), "sonnet");
});

// --- M3: rankOf must reject Object.prototype keys and non-strings ------------------------------
// `TIER_RANK[tier]` on a `{}` literal resolves inherited keys, so `rankOf("__proto__")` returned
// Object.prototype (not undefined) and never threw — and `modelFor('review',{authoredBy:'__proto__'})`
// returned the literal string "__proto__" AS THE MODEL. A non-string key coerced too (["opus"]).

test("rankOf rejects Object.prototype keys — the documented throw is unconditional", () => {
  for (const key of PROTO_KEYS) {
    assert.throws(() => rankOf(key), /unknown model tier/, key);
    assert.throws(() => modelFor("review", { authoredBy: key }), /unknown model tier/, key);
    assert.throws(() => canReview("opus", key), /unknown model tier/, key);
    assert.throws(() => resolveReview({ prefer: key }), /unknown model tier/, key);
  }
});

test("rankOf rejects non-string tiers instead of coercing them to a key", () => {
  for (const bad of [["opus"], 2, {}, true, Symbol.iterator]) {
    assert.throws(() => rankOf(bad), /unknown model tier/, String(bad));
  }
  assert.throws(() => modelFor("review", { authoredBy: ["opus"] }), /unknown model tier/);
});

test("a prototype key is never returned as a model from the task table either", () => {
  for (const key of PROTO_KEYS) assert.equal(modelFor(key), "sonnet", key);
  assert.equal(isTaskType("__proto__"), false);
  assert.equal(isTaskType("review"), true);
});

// --- M2: an unknown task type must not silently answer `sonnet` ---------------------------------

test("modelFor throws on an unknown task type when an author is declared", () => {
  // `authoredBy` IS the request to engage the floor; with a typo'd task the floor cannot apply and
  // the generic fallback would answer `sonnet` — the exact weaker-than-author outcome it prevents.
  assert.throws(() => modelFor("reveiw", { authoredBy: "opus" }), /unknown task type/);
  assert.throws(() => modelFor("reviwe", { authoredBy: "haiku" }), /unknown task type/);
  // ...but a KNOWN non-review task still just ignores authoredBy (unchanged contract), and an
  // unknown task with no author keeps the historical graceful fallback (no floor to violate).
  assert.equal(modelFor("research", { authoredBy: "opus" }), "sonnet");
  assert.equal(modelFor("validation", { authoredBy: "fable" }), "haiku");
  assert.equal(modelFor("doc-update", { authoredBy: "opus" }), "sonnet");
  assert.equal(modelFor("mystery"), "sonnet");
});

test("CLI rejects an unknown task type instead of printing a weaker tier", () => {
  const r = runCli("reveiw", "--authoredBy", "opus");
  assert.equal(r.status, 1, `expected exit 1, got ${r.status} (stdout: ${r.stdout})`);
  assert.equal(r.stdout, "", "a rejected invocation must print no tier at all");
  assert.match(r.stderr, /unknown task type/);
  assert.match(r.stderr, /reveiw/);
  for (const task of Object.keys(TIERS)) assert.ok(r.stderr.includes(task), `lists ${task}`);
});

test("CLI does not mistake a flag VALUE for the task type", () => {
  // `--authoredBy opus review` used to parse "opus" as the taskType → sonnet, exit 0.
  const r = runCli("--authoredBy", "opus", "review");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "opus");
  assert.equal(runCli("--prefer", "sonnet", "--authoredBy", "opus", "review").stdout, "opus");
  assert.equal(runCli("review", "--authoredBy", "opus").stdout, "opus");
  assert.equal(runCli("implement").stdout, "opus");
  assert.equal(runCli().stdout, "opus"); // default taskType stays `implement`
});

test("CLI surfaces bad flags and bad tiers rather than defaulting", () => {
  const missing = runCli("review", "--authoredBy");
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /missing value/);
  const swallowed = runCli("review", "--authoredBy", "--escalate");
  assert.equal(swallowed.status, 1, "a flag must never be consumed as another flag's value");
  const unknownFlag = runCli("review", "--authoredby", "opus");
  assert.equal(unknownFlag.status, 1);
  assert.match(unknownFlag.stderr, /unknown flag/);
  const badTier = runCli("review", "--authoredBy", "gpt-5.5");
  assert.equal(badTier.status, 1);
  assert.match(badTier.stderr, /unknown model tier/);
  assert.equal(badTier.stdout, "");
});

test("parseCliArgs keeps flag values out of the positional slot", () => {
  assert.deepEqual(parseCliArgs(["--authoredBy", "opus", "review"]), {
    taskType: "review",
    authoredBy: "opus",
    prefer: undefined,
    escalate: false,
  });
  assert.deepEqual(parseCliArgs(["review", "--prefer", "fable", "--escalate"]), {
    taskType: "review",
    authoredBy: undefined,
    prefer: "fable",
    escalate: true,
  });
  assert.equal(parseCliArgs([]).taskType, "implement");
  assert.throws(() => parseCliArgs(["--prefer"]), /missing value/);
  assert.throws(() => parseCliArgs(["--nope"]), /unknown flag/);
  assert.throws(() => parseCliArgs(["review", "extra"]), /unexpected argument/);
});

// --- L1 / L2: null semantics and validation under escalate -------------------------------------

test("null authoredBy means 'no declared author' everywhere (modelFor matches resolveReview)", () => {
  assert.equal(resolveReview({ authoredBy: null }).model, DEFAULT_REVIEW_TIER);
  assert.equal(modelFor("review", { authoredBy: null }), DEFAULT_REVIEW_TIER);
  assert.equal(modelFor("review", { authoredBy: undefined }), DEFAULT_REVIEW_TIER);
  assert.equal(modelFor("implement", { authoredBy: null }), "opus");
  // a null task type is still unknown-with-no-author → the graceful fallback
  assert.equal(modelFor(null), "sonnet");
});

test("escalate does not launder a typo — inputs are validated before the short-circuit", () => {
  assert.throws(() => modelFor("implement", { escalate: true, authoredBy: "gpt-5.5" }), {
    message: /unknown model tier/,
  });
  assert.throws(() => modelFor("review", { escalate: true, prefer: "claude-opus-5" }), {
    message: /unknown model tier/,
  });
  assert.throws(() => modelFor("reveiw", { escalate: true, authoredBy: "opus" }), {
    message: /unknown task type/,
  });
  // valid input under escalate is unchanged
  assert.equal(modelFor("review", { escalate: true, authoredBy: "haiku" }), "opus");
});

test("an invalid prefer surfaces on non-review tasks too (typos must not pass silently)", () => {
  assert.throws(() => modelFor("research", { prefer: "sonnett" }), /unknown model tier/);
  assert.equal(modelFor("research", { prefer: null }), "sonnet");
});

// --- the floor itself: exhaustive matrix, unchanged by any of the above -------------------------

test("EXHAUSTIVE: no author tier x prefer combination ever resolves below the author", () => {
  const violations = [];
  for (const authoredBy of ALL_TIERS) {
    for (const prefer of [...ALL_TIERS, undefined]) {
      for (const taskType of ["review", "screenshot-review"]) {
        const model = withWarn(() => modelFor(taskType, { authoredBy, prefer })).value;
        if (rankOf(model) < rankOf(authoredBy))
          violations.push(`${taskType} ${authoredBy}/${prefer} -> ${model}`);
      }
    }
  }
  assert.deepEqual(violations, []);
});

// --- Per-model profiles: how to PROMPT / WHEN to dispatch / how to HANDLE output ---------------
// Advisory data the orchestrator consumes; it never changes tier resolution (the tests above still
// hold unchanged). The concise directive is CODE, retrievable per model, not remembered prose.

const PROFILE_KEYS = [
  "id",
  "tier",
  "strengths",
  "weaknesses",
  "whenToDispatch",
  "promptGuidance",
  "outputHandling",
  "conciseDirective",
];

test("opus-5.5 profile is retrievable and carries the full structured shape", () => {
  const p = profileFor("opus-5.5");
  assert.ok(p, "expected a profile for opus-5.5");
  for (const key of PROFILE_KEYS) assert.ok(key in p, `profile is missing "${key}"`);
  assert.equal(p.id, "opus-5.5");
  assert.equal(p.tier, "opus");
  for (const listKey of ["strengths", "weaknesses", "whenToDispatch"]) {
    assert.ok(
      Array.isArray(p[listKey]) && p[listKey].length > 0,
      `${listKey} must be a non-empty array`,
    );
  }
});

test("opus-5.5 profile is reachable by its provider api id and dashed alias", () => {
  const canonical = profileFor("opus-5.5");
  assert.equal(profileFor("claude-opus-5-5"), canonical);
  assert.equal(profileFor("opus-5-5"), canonical);
});

test("an unknown model has no profile (null); a bare tier alias is not a model id; non-string throws", () => {
  assert.equal(profileFor("sonnet"), null);
  assert.equal(profileFor("opus"), null); // a tier alias is not a concrete model id
  for (const key of PROTO_KEYS) assert.equal(profileFor(key), null, key);
  assert.throws(() => profileFor(42), /must be a string/);
  assert.throws(() => profileFor(["opus-5.5"]), /must be a string/);
});

test("the concise directive is present, bottom-line-first, and refuses to trade accuracy for brevity", () => {
  const d = conciseDirective("opus-5.5");
  assert.equal(typeof d, "string");
  assert.ok(d.length > 0);
  assert.equal(d, CONCISE_DIRECTIVE);
  assert.equal(d, MODEL_PROFILES["opus-5.5"].conciseDirective);
  // outputHandling IS the injectable directive, so either field serves a dispatch.
  assert.equal(d, profileFor("opus-5.5").outputHandling);
  assert.match(d, /bottom line/i);
  assert.match(d, /accuracy|accurate/i);
});

test("conciseDirective is null for a model with no profile", () => {
  assert.equal(conciseDirective("sonnet"), null);
  assert.equal(conciseDirective("haiku"), null);
});

test("profiles are frozen so a consumer cannot mutate the shared directive", () => {
  assert.ok(Object.isFrozen(MODEL_PROFILES));
  assert.ok(Object.isFrozen(MODEL_PROFILES["opus-5.5"]));
});

test("CLI: `concise <model>` prints the injectable directive verbatim", () => {
  const r = runCli("concise", "opus-5.5");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /bottom line/i);
  assert.equal(r.stdout, CONCISE_DIRECTIVE);
});

test("CLI: `profile <model>` prints the profile as JSON", () => {
  const r = runCli("profile", "opus-5.5");
  assert.equal(r.status, 0, r.stderr);
  const parsed = JSON.parse(r.stdout);
  assert.equal(parsed.id, "opus-5.5");
  assert.equal(parsed.tier, "opus");
});

test("CLI: an unknown model fails loudly (exit 1, no stdout) for both subcommands", () => {
  const r = runCli("profile", "nope-9");
  assert.equal(r.status, 1);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /no profile/);
  const c = runCli("concise", "nope-9");
  assert.equal(c.status, 1);
  assert.equal(c.stdout, "");
});

test("CLI: the profile subcommands need exactly one model argument", () => {
  assert.equal(runCli("profile").status, 1);
  assert.equal(runCli("concise").status, 1);
  assert.equal(runCli("profile", "opus-5.5", "extra").status, 1);
});

// --- Tier -> current model binding + the directive's machine marker ----------------------------
// The concise-directive gate (hooks/concise-directive-gate.mjs) resolves a Task's `model:` tier to
// the concrete model through this map, and matches the directive's FIRST LINE as a whole line.

test("TIER_MODELS binds the opus tier to opus-5.5 and nothing else; frozen", () => {
  assert.deepEqual({ ...TIER_MODELS }, { opus: "opus-5.5" });
  assert.ok(Object.isFrozen(TIER_MODELS));
});

test("currentModelFor: tier -> current model id, null for an unbound tier or junk", () => {
  assert.equal(currentModelFor("opus"), "opus-5.5");
  for (const t of ["sonnet", "haiku", "fable", "", "opus-5.5", ...PROTO_KEYS]) {
    assert.equal(currentModelFor(t), null, t);
  }
  assert.equal(currentModelFor(undefined), null);
  assert.equal(currentModelFor(42), null);
});

test("every bound model has a profile (the tier map never points at an unknown model)", () => {
  for (const id of Object.values(TIER_MODELS)) assert.ok(profileFor(id), id);
});

test("the directive's first line is its ASCII marker, on a line of its own", () => {
  const [first, ...rest] = CONCISE_DIRECTIVE.split("\n");
  assert.equal(first, CONCISE_MARKER);
  assert.ok(rest.length > 0, "the marker must stand alone, with the body on following lines");
  assert.match(CONCISE_MARKER, /^[\x20-\x7e]+$/, "ASCII only: survives a Windows console paste");
  assert.match(CONCISE_MARKER, /bottom line first/i);
});

test("CLI: the profile subcommands do not disturb the task-type contract", () => {
  assert.equal(runCli("implement").stdout, "opus");
  assert.equal(runCli("review", "--authoredBy", "opus").stdout, "opus");
  assert.equal(runCli().stdout, "opus");
  assert.equal(runCli("research").stdout, "sonnet");
});

test("escalate steps a haiku-routed task up ONE tier (haiku → sonnet); sonnet still → opus", () => {
  for (const t of ["validation", "json-check", "file-audit"]) {
    assert.equal(modelFor(t), "haiku", t);
    assert.equal(modelFor(t, { escalate: true }), "sonnet", t);
  }
  assert.equal(modelFor("research", { escalate: true }), "opus");
  assert.equal(modelFor("doc-update", { escalate: true }), "opus");
  assert.equal(modelFor("not-a-task", { escalate: true }), "opus");
});

// --- Task 8: each Claude model gets the prompt guidance its vendor documents ----------------------
// Anthropic's published "keep working" snippets, copied from the two prompting pages
// (platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-5,
// "Steer initiative and scope"; .../prompting-claude-haiku-5-5, "Prevent early stopping in long agent
// prompts"; re-fetched 2026-12-13). The two pages differ: Sonnet's has a blank line between the
// paragraphs and "features, tests, files, docs"; Haiku's has none and "new features, docs".
const KEEP_WORKING =
  "Keep working until everything the user asked for is done, and only stop to ask when you can't go on without the user or before a risky step.";
const SONNET_SNIPPET = `${KEEP_WORKING}\n\nWhen the work the user asked for is done and checked, stop and report. Don't add features, tests, files, docs, or refactors that weren't asked for. If you think one would help, mention it at the end instead of doing it.`;
const HAIKU_SNIPPET = `${KEEP_WORKING}\nWhen the work the user asked for is done and checked, stop and report. Don't add new features, docs, or refactors that weren't asked for. If you think one would help, mention it at the end instead of doing it.`;
const NEW_PROFILES = {
  "fable-5.2": ["fable-5.2", "fable-5-2", "claude-fable-5-2"],
  "sonnet-5.5": ["sonnet-5.5", "sonnet-5-5", "claude-sonnet-5-5"],
  "haiku-5.5": ["haiku-5.5", "haiku-5-5", "claude-haiku-5-5"],
};

test("profileFor resolves every new alias: fable-5.2/fable-5-2/claude-fable-5-2, sonnet-5.5/…, haiku-5.5/… to its profile", () => {
  for (const [id, aliases] of Object.entries(NEW_PROFILES)) {
    const p = profileFor(id);
    assert.ok(p, `expected a profile for ${id}`);
    assert.equal(p.id, id);
    assert.equal(p.tier, id.split("-")[0]);
    assert.ok(Object.isFrozen(p), `${id} is frozen`);
    for (const a of aliases) assert.equal(profileFor(a), p, a);
  }
});

test("each new profile has effort.default, promptGuidance and a directive; sonnet and haiku share the keep-working directive", () => {
  const efforts = { "fable-5.2": "high", "sonnet-5.5": "high", "haiku-5.5": "medium" };
  for (const id of Object.keys(NEW_PROFILES)) {
    const p = profileFor(id);
    assert.equal(p.effort.default, efforts[id], `${id} effort.default`);
    assert.ok(typeof p.effort.note === "string" && p.effort.note.length > 0, `${id} effort.note`);
    assert.ok(typeof p.promptGuidance === "string" && p.promptGuidance.length > 0, id);
    assert.equal(typeof p.directive, "string", `${id} directive`);
    assert.equal(directive(id), p.directive, `directive(${id})`);
    assert.equal(p.conciseDirective, undefined, `${id} carries no concise directive`);
  }
  // Each is its page's snippet verbatim; both open with the same keep-working sentence.
  assert.equal(directive("sonnet-5.5"), SONNET_SNIPPET);
  assert.equal(directive("haiku-5.5"), HAIKU_SNIPPET);
  for (const id of ["sonnet-5.5", "haiku-5.5"])
    assert.equal(directive(id).split("\n")[0], KEEP_WORKING, id);
  assert.match(profileFor("sonnet-5.5").effort.note, /medium/, "medium for agentic work");
  assert.match(profileFor("haiku-5.5").promptGuidance, /short/i, "haiku: keep prompts short");
  // Fable: a stand-alone report, every "never" scoped, no "answer directly" lines.
  const fable = profileFor("fable-5.2");
  assert.match(fable.directive, /stand-alone/i);
  assert.match(fable.promptGuidance, /never/i);
  assert.match(fable.promptGuidance, /answer directly/i);
  // opus gains effort and its directive IS the concise directive.
  const opus = profileFor("opus-5.5");
  assert.ok(typeof opus.effort?.default === "string", "opus effort.default");
  assert.equal(opus.directive, CONCISE_DIRECTIVE);
  assert.equal(directive("claude-opus-5-5"), CONCISE_DIRECTIVE);
  assert.equal(directive("nope-9"), null);
  assert.equal(directive("sonnet"), null, "a bare tier is not a model id");
});

test("conciseDirective stays opus-only: claude-sonnet-5-5 and claude-fable-5-2 return null", () => {
  for (const m of ["claude-sonnet-5-5", "claude-fable-5-2", "claude-haiku-5-5", "sonnet-5.5"])
    assert.equal(conciseDirective(m), null, m);
  assert.equal(conciseDirective("claude-opus-5-5"), CONCISE_DIRECTIVE);
});

test("PROMPT_MODELS maps sonnet/haiku/fable to a profiled model; promptDirectiveFor takes a tier or an id", () => {
  assert.deepEqual(
    { ...PROMPT_MODELS },
    { sonnet: "sonnet-5.5", haiku: "haiku-5.5", fable: "fable-5.2" },
  );
  assert.ok(Object.isFrozen(PROMPT_MODELS));
  for (const [tier, id] of Object.entries(PROMPT_MODELS)) {
    assert.equal(promptDirectiveFor(tier), directive(id), tier);
    assert.equal(promptDirectiveFor(`claude-${id.replace(".", "-")}`), directive(id), id);
  }
  assert.equal(promptDirectiveFor("opus"), null, "opus is the concise gate's, not this map's");
  for (const junk of ["", "inherit", "gpt-5.6-terra", undefined, 42, ...PROTO_KEYS])
    assert.equal(promptDirectiveFor(junk), null, String(junk));
});

test("CLI: `directive <model>` prints the directive verbatim; an unknown model fails loudly", () => {
  const r = runCli("directive", "sonnet-5.5");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, SONNET_SNIPPET);
  assert.equal(runCli("directive", "opus-5.5").stdout, CONCISE_DIRECTIVE);
  const bad = runCli("directive", "nope-9");
  assert.equal(bad.status, 1);
  assert.equal(bad.stdout, "");
  assert.equal(runCli("directive").status, 1);
});

// --- Family-keyed profiles (version-free) ------------------------------------------------------
// PlayDreams needs a model's FAMILY, not its version: any id of a known family resolves to that
// family's default profile, so a new release (5.6, 6.0, ...) works with no harness update.

const NEW_VERSIONS = {
  opus: ["claude-opus-5-6", "opus-5.6", "opus-5-6", "claude-opus-6-0", "claude-opus-6"],
  sonnet: ["claude-sonnet-5-6", "sonnet-5.6", "claude-sonnet-6-0"],
  haiku: ["claude-haiku-5-6", "haiku-6.0"],
  fable: ["claude-fable-5-3", "fable-6.0"],
};

test("family: any version of a known family resolves to that family's default (5.5-era) profile", () => {
  for (const [family, ids] of Object.entries(NEW_VERSIONS)) {
    const want = MODEL_PROFILES[profiles.FAMILY_PROFILES[family]];
    assert.ok(want, `${family} has a family default`);
    assert.equal(want.tier, family);
    for (const id of ids) {
      assert.equal(profileFor(id), want, id);
      assert.equal(profiles.familyOf(id), family, id);
      assert.equal(directive(id), want.directive, id);
    }
  }
  // 5.5 behaviour is unchanged: the exact ids still resolve to the same frozen objects.
  assert.equal(profileFor("claude-opus-5-6"), profileFor("claude-opus-5-5"));
  assert.equal(profileFor("claude-sonnet-5-6"), profileFor("claude-sonnet-5-5"));
  assert.equal(conciseDirective("claude-opus-5-6"), CONCISE_DIRECTIVE);
  assert.equal(conciseDirective("claude-sonnet-5-6"), null, "sonnet owns no concise directive");
  assert.equal(promptDirectiveFor("claude-sonnet-5-6"), promptDirectiveFor("claude-sonnet-5-5"));
});

test("family: provider spellings parse (date suffix, [1m], Bedrock/Vertex forms, case, padding)", () => {
  for (const id of [
    "claude-opus-5-6-20261201",
    "claude-opus-5-6[1m]",
    "us.anthropic.claude-opus-5-6-v1:0",
    "anthropic.claude-opus-5-6",
    "claude-opus-5-6@20261201",
    "Claude-Opus-5-6",
    " claude-opus-5-6 ",
  ])
    assert.equal(profiles.familyOf(id), "opus", id);
  assert.deepEqual(profiles.parseModelId("claude-opus-5-6-20261201"), {
    family: "opus",
    major: 5,
    minor: 6,
  });
  assert.deepEqual(profiles.parseModelId("claude-opus-6"), { family: "opus", major: 6, minor: 0 });
});

test("family: unknown families, bare tiers and junk stay profile-less (never blocked, never guessed)", () => {
  for (const id of [
    "opus", // a bare tier is TIER_MODELS' business, not a concrete model
    "claude-opus", // no version
    "gpt-6.3-astra",
    "claude-mythos-5-2",
    "claude-instant-1",
    "inherit",
    "opusx-5-6",
    "myopus-5-6",
    "",
    ...PROTO_KEYS,
  ]) {
    assert.equal(profileFor(id), null, id);
    assert.equal(profiles.familyOf(id), null, id);
  }
  assert.throws(() => profileFor(42), /must be a string/);
});

test("family: VERSION_OVERRIDES is frozen data, every entry names a real profile of its own family", () => {
  assert.ok(Object.isFrozen(profiles.VERSION_OVERRIDES));
  assert.ok(Object.isFrozen(profiles.FAMILY_PROFILES));
  for (const [ver, key] of Object.entries(profiles.VERSION_OVERRIDES)) {
    assert.ok(MODEL_PROFILES[key], `${ver} -> ${key} exists`);
    assert.equal(MODEL_PROFILES[key].tier, ver.split("-")[0], ver);
  }
  // The tier maps name the family defaults, so they stay the 5.5-era ids.
  assert.equal(TIER_MODELS.opus, profiles.FAMILY_PROFILES.opus);
  for (const [tier, id] of Object.entries(PROMPT_MODELS))
    assert.equal(id, profiles.FAMILY_PROFILES[tier], tier);
});

test("CLI: profile/concise/directive accept a new version of a known family", () => {
  const c = runCli("concise", "claude-opus-5-6");
  assert.equal(c.status, 0, c.stderr);
  assert.equal(c.stdout, CONCISE_DIRECTIVE);
  assert.equal(runCli("directive", "claude-sonnet-5-6").stdout, SONNET_SNIPPET);
});
