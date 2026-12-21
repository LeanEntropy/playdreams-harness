// The hand-back RESULT block: what passes, what is rejected, and which dispatches owe it.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkHandback,
  checkHandbacks,
  fixItMessage,
  owesResultBlock,
  parseResultBlock,
  TEMPLATE,
} from "./handback-block.mjs";
import { makeTempDir, spawnEnvForTests } from "./test-tmp.mjs";

const COMPLETE = [
  "Added the pause menu and its test.",
  "",
  "RESULT:",
  "status: done",
  "artifacts: scenes/ui/pause.tscn, scripts/ui/pause.gd",
  "evidence: .playdreams/var/state/feature-verify.json, tests/test_pause.gd (12/12 pass)",
  "questions: none",
].join("\n");

test("a complete block passes", () => {
  const r = checkHandback(COMPLETE);
  assert.equal(r.ok, true, r.problems.join("; "));
  assert.equal(r.block.status, "done");
});

test("a fenced, bulleted block passes too (cheap to satisfy)", () => {
  const text =
    "Done.\n```\nRESULT:\n- status: blocked\n- artifacts: none\n- evidence: none\n- questions: which save slot wins?\n```";
  assert.equal(checkHandback(text).ok, true);
});

test("negative control: the template copied unfilled is rejected as a placeholder", () => {
  const r = checkHandback(`Work complete.\n\n${TEMPLATE}`);
  assert.equal(r.ok, false);
  assert.equal(r.kind, "placeholder");
  assert.ok(r.problems.some((p) => p.includes("'artifacts:' is still a placeholder")));
  assert.ok(r.problems.some((p) => p.includes("'status:' must be one of")));
});

test("negative control: filler words are placeholders", () => {
  const r = checkHandback("RESULT:\nstatus: done\nartifacts: TBD\nevidence: ...\nquestions: none");
  assert.equal(r.kind, "placeholder");
  assert.equal(r.problems.length, 2);
});

test("negative control: an idle acknowledgement with no report is flagged", () => {
  const r = checkHandback("Understood — I'll get started on this now.");
  assert.equal(r.ok, false);
  assert.equal(r.kind, "idle");
  assert.match(fixItMessage(r), /idle acknowledgement/);
});

test("negative control: an empty return and a long report with no block are rejected", () => {
  assert.equal(checkHandback("   \n").kind, "empty");
  const long = "I changed several files and ran the tests, which all pass. ".repeat(4);
  assert.equal(checkHandback(long).kind, "missing");
});

test("missing keys, a bad status and done-without-evidence are each named", () => {
  const r = checkHandback("RESULT:\nstatus: finished\nartifacts: a.gd");
  assert.equal(r.kind, "invalid");
  assert.deepEqual(r.problems, [
    "'evidence:' is missing",
    "'questions:' is missing",
    "'status:' must be one of done, partial, blocked (got \"finished\")",
  ]);
  const d = checkHandback(
    "RESULT:\nstatus: done\nartifacts: a.gd\nevidence: none\nquestions: none",
  );
  assert.match(d.problems[0], /'status: done' needs evidence/);
});

test("the LAST block counts; any valid text of several passes", () => {
  const twice = `${TEMPLATE}\n\n${COMPLETE}`;
  assert.equal(parseResultBlock(twice).status, "done");
  assert.equal(checkHandbacks(["Report sent.", COMPLETE]).ok, true);
  assert.equal(checkHandbacks([]).kind, "empty");
});

test("the fix-it message names the problem and carries the template", () => {
  const m = fixItMessage(checkHandback(""));
  assert.match(m, /^Hand-back rejected: the return is empty\./);
  assert.ok(m.includes(TEMPLATE));
});

test("scope: only a ROLE: or HANDBACK: required line outside a fence owes the block", () => {
  assert.equal(owesResultBlock("Implement it.\nROLE: impl\n"), true);
  assert.equal(owesResultBlock("ROLE: architect"), true);
  assert.equal(owesResultBlock("Research X.\nHANDBACK: required"), true);
  assert.equal(owesResultBlock("Find where X lives."), false); // an Explore-style search
  assert.equal(owesResultBlock("the role: impl line"), false);
  assert.equal(owesResultBlock("```\nROLE: impl\n```"), false);
  assert.equal(owesResultBlock("declare `ROLE: <role>` on its own line"), false);
  assert.equal(owesResultBlock(""), false);
});

test("the wrapper's hand-back section carries the block the code checks", () => {
  const repo = fileURLToPath(new URL("../../../", import.meta.url));
  const wrapper = readFileSync(
    join(repo, ".playdreams/agent-extensions/_dev-story-harness-wrapper.md"),
    "utf8",
  );
  const unindented = wrapper.replace(/^ {2}/gm, "");
  assert.ok(unindented.includes(TEMPLATE), "wrapper template drifted from handback-block.mjs");
  assert.ok(wrapper.includes("handback-check.mjs"));
});

const CLI = join(fileURLToPath(new URL("..", import.meta.url)), "handback-check.mjs");
test("the Codex-path CLI applies the same check (exit 0 / 1, fix-it on stderr)", () => {
  const dir = makeTempDir("handback-cli-");
  const good = join(dir, "good.md");
  const bad = join(dir, "bad.md");
  writeFileSync(good, COMPLETE);
  writeFileSync(bad, TEMPLATE);
  const env = spawnEnvForTests();
  const ok = execFileSync(process.execPath, [CLI, good], { windowsHide: true, env }).toString();
  assert.match(ok, /\[V\] hand-back complete/);
  const r = spawnSync(process.execPath, [CLI, bad, "--json"], { windowsHide: true, env });
  assert.equal(r.status, 1);
  assert.equal(JSON.parse(r.stdout.toString()).kind, "placeholder");
  assert.match(r.stderr.toString(), /Hand-back rejected/);
  const stdin = spawnSync(process.execPath, [CLI, "-"], { windowsHide: true, env, input: "" });
  assert.equal(stdin.status, 1);
  assert.equal(spawnSync(process.execPath, [CLI], { windowsHide: true, env }).status, 2);
});
