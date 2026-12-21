// The write point of domain-routing detection: a write into a persona's partition by someone else,
// or engineering done inline by the main session, records one domain-route event. Never blocks.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { test } from "node:test";
import { decide } from "./domain-write-check.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const write = (file_path, extra = {}) => ({
  tool_name: "Write",
  tool_input: { file_path, content: "x" },
  session_id: "s1",
  ...extra,
});
const impl = { agent_id: "a1", agent_type: "general-purpose" };

function run(payload, { track = "orchestrator", userText = "", gameDir = "." } = {}) {
  const root = makeTempDir("dwc-");
  const rows = [];
  try {
    const d = decide(payload, {
      root,
      track,
      gameDir,
      append: (kind, data) => rows.push({ kind, ...data }),
      readUserText: () => userText,
    });
    assert.equal(d.block, false);
    return rows;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
const ev = (domain, owner, actor) => ({
  kind: "domain-route",
  point: "write",
  domain,
  owner,
  actor,
});

test("main writes art/ -> one event (owner jen, actor main)", () => {
  assert.deepEqual(run(write("art/x.png")), [ev("art", "jen", "main")]);
});

test("adopted Jen writes art/ -> nothing; a Jen subagent writes art/ -> nothing", () => {
  assert.deepEqual(run(write("art/x.png"), { track: "jen" }), []);
  assert.deepEqual(run(write("art/x.png", { agent_id: "a", agent_type: "jen" })), []);
});

test("an implementer writes scenes/ui/ -> event (owner jen, actor impl)", () => {
  assert.deepEqual(run(write("scenes/ui/menu.tscn", impl)), [ev("art", "jen", "impl")]);
});

test("main writes scripts/ -> engineering event; an implementer writing scripts/ -> nothing", () => {
  assert.deepEqual(run(write("scripts/x.gd")), [ev("engineering", "engineering", "main")]);
  assert.deepEqual(run(write("scripts/x.gd", impl)), []);
  assert.deepEqual(run(write("Game/scripts/x.gd"), { gameDir: "Game" }), [
    ev("engineering", "engineering", "main"),
  ]);
});

test("adopted personas and the dev track are left to ownership-guard (not double-reported)", () => {
  assert.deepEqual(run(write("scripts/x.gd"), { track: "civi" }), []);
  assert.deepEqual(run(write("art/x.png"), { track: "civi" }), []);
  assert.deepEqual(run(write("art/x.png", { agent_id: "a", agent_type: "dev" })), []);
});

test("design and growth partitions name their owners", () => {
  assert.deepEqual(run(write("design/economy-model.json")), [ev("design", "civi", "main")]);
  assert.deepEqual(run(write("fastlane/metadata/android/en-US/title.txt")), [
    ev("growth", "dani", "main"),
  ]);
});

test("shared paths, paths outside the project and non-write tools record nothing", () => {
  assert.deepEqual(run(write("docs/notes.md")), []);
  assert.deepEqual(run(write("../elsewhere/art/x.png")), []);
  assert.deepEqual(run({ tool_name: "Read", tool_input: { file_path: "art/x.png" } }), []);
});

test("an override in the last user message silences the write point", () => {
  assert.deepEqual(run(write("art/x.png"), { userText: "Just do it yourself, skip Jen." }), []);
});

test("never block:true, over every class, actor and malformed input", () => {
  const root = makeTempDir("dwc-prop-");
  const paths = ["art/a.png", "scenes/ui/b.tscn", "scripts/c.gd", "fastlane/d", "x.json", "docs/e"];
  const who = [{}, impl, { agent_id: "a", agent_type: "jen" }, { agent_type: "dev" }];
  for (const p of paths)
    for (const w of who)
      for (const track of ["orchestrator", "jen", "civi", "dani", "dev"])
        for (const tool_name of ["Write", "Edit", "NotebookEdit"]) {
          const payload = { tool_name, tool_input: { file_path: p }, ...w };
          const d = decide(payload, { root, track, gameDir: ".", append: () => {} });
          assert.equal(d.block, false);
        }
  const boom = () => {
    throw new Error("x");
  };
  for (const p of [undefined, null, {}, { tool_name: "Write" }, write(42)])
    assert.equal(decide(p, { track: "orchestrator", append: boom }).block, false);
  assert.equal(
    decide(write("art/x.png"), { root, track: "x", append: boom, readUserText: boom }).block,
    false,
  );
  rmSync(root, { recursive: true, force: true });
});
