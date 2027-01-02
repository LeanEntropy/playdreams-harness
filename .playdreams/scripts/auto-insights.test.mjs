import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { dispatch } from "../hooks/pretool-dispatch.mjs";
import {
  fileSubagentInsights,
  finalMessageOf,
  MAX_PER_MESSAGE,
  OBSERVATION_CAP,
  observeBypass,
  parseInsightLines,
} from "./auto-insights.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { HARNESS_INSIGHTS } from "./paths.mjs";

const rows = (root) => {
  const p = join(root, HARNESS_INSIGHTS);
  return existsSync(p) ? readFileSync(p, "utf8").split("\n").filter(Boolean).map(JSON.parse) : [];
};
const bash = (command, cwd, session_id = "s1") => ({
  tool_name: "Bash",
  tool_input: { command },
  cwd,
  session_id,
});

function project() {
  const root = makeTempDir("pd-autoins-");
  writeFileSync(
    join(root, "rc_flux.mjs"),
    'await fetch("https://api.runcomfy.net/prod/v1/models/blackforestlabs/flux-3/image-edit")\n',
  );
  return root;
}

test("5 bypass calls in a session file exactly 1 tool-gap insight, without the command", () => {
  const root = project();
  for (let i = 0; i < 5; i++) observeBypass(bash("node rc_flux.mjs --seed 42", root), { root });
  const r = rows(root);
  assert.equal(r.length, 1);
  assert.equal(r[0].category, "tool-gap");
  assert.match(r[0].observation, /runcomfy.*blackforestlabs\/flux-3\/image-edit/);
  assert.doesNotMatch(JSON.stringify(r[0]), /rc_flux|--seed/);
});

test("a non-matching command writes nothing (no insight file, no seen file, mtimes unchanged)", () => {
  const root = project();
  observeBypass(bash("node rc_flux.mjs", root), { root });
  const files = [
    join(root, HARNESS_INSIGHTS),
    join(root, ".playdreams/var/state/auto-insights-seen.json"),
  ];
  const before = files.map((f) => statSync(f).mtimeMs);
  for (const c of ["ls", "git status", "node build.mjs", "grep runcomfy.net x"])
    observeBypass(bash(c, root, "s2"), { root });
  assert.deepEqual(
    files.map((f) => statSync(f).mtimeMs),
    before,
  );
  const fresh = makeTempDir("pd-autoins-empty-");
  observeBypass(bash("ls -la", fresh), { root: fresh });
  assert.equal(existsSync(join(fresh, ".playdreams")), false);
});

test("the dispatcher runs the observer on Bash; it files only when art-bypass is downgraded to warn", () => {
  const root = project();
  const prev = process.env.HARNESS_PROJECT_DIR;
  process.env.HARNESS_PROJECT_DIR = root;
  try {
    // Default: art-bypass-gate (before the observer) denies, so nothing is filed.
    const denied = dispatch(bash("node rc_flux.mjs", root));
    assert.equal(denied.block, true);
    assert.equal(denied.gate, "art-bypass-gate");
    assert.equal(rows(root).length, 0);
    mkdirSync(join(root, ".playdreams"), { recursive: true });
    writeFileSync(
      join(root, ".playdreams", "config.json"),
      JSON.stringify({ artRegistry: { bypass: "warn" } }),
    );
    const r = dispatch(bash("node rc_flux.mjs", root));
    assert.equal(r.block, false);
    assert.equal(rows(root).length, 1);
  } finally {
    if (prev === undefined) delete process.env.HARNESS_PROJECT_DIR;
    else process.env.HARNESS_PROJECT_DIR = prev;
  }
});

test("insight: lines parse with category, fallback, caps and control-char stripping", () => {
  const text = [
    "Done. nextSteps:",
    "- insight: [doc-accuracy] _art-direction.md omits the tile base step",
    "- `insight: [made-up] the export preset path is wrong on macOS`",
    `insight: [gotcha] evil\u0007 bell\u001b[31m red ${"x".repeat(1000)}`,
    "insight: [doc-accuracy] _art-direction.md omits the tile base step",
    "not an insight: line",
  ].join("\n");
  const r = parseInsightLines(text);
  assert.equal(r.length, 3);
  assert.equal(r[0].category, "doc-accuracy");
  assert.equal(r[1].category, "friction");
  assert.doesNotMatch(r[2].observation, /\p{Cc}/u);
  assert.ok(r[2].observation.length <= OBSERVATION_CAP);
  const many = Array.from({ length: 20 }, (_, i) => `insight: [friction] distinct thing ${i}`);
  assert.equal(parseInsightLines(many.join("\n")).length, MAX_PER_MESSAGE);
});

test("SubagentStop: two insight lines -> 2 insights, deduped on a repeat", () => {
  const root = makeTempDir("pd-autoins-sub-");
  const msg =
    "Result.\ninsight: [friction] wrapper lacks the export step\ninsight: [gotcha] gopeak needs GODOT_BIN as an OS var";
  const payload = { session_id: "s1", last_assistant_message: msg };
  assert.equal(fileSubagentInsights(payload, { root }).length, 2);
  assert.equal(fileSubagentInsights({ ...payload, session_id: "s2" }, { root }).length, 0);
  assert.equal(rows(root).length, 2);
});

test("the final message falls back to the subagent transcript tail", () => {
  const dir = makeTempDir("pd-autoins-tx-");
  const tp = join(dir, "agent-x.jsonl");
  const line = (type, text) =>
    JSON.stringify({ type, message: { content: [{ type: "text", text }] } });
  writeFileSync(
    tp,
    `${line("user", "insight: [friction] from the user, not the agent")}\n${line("assistant", "final\ninsight: [friction] ok")}\n`,
  );
  assert.equal(finalMessageOf({ agent_transcript_path: tp }), "final\ninsight: [friction] ok");
  assert.equal(finalMessageOf({ agent_transcript_path: join(dir, "missing.jsonl") }), "");
});
