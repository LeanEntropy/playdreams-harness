// implementer-brief: every implementer (`ROLE: impl`) dispatch gets the brief by default (plan 4.6);
// a reviewer never does; the off switch (env 0 / config enabled:false) and `BRIEF: none` inject
// nothing. Plus the digest size bound (plan 4.3).
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  BRIEF_ENV,
  BRIEF_FILES,
  briefOpen,
  buildBrief,
  GODOT_DIGEST,
  readBriefPart,
} from "../scripts/lib/implementer-brief.mjs";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { decide, markedKinds } from "./implementer-brief.mjs";
import { onSubagentStart, PENDING_DIR, recordPending } from "./memory-replay-start.mjs";
import { dispatch } from "./pretool-dispatch.mjs";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const ON = { [BRIEF_ENV]: "1" };
const NO_FLAG = {};
const OFF = { [BRIEF_ENV]: "0" };
const IMPL = "ROLE: impl\nBRIEF: implementer\nFEATURE-less story: build the jump.";
const ROLE_ONLY = "ROLE: impl\nFEATURE-less story: build the jump.";
const agent = (prompt, extra = {}) => ({
  tool_name: "Agent",
  session_id: "s1",
  tool_use_id: "toolu_brief1",
  tool_input: { subagent_type: "general-purpose", description: "Implement jump", prompt, ...extra },
});

function projectRoot(config = { engine: "godot" }) {
  const root = makeTempDir("impl-brief-");
  for (const rel of [...Object.values(BRIEF_FILES), GODOT_DIGEST]) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    copyFileSync(join(REPO, rel), join(root, rel));
  }
  writeFileSync(join(root, ".playdreams/config.json"), JSON.stringify(config));
  return root;
}

test("the marker counts only as a whole line outside a fence, and only for a known kind", () => {
  assert.deepEqual([...markedKinds("x\nBRIEF: implementer\n")], ["implementer"]);
  assert.deepEqual([...markedKinds("  BRIEF: reviewer  \r\n")], ["reviewer"]);
  assert.equal(markedKinds("use `BRIEF: implementer` here").size, 0, "mid-sentence");
  assert.equal(markedKinds("```\nBRIEF: implementer\n```\n").size, 0, "fenced");
  assert.equal(markedKinds("BRIEF: architect\nbrief: implementer").size, 0, "unknown / lower case");
  assert.equal(markedKinds("ROLE: impl\n").size, 0, "ROLE: impl is not a BRIEF marker");
  assert.deepEqual([...markedKinds("BRIEF: none\n")], ["none"]);
});

test("DEFAULT ON (plan 4.6): a ROLE: impl dispatch with no flag and no marker gets the brief", () => {
  const root = projectRoot();
  const d = decide(agent(ROLE_ONLY), { env: NO_FLAG, root });
  assert.equal(d.brief, "implementer");
  assert.ok(d.subagentContext.startsWith(briefOpen("implementer")));
  assert.equal(decide(agent(IMPL), { env: NO_FLAG, root }).brief, "implementer", "marker still ok");
  assert.deepEqual(decide(agent("build the jump"), { env: NO_FLAG, root }), { block: false });
  assert.deepEqual(decide(agent("`ROLE: impl` mid-sentence"), { env: NO_FLAG, root }), {
    block: false,
  });
});

test("pd-implementer and pd-reviewer get no brief from the hook: their agent file has it", () => {
  const root = projectRoot();
  for (const [subagent_type, prompt] of [
    ["pd-implementer", ROLE_ONLY],
    ["pd-implementer", IMPL],
    ["pd-reviewer", "ROLE: impl\nAUTHORED-BY: opus\nBRIEF: reviewer\nreview"],
  ])
    assert.deepEqual(decide(agent(prompt, { subagent_type }), { env: ON, root }), { block: false });
});

test("BRIEF: none opts one dispatch out, whatever else it declares", () => {
  const root = projectRoot();
  for (const p of [`${ROLE_ONLY}\nBRIEF: none`, `${IMPL}\nBRIEF: none`])
    assert.deepEqual(decide(agent(p), { env: ON, root }), { block: false });
});

test("flag ON: an implementer dispatch gets the implementer brief with the Godot digest", () => {
  const d = decide(agent(IMPL), { env: ON, root: projectRoot() });
  assert.equal(d.block, false);
  assert.equal(d.brief, "implementer");
  assert.ok(d.subagentContext.startsWith(briefOpen("implementer")));
  for (const must of [
    /ONE feature per run/,
    /Read your `AGENT MEMORY` block/,
    /git log/,
    /boot-smoke/,
    /Never delete, skip, loosen or weaken a test/,
    /decomposition test/,
    /git commit -m .* -- <paths>/,
    /^RESULT:$/m,
    /Godot standards digest/,
    /coding-standards\.md/,
    /template-api\.json/,
  ])
    assert.match(d.subagentContext, must);
  assert.doesNotMatch(d.subagentContext, /<!--/, "source comments are stripped");
  assert.equal(d.updatedInput, undefined, "the tool input is never rewritten");
});

test("off switch (env 0, the bench's wrapper arm): nothing is injected, whatever the marker", () => {
  const root = projectRoot();
  for (const p of [IMPL, ROLE_ONLY, "BRIEF: reviewer\nreview it"])
    assert.deepEqual(decide(agent(p), { env: OFF, root }), { block: false });
  assert.deepEqual(decide(agent(IMPL), { env: { [BRIEF_ENV]: "off" }, root }), { block: false });
});

test("the switch: config enabled:false disables, env 1 overrides it, env 0 wins over config", () => {
  const cfgOff = projectRoot({ engine: "godot", implementerBrief: { enabled: false } });
  assert.deepEqual(decide(agent(ROLE_ONLY), { env: NO_FLAG, root: cfgOff }), { block: false });
  assert.equal(decide(agent(ROLE_ONLY), { env: ON, root: cfgOff }).brief, "implementer");
  const cfgOn = projectRoot({ engine: "godot", implementerBrief: { enabled: true } });
  assert.equal(decide(agent(ROLE_ONLY), { env: NO_FLAG, root: cfgOn }).brief, "implementer");
  assert.deepEqual(decide(agent(ROLE_ONLY), { env: OFF, root: cfgOn }), { block: false });
});

test("a reviewer dispatch NEVER gets the implementer brief", () => {
  const root = projectRoot();
  const authored = decide(agent(`ROLE: impl\nAUTHORED-BY: opus\nBRIEF: implementer\nreview`), {
    env: ON,
    root,
  });
  assert.equal(authored.subagentContext, undefined);
  assert.equal(authored.warn, true);
  const labelled = decide(agent(IMPL, { description: "Review the jump feature" }), {
    env: ON,
    root,
  });
  assert.equal(labelled.subagentContext, undefined);
  const roleOnly = decide(agent("ROLE: impl\nAUTHORED-BY: opus\nreview the diff"), {
    env: ON,
    root,
  });
  assert.deepEqual(roleOnly, { block: false }, "ROLE: impl on a reviewer selects nothing");
  const labelledRole = decide(agent(ROLE_ONLY, { description: "Review the jump feature" }), {
    env: NO_FLAG,
    root,
  });
  assert.deepEqual(labelledRole, { block: false }, "a review-labelled ROLE: impl gets nothing");
});

test("BRIEF: reviewer gets the separate reviewer brief: diff + contract, never the author's conclusion", () => {
  const d = decide(agent("ROLE: impl\nAUTHORED-BY: opus\nBRIEF: reviewer\nreview"), {
    env: ON,
    root: projectRoot(),
  });
  assert.equal(d.brief, "reviewer");
  assert.match(d.subagentContext, /diff and the feature contract/);
  assert.match(d.subagentContext, /author's summary, hand-back or conclusion/);
  assert.doesNotMatch(
    d.subagentContext,
    /IMPLEMENTER BRIEF|Godot standards digest|ONE feature per run/,
  );
});

test("both markers, or a prompt that already carries the brief (Codex paste): nothing added", () => {
  const root = projectRoot();
  const both = decide(agent("BRIEF: implementer\nBRIEF: reviewer\n"), { env: ON, root });
  assert.equal(both.subagentContext, undefined);
  assert.equal(both.warn, true);
  const carried = `${IMPL}\n\n${buildBrief("implementer", { root })}`;
  assert.deepEqual(decide(agent(carried), { env: ON, root }), { block: false });
});

test("another engine: the implementer brief points at that engine's coding standards", () => {
  const d = decide(agent(IMPL), { env: ON, root: projectRoot({ engine: "unity" }) });
  assert.match(d.subagentContext, /engines\/unity\/agent-extensions\/coding-standards\.md/);
  assert.doesNotMatch(d.subagentContext, /Godot standards digest/);
});

test("non-dispatch tools and an unreadable root never throw and never inject", () => {
  assert.deepEqual(decide({ tool_name: "Read", tool_input: {} }, { env: ON }), { block: false });
  const d = decide(agent(IMPL), { env: ON, root: join(makeTempDir("impl-brief-empty-"), "none") });
  assert.deepEqual(d, { block: false });
});

test("delivery: the brief rides the pending entry and reaches the subagent at SubagentStart", () => {
  const root = projectRoot();
  const d = decide(agent(IMPL), { env: ON, root });
  recordPending(agent(IMPL), { root, context: [d.subagentContext] });
  const s = onSubagentStart({ session_id: "s1", agent_type: "general-purpose" }, { root });
  assert.ok(s.additionalContext.includes(briefOpen("implementer")));
});

test("end to end through pretool-dispatch: implementer on by default, reviewer never, env 0 nothing", () => {
  const prev = process.env[BRIEF_ENV];
  const sid = `brief-${process.pid}-${Date.now()}`;
  const run = (prompt, description) => {
    const p = agent(prompt, { description });
    const r = dispatch({
      ...p,
      session_id: sid,
      tool_use_id: `toolu_${Math.random().toString(36).slice(2, 10)}`,
    });
    assert.equal(r.block, false);
    assert.equal(r.updatedInput, undefined);
    return (
      onSubagentStart({ session_id: sid, agent_type: "general-purpose" }, { root: REPO })
        .additionalContext ?? ""
    );
  };
  try {
    delete process.env[BRIEF_ENV];
    assert.ok(run(ROLE_ONLY, "Implement jump").includes(briefOpen("implementer")), "no flag: on");
    assert.ok(run(IMPL, "Implement jump").includes(briefOpen("implementer")));
    const rev = run("ROLE: impl\nAUTHORED-BY: opus\nBRIEF: implementer\nreview", "Review jump");
    assert.ok(!rev.includes(briefOpen("implementer")), "reviewer: no implementer brief");
    process.env[BRIEF_ENV] = "0";
    assert.ok(!run(ROLE_ONLY, "Implement jump").includes("BRIEF (harness"), "env 0: no brief");
  } finally {
    if (prev === undefined) delete process.env[BRIEF_ENV];
    else process.env[BRIEF_ENV] = prev;
  }
  assert.equal(existsSync(join(REPO, PENDING_DIR, sid)), false, "nothing left behind");
});

// SIZE BOUND (plan 4.3). The implementer start context was 21,319 estimated tokens
// (harness-dev/bench/start-context.json, ceil(chars/4)); the digest must stay a digest.
test("size: the injected implementer brief stays within 1,500 estimated tokens, its digest 1,000", () => {
  const est = (s) => Math.ceil(s.length / 4);
  const digest = readBriefPart(REPO, GODOT_DIGEST);
  assert.ok(est(digest) > 300, `digest is non-trivial (${est(digest)} tok)`);
  assert.ok(est(digest) <= 1000, `digest ${est(digest)} tok > 1,000`);
  const impl = buildBrief("implementer", { root: REPO });
  assert.ok(est(impl) <= 1500, `implementer brief ${est(impl)} tok > 1,500`);
  assert.ok(est(buildBrief("reviewer", { root: REPO })) <= 800, "reviewer brief over 800 tok");
});

test("the reviewer brief carries the report-every-issue clause", () => {
  const d = decide(agent("ROLE: impl\nAUTHORED-BY: opus\nBRIEF: reviewer\nreview"), {
    env: ON,
    root: projectRoot(),
  });
  assert.equal(d.brief, "reviewer");
  assert.ok(
    d.subagentContext.includes(
      "Report every issue you find, with its severity and confidence; do not drop findings by severity: filtering happens later.",
    ),
  );
});
