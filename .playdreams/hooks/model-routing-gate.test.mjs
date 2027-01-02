// The reviewer-floor gate: it must block the one case it exists for, and pass EVERYTHING else.
// Most of this file is fail-open coverage, on purpose — a routing gate that false-blocks a
// legitimate dispatch is worse than one that misses a violation, so each ambiguity has a test.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  decide,
  declaredAuthorTier,
  floorCheck,
  floorVerdict,
  isReviewDispatch,
} from "./model-routing-gate.mjs";

const task = (tool_input) => ({ tool_name: "Task", tool_input });

// A realistic review dispatch: the wrapper's own vocabulary. The declaration is a LINE — the
// quoted CLI example on the line above it is documentation and declares nothing.
const reviewPrompt = (tier) =>
  `Review the diff (resolved via model-router.mjs review --authoredBy ${tier}).\nAUTHORED-BY: ${tier}\nReport by severity.`;

// ── the violation blocks ──────────────────────────────────────────────────────

test("blocks sonnet reviewing opus-authored code, naming the correct tier", () => {
  const d = decide(
    task({
      subagent_type: "general-purpose",
      model: "sonnet",
      description: "Code review of the mahjong deal",
      prompt: reviewPrompt("opus"),
    }),
  );
  assert.equal(d.block, true);
  assert.match(d.reason, /BLOCKED \(model-routing\)/);
  assert.match(d.reason, /AUTHORED-BY: opus/);
  assert.match(d.reason, /Correct tier: opus/);
  assert.match(d.reason, /model-router\.mjs review --authoredBy opus/);
});

test("blocks haiku reviewing sonnet-authored code (correct tier is the router's answer, opus)", () => {
  const d = decide(
    task({ model: "haiku", description: "review the fix", prompt: "AUTHORED-BY: sonnet" }),
  );
  assert.equal(d.block, true);
  // resolveReview raises to the house default when it clears the floor — not merely to `sonnet`.
  assert.match(d.reason, /Correct tier: opus/);
});

test("blocks sonnet reviewing fable-authored code (fable is a top tier, peer of opus)", () => {
  const d = decide(
    task({ model: "sonnet", description: "reviewer pass", prompt: "AUTHORED-BY: fable" }),
  );
  assert.equal(d.block, true);
  assert.match(d.reason, /AUTHORED-BY: fable/);
});

test("blocks when only the subagent_type carries the review label", () => {
  const d = decide(
    task({
      subagent_type: "feature-dev:code-reviewer",
      model: "sonnet",
      description: "second pass",
      prompt: "AUTHORED-BY: opus",
    }),
  );
  assert.equal(d.block, true);
});

test("blocks when only the prompt asks for the reviewer brief", () => {
  const d = decide(
    task({
      model: "sonnet",
      description: "second pass",
      prompt: "look over the diff\nBRIEF: reviewer\nAUTHORED-BY: opus",
    }),
  );
  assert.equal(d.block, true);
});

test("the deny names the escape hatch for a non-review dispatch", () => {
  const d = decide(task({ model: "sonnet", description: "review", prompt: "AUTHORED-BY: opus" }));
  assert.match(d.reason, /remove the `AUTHORED-BY: <tier>` line/);
});

// ── the correct dispatch passes ───────────────────────────────────────────────

test("allows opus reviewing opus-authored code (equal tier satisfies the floor)", () => {
  assert.equal(
    decide(task({ model: "opus", description: "review", prompt: reviewPrompt("opus") })).block,
    false,
  );
});

test("allows fable reviewing opus-authored code (peers: either may review the other)", () => {
  assert.equal(
    decide(task({ model: "fable", description: "review", prompt: reviewPrompt("opus") })).block,
    false,
  );
});

test("allows opus reviewing fable-authored code", () => {
  assert.equal(
    decide(task({ model: "opus", description: "review", prompt: reviewPrompt("fable") })).block,
    false,
  );
});

test("allows a stronger-than-required reviewer (opus over sonnet-authored)", () => {
  assert.equal(
    decide(task({ model: "opus", description: "review", prompt: reviewPrompt("sonnet") })).block,
    false,
  );
});

// ── every fail-open path ──────────────────────────────────────────────────────

test("fails open: not a Task call", () => {
  assert.equal(
    decide({
      tool_name: "Write",
      tool_input: { model: "sonnet", description: "review", prompt: "AUTHORED-BY: opus" },
    }).block,
    false,
  );
});

test("fails open: no model declared (inherit)", () => {
  assert.equal(decide(task({ description: "review", prompt: reviewPrompt("opus") })).block, false);
});

test("fails open: model is a full model id, not a router tier alias", () => {
  assert.equal(
    decide(task({ model: "claude-sonnet-5", description: "review", prompt: reviewPrompt("opus") }))
      .block,
    false,
  );
  assert.equal(
    decide(task({ model: "inherit", description: "review", prompt: reviewPrompt("opus") })).block,
    false,
  );
});

test("fails open: no declaration at all", () => {
  assert.equal(
    decide(
      task({
        model: "sonnet",
        description: "review the diff",
        prompt: "Review the changed files and report by severity.",
      }),
    ).block,
    false,
  );
});

test("fails open: the declaration written with a placeholder rather than a tier", () => {
  // How every doc — doctrine, wrapper, this gate's own header — writes it.
  const prompt = "State the author tier as `AUTHORED-BY: <tier>` on its own line.";
  assert.equal(declaredAuthorTier(prompt), null);
  assert.equal(decide(task({ model: "sonnet", description: "review", prompt })).block, false);
});

test("fails open: the token mid-sentence, inline-backticked, or fenced declares nothing", () => {
  // Each of these is DOCUMENTATION about the declaration. Only a bare, whole line is a
  // declaration — which is why prose cannot accidentally engage the gate.
  for (const prompt of [
    "The dispatch said AUTHORED-BY: opus and that engaged the floor.",
    "Write `AUTHORED-BY: opus` on its own line.",
    "Example:\n```\nAUTHORED-BY: opus\n```\nThat is the form.",
    "Example:\n~~~text\n  AUTHORED-BY: opus\n~~~\ndone.",
    "AUTHORED-BY: opus is how you say it",
    "> AUTHORED-BY: opus",
  ]) {
    assert.equal(declaredAuthorTier(prompt), null, prompt);
    assert.equal(decide(task({ model: "haiku", description: "review", prompt })).block, false);
  }
});

test("fails open: destructured shorthand modelFor('review',{authoredBy}) declares nothing", () => {
  const prompt = "resolve via modelFor('review',{authoredBy}) before dispatching";
  assert.equal(declaredAuthorTier(prompt), null);
  assert.equal(decide(task({ model: "sonnet", description: "review", prompt })).block, false);
});

test("fails open: two DIFFERENT tiers declared is ambiguous (a doc quoting examples)", () => {
  const prompt = "AUTHORED-BY: opus\nor for a lighter pass\nAUTHORED-BY: sonnet";
  assert.equal(declaredAuthorTier(prompt), null);
  assert.equal(
    decide(task({ model: "haiku", description: "review the router docs", prompt })).block,
    false,
  );
});

test("declares once when the same tier appears several times", () => {
  assert.equal(declaredAuthorTier("AUTHORED-BY: opus\nthe diff\n   AUTHORED-BY: opus"), "opus");
});

test("fails open: the declared value is not a tier name", () => {
  assert.equal(declaredAuthorTier("do not delete the `authoredBy` explanation"), null);
  assert.equal(declaredAuthorTier("AUTHORED-BY: gpt-5.6-sol"), null);
  assert.equal(declaredAuthorTier("AUTHORED-BY: the implementer"), null);
  assert.equal(declaredAuthorTier("authored-by: opus"), null); // the token is upper-case only
});

test("an implementation dispatch is not gated unless it DECLARES a review (one shared predicate, review fix #9)", () => {
  const impl = (prompt) =>
    decide(task({ model: "sonnet", description: "Implement the tile-deal system", prompt }));
  assert.equal(impl("Follow the wrapper.\nThe review resolves later.").block, false);
  assert.equal(impl("Follow the wrapper.\nROLE: impl").block, false);
  // A whole AUTHORED-BY line is the deliberate review declaration feature-dispatch-gate admits
  // reviews on; the floor must hold for the same set, or an author-marked review bypasses it.
  assert.equal(impl("Follow the wrapper.\nAUTHORED-BY: opus").block, true);
});

test("fails open: a harness-dev dispatch about the reviewer floor is not a review dispatch", () => {
  // The exact shape that would false-block if review intent were read from the prompt body.
  const prompt =
    "Make the reviewer floor structural. The router resolves modelFor('review', { authoredBy: 'opus' }) and a review must never be weaker. Add tests.";
  assert.equal(isReviewDispatch({ description: "Make model routing a gate", prompt }), false);
  assert.equal(
    decide(task({ model: "sonnet", description: "Make model routing a gate", prompt })).block,
    false,
  );
});

test("THE REGRESSION: quoting the doctrine's own CLI example declares nothing", () => {
  // `.playdreams/harness-doctrine.md` § Model routing literally contains this line. A review
  // dispatch that pastes the doctrine — reviewing the routing docs themselves, say — while
  // legitimately running sonnet over sonnet-authored text used to be DENIED, and the documented
  // escape was to edit the source material. A gate that false-blocks real work is worse than no
  // gate: the declaration must be something the orchestrator states DELIBERATELY.
  const prompt = [
    "Review the routing docs. The doctrine says:",
    "```bash",
    "node .playdreams/scripts/model-router.mjs review --authoredBy opus   # the reviewer floor",
    "```",
    "Check the wording against the router's behaviour.",
  ].join("\n");
  assert.equal(declaredAuthorTier(prompt), null);
  assert.equal(
    decide(task({ model: "sonnet", description: "review the routing docs", prompt })).block,
    false,
  );
});

test("the deliberate declaration line engages the floor", () => {
  const prompt =
    "Review the diff over the tile-deal system.\nAUTHORED-BY: opus\nReport by severity.";
  assert.equal(declaredAuthorTier(prompt), "opus");
  const d = decide(task({ model: "sonnet", description: "code review", prompt }));
  assert.equal(d.block, true);
  assert.match(d.reason, /Correct tier: opus/);
});

test("fails open: malformed / empty payloads", () => {
  for (const p of [
    undefined,
    null,
    {},
    { tool_name: "Task" },
    { tool_name: "Task", tool_input: null },
  ]) {
    assert.equal(decide(p).block, false);
  }
});

test("fails open: prototype-pollution-shaped tier names throw inside and are swallowed", () => {
  assert.equal(declaredAuthorTier("AUTHORED-BY: __proto__"), null);
  assert.equal(
    decide(task({ model: "__proto__", description: "review", prompt: "AUTHORED-BY: opus" })).block,
    false,
  );
  assert.equal(
    decide(task({ model: "sonnet", description: "review", prompt: "AUTHORED-BY: constructor" }))
      .block,
    false,
  );
});

test("fails open: a project-owned router lacking the floor API disables the gate entirely", () => {
  // The mixed-version case: an old seeded model-router.mjs beside an updated harness. The gate
  // cannot name a correct tier, so it must not exist here — never crash, never guess.
  const violating = task({ model: "sonnet", description: "review", prompt: "AUTHORED-BY: opus" });
  assert.equal(decide(violating, null).block, false);
  assert.equal(decide(violating, {}).block, false);
  assert.equal(declaredAuthorTier("AUTHORED-BY: opus", null), null);
});

test("fails open: non-string model / prompt fields", () => {
  assert.equal(
    decide(task({ model: ["sonnet"], description: "review", prompt: "AUTHORED-BY: opus" })).block,
    false,
  );
  assert.equal(decide(task({ model: "sonnet", description: "review", prompt: 42 })).block, false);
});

// ── THE UNDECLARED CASE: unverifiable, not a silent pass ──────────────────────
// Before the verdict contract, a review dispatch that declared nothing returned the same bare
// `{block:false}` as one that declared and cleared the floor, so doctrine's "hook-enforced, not
// remembered" was true only of dispatches that volunteered. These tests fail on that version.

test("an undeclared REVIEW dispatch is UNVERIFIABLE and says so — it is not a silent pass", () => {
  const d = decide(
    task({
      model: "sonnet",
      description: "Code review of the deal",
      prompt: "Review the diff and report by severity.",
    }),
  );
  assert.equal(d.block, false, "it must still proceed — a false block on real work is worse");
  assert.equal(d.warn, true, "and it must be VISIBLE through the dispatcher's advisory channel");
  assert.match(d.reason, /UNVERIFIABLE \(model-routing\)/);
  assert.match(
    d.reason,
    /AUTHORED-BY: <tier>/,
    "the note names the one line that makes it checkable",
  );
  assert.equal(d.verdict.status, "unverifiable");
  assert.equal(d.verdict.checked, 0, "nothing was compared");
  assert.equal(d.verdict.of, 1, "and the denominator says what SHOULD have been");
});

test("a declared dispatch that clears the floor is a PASS with its census, not the same answer as silence", () => {
  const d = decide(task({ model: "opus", description: "review", prompt: "AUTHORED-BY: sonnet" }));
  assert.equal(d.block, false);
  assert.equal(d.warn, undefined, "a real pass raises no advisory");
  assert.equal(d.verdict.status, "pass");
  assert.equal(d.verdict.checked, 1);
});

test("a non-review Task stays SILENT — `absent` is not `unverifiable`, or every dispatch gets a note", () => {
  const d = decide(
    task({ model: "sonnet", description: "implement the deal", prompt: "Build it." }),
  );
  assert.equal(d.block, false);
  assert.equal(d.warn, undefined);
  assert.equal(d.verdict.status, "absent", "the floor has no subject in this payload");
});

test("floorVerdict distinguishes all four states, and only one of them is a pass", () => {
  const states = [
    [{ tool_name: "Read", tool_input: {} }, "absent"],
    [task({ model: "sonnet", description: "implement", prompt: "x" }), "absent"],
    [task({ model: "sonnet", description: "review", prompt: "x" }), "unverifiable"],
    [task({ model: "opus", description: "review", prompt: "AUTHORED-BY: opus" }), "pass"],
    [task({ model: "sonnet", description: "review", prompt: "AUTHORED-BY: opus" }), "fail"],
  ];
  for (const [payload, want] of states)
    assert.equal(floorVerdict(payload).status, want, JSON.stringify(payload));
});

test("a new-version full id behaves exactly like its 5.5 counterpart (fails open, never a new block)", () => {
  for (const [neu, old] of [
    ["claude-sonnet-5-6", "claude-sonnet-5-5"],
    ["claude-opus-5-6", "claude-opus-5-5"],
    ["claude-opus-6-0", "claude-opus-5-5"],
  ]) {
    const p = (model) => task({ model, description: "review", prompt: reviewPrompt("opus") });
    assert.deepEqual(decide(p(neu)).block, decide(p(old)).block, neu);
    assert.equal(decide(p(neu)).block, false, neu);
  }
});

const PASS = { ok: true, rankChecked: true, reason: null };
test("floorCheck: a full id of a known family ranks as its family; unknown families are still not tiers", () => {
  assert.deepEqual(floorCheck("claude-opus-5-6", "opus"), PASS);
  assert.deepEqual(floorCheck("claude-opus-5-5", "fable"), PASS, "peers");
  assert.deepEqual(floorCheck("us.anthropic.claude-sonnet-5-6-v1:0", "sonnet"), PASS);
  const below = floorCheck("claude-sonnet-5-6", "opus");
  assert.equal(below.ok, false);
  assert.match(below.reason, /reviewer floor[\s\S]*claude-sonnet-5-6/);
  assert.match(below.reason, /Correct tier: opus/);
  for (const model of ["gpt-6.3-astra", "claude-mythos-5-2", "inherit", ""])
    assert.match(floorCheck(model, "opus").reason, /not a router tier/, model);
  assert.equal(floorCheck("opus", "opus").ok, true, "tier aliases unchanged");
});

// ── a model the project's own `routing` setting names ─────────────────────────

const ROUTING = { implement: "my-model-2.1", review: "my-model-2.1", plan: "claude-sonnet-5-6" };
const review = (model, author) =>
  task({ model, description: "review the fix", prompt: `AUTHORED-BY: ${author}` });

test("a review by or of a named model with no known rank goes ahead, warns, and is not a pass", () => {
  for (const [model, author] of [
    ["my-model-2.1", "opus"],
    ["opus", "my-model-2.1"],
    ["haiku", "my-model-2.1"],
  ]) {
    const d = decide(review(model, author), undefined, ROUTING);
    assert.equal(d.block, false, `${model} reviews ${author}`);
    assert.equal(d.warn, true);
    assert.match(d.reason, /rank not checked/);
    assert.equal(d.verdict.status, "unverifiable");
    const floor = floorCheck(model, author, undefined, ROUTING);
    assert.equal(floor.ok, true);
    assert.equal(floor.rankChecked, false);
  }
});

test("a name the setting does not use is still refused, and known models keep their floor", () => {
  assert.equal(floorCheck("other-model", "opus", undefined, ROUTING).ok, false);
  assert.equal(floorCheck("opus", "other-model", undefined, ROUTING).ok, false);
  assert.equal(floorCheck("my-model-2.1", "opus", undefined, {}).ok, false, "no setting, no pass");
  assert.equal(floorCheck("my-model-2.1", "opus").ok, false, "this repo's own setting is empty");
  assert.equal(decide(review("sonnet", "opus"), undefined, ROUTING).block, true);
  // A full id the setting names ranks as its family, on both sides.
  assert.equal(decide(review("claude-sonnet-5-6", "opus"), undefined, ROUTING).block, true);
  assert.equal(decide(review("haiku", "claude-sonnet-5-6"), undefined, ROUTING).block, true);
  assert.equal(
    floorVerdict(review("sonnet", "claude-sonnet-5-6"), undefined, ROUTING).status,
    "pass",
  );
});
