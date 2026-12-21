// @policy-test
// /orchestrator carries Non-negotiable #7's first paragraph verbatim (the binding delegation test),
// kept in sync by doctrine-excerpt.mjs; it runs its own ownership-track reset; and the light/heavy
// guide in _agent-operating-model.md defers to #7.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { evaluate, extractDelegationTest, main, syncBlock } from "./doctrine-excerpt.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { repoRoot } from "./paths.mjs";

const ROOT = repoRoot(import.meta.url);
const read = (rel) => readFileSync(join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");
const DOCTRINE = read(".playdreams/harness-doctrine.md");
const COMMAND = read(".claude/commands/orchestrator.md");
const OPEN = "<!-- doctrine:delegation-test -->";
const CLOSE = "<!-- /doctrine:delegation-test -->";
const VAR = "$" + "{CLAUDE_PROJECT_DIR}"; // the literal placeholder the command file carries
const RESET = `node "${VAR}/.playdreams/scripts/ownership.mjs" --set-track orchestrator`;

test("extractDelegationTest: the real doctrine yields #7's first paragraph only", () => {
  const ex = extractDelegationTest(DOCTRINE);
  assert.equal(typeof ex, "string");
  assert.ok(ex.startsWith("7. **Orchestrator delegates real work"));
  assert.ok(ex.includes("open-ended, parallelizable, verbose"));
  assert.ok(ex.includes("recon travels WITH its dispatch"));
  assert.ok(!ex.includes("**Decomposition test"), "stops before the decomposition test");
});

test("extractDelegationTest: normalises indentation, returns null without item 7", () => {
  const doc =
    "1. one\n\n7. **Orchestrator delegates real work — x.\n   more text\n\n   next para\n";
  assert.equal(extractDelegationTest(doc), "7. **Orchestrator delegates real work — x.\nmore text");
  assert.equal(extractDelegationTest("1. one\n2. two\n8. **Prefer code**\n"), null);
});

test("syncBlock replaces only the marked span", () => {
  const before = `head\n${OPEN}\nold\n${CLOSE}\ntail\n`;
  const r = syncBlock(before, "NEW");
  assert.equal(r.text, `head\n${OPEN}\nNEW\n${CLOSE}\ntail\n`);
  assert.equal(r.changed, true);
  const again = syncBlock(r.text, "NEW");
  assert.equal(again.changed, false);
  assert.equal(again.text, r.text);
});

test("syncBlock throws on a missing marker", () => {
  assert.throws(() => syncBlock(`a\n${CLOSE}\n`, "x"), /marker/);
  assert.throws(() => syncBlock(`a\n${OPEN}\n`, "x"), /marker/);
});

test("drift guard: orchestrator.md's block equals the doctrine excerpt", () => {
  const ex = extractDelegationTest(DOCTRINE);
  assert.ok(ex, "the excerpt exists");
  const { changed } = syncBlock(COMMAND, ex);
  assert.equal(changed, false, "run: node .playdreams/scripts/doctrine-excerpt.mjs --write");
});

test("CLI --check passes on the real pair", () => {
  const out = execFileSync(
    process.execPath,
    [join(ROOT, ".playdreams/scripts/doctrine-excerpt.mjs"), "--check"],
    { encoding: "utf8", windowsHide: true },
  );
  assert.match(out, /PASS: 1 of 1/);
  assert.match(out, /in sync/);
});

test("evaluate: absent input is unverifiable, never a pass; drift is a fail", () => {
  const root = makeTempDir("doctrine-excerpt-");
  assert.equal(evaluate(root).status, "unverifiable", "no files at all");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  mkdirSync(join(root, ".claude/commands"), { recursive: true });
  writeFileSync(join(root, ".playdreams/harness-doctrine.md"), "1. one\n");
  writeFileSync(join(root, ".claude/commands/orchestrator.md"), `a\n${OPEN}\nold\n${CLOSE}\n`);
  assert.equal(evaluate(root).status, "unverifiable", "doctrine without #7");
  writeFileSync(join(root, ".playdreams/harness-doctrine.md"), DOCTRINE);
  const drift = evaluate(root);
  assert.equal(drift.status, "fail");
  const io = { log() {}, error() {} };
  assert.equal(main(["--check"], root, io), 1);
  assert.equal(main(["--write"], root, io), 0);
  assert.equal(main(["--check"], root, io), 0);
  assert.equal(main([], root, io), 2, "no mode is unverifiable, not a pass");
});

test("orchestrator.md runs the track reset as a ! line and allows that exact command", () => {
  const lines = COMMAND.split("\n");
  assert.ok(
    lines.some((l) => l.startsWith("!`") && l.includes(RESET)),
    "a ! line runs the reset",
  );
  const fm = COMMAND.split("---")[1] ?? "";
  const allowed = fm.split("\n").find((l) => l.startsWith("allowed-tools:")) ?? "";
  assert.ok(allowed.includes(`Bash(${RESET})`), "allowed-tools lists the exact command");
});

test("_agent-operating-model.md § Light vs heavy names Non-negotiable #7 as binding", () => {
  const text = read(".playdreams/agent-extensions/_agent-operating-model.md");
  const sec = text.slice(text.indexOf("## Light vs heavy"));
  const end = sec.indexOf("\n## ", 5);
  const body = end > 0 ? sec.slice(0, end) : sec;
  assert.match(body, /Non-negotiable #7/);
  assert.match(body, /binding/i);
  assert.match(body, /deterministic AND bounded/);
});
