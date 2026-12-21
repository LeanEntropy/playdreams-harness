// @policy-test
// The art PreToolUse matchers in the stock and art-profile settings.json must route every art_*
// action to the actor stamp except ART_UNSTAMPED_TOOLS: a repo-config rule, so it rides the pack.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { registryPaths } from "../scripts/art-registry.mjs";
import { GENERATOR_CLIS } from "../scripts/art-registry-record.mjs";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { TRACK_MARKER } from "../scripts/ownership.mjs";
import { ACTIONS } from "../scripts/playdreams-mcp/action-registry.mjs";
import {
  ART_UNSTAMPED_TOOLS,
  CHAR_UNSTAMPED_TOOLS,
  decide,
  sanitizeActor,
} from "./art-actor-gate.mjs";
import { checksFor, dispatch } from "./pretool-dispatch.mjs";

const GEN = "node .playdreams/scripts/jen-generate-cli.mjs --prompt x --out a.png";

function withRoot(fn, files = {}) {
  const root = makeTempDir("art-actor-");
  try {
    for (const [rel, body] of Object.entries(files)) {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), body);
    }
    return fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
const shell = (command, extra = {}, tool = "Bash") => ({
  tool_name: tool,
  tool_input: { command, description: "d" },
  ...extra,
});

test("a dispatched subagent's generator command gets `export PD_ART_ACTOR='agent:<type>'; `", () =>
  withRoot((root) => {
    const d = decide(shell(GEN, { agent_type: "jen" }), { root });
    assert.equal(d.block, false);
    assert.equal(d.updatedInput.command, `export PD_ART_ACTOR='agent:jen'; ${GEN}`);
    assert.equal(d.updatedInput.description, "d", "other tool_input fields are kept");
  }));

test("PowerShell gets the $env: form", () =>
  withRoot((root) => {
    const d = decide(shell(GEN, { agent_type: "jen" }, "PowerShell"), { root });
    assert.ok(d.updatedInput.command.startsWith("$env:PD_ART_ACTOR='agent:jen'; "));
  }));

test("no agent_type + the /jen track marker -> persona:jen", () =>
  withRoot(
    (root) => {
      const d = decide(shell(GEN), { root });
      assert.ok(d.updatedInput.command.startsWith("export PD_ART_ACTOR='persona:jen'; "));
    },
    { [TRACK_MARKER]: JSON.stringify({ track: "jen" }) },
  ));

test("neither -> orchestrator", () =>
  withRoot((root) => {
    const d = decide(shell(GEN), { root });
    assert.ok(d.updatedInput.command.startsWith("export PD_ART_ACTOR='orchestrator'; "));
  }));

test("a generator command that already sets PD_ART_ACTOR is denied (forgery)", () =>
  withRoot((root) => {
    for (const cmd of [
      `PD_ART_ACTOR=human:me ${GEN}`,
      `export PD_ART_ACTOR='human:me'; ${GEN}`,
      `$env:PD_ART_ACTOR='human:me'; ${GEN}`,
    ]) {
      const d = decide(shell(cmd, { agent_type: "jen" }), { root });
      assert.equal(d.block, true, cmd);
      assert.match(d.reason, /art-actor/);
      assert.match(d.reason, /PD_ART_ACTOR/);
    }
  }));

test("a non-generator command (even one that mentions the variable) is untouched", () =>
  withRoot((root) => {
    for (const cmd of [
      "git status",
      "grep -rn PD_ART_ACTOR .playdreams",
      "node --test .playdreams/scripts/jen-generate-cli.test.mjs",
    ]) {
      const d = decide(shell(cmd), { root });
      assert.equal(d.block, false, cmd);
      assert.equal(d.updatedInput, undefined, cmd);
    }
  }));

test("every GENERATOR_CLIS entry triggers injection", () =>
  withRoot((root) => {
    assert.ok(GENERATOR_CLIS.length > 0);
    for (const cli of GENERATOR_CLIS) {
      const d = decide(shell(`node .playdreams/scripts/${cli} --help`), { root });
      assert.ok(d.updatedInput?.command.startsWith("export PD_ART_ACTOR="), cli);
    }
  }));

test("the actor cannot break out of the single quotes", () => {
  assert.equal(sanitizeActor("agent:x'; rm -rf / #"), "agent:x---rm--rf----");
  withRoot((root) => {
    const d = decide(shell(GEN, { agent_type: "a'b$(c)" }), { root });
    assert.ok(d.updatedInput.command.startsWith("export PD_ART_ACTOR='agent:a-b--c-'; "));
  });
});

test("a Write of art/x.svg appends one pending-authored line and never blocks", () =>
  withRoot((root) => {
    const d = decide(
      {
        tool_name: "Write",
        tool_input: { file_path: join(root, "art", "x.svg"), content: "<svg/>" },
        agent_type: "jen",
      },
      { root },
    );
    assert.equal(d.block, false);
    const lines = readFileSync(registryPaths(root).pendingAuthored, "utf8").trim().split("\n");
    assert.equal(lines.length, 1);
    const l = JSON.parse(lines[0]);
    assert.equal(l.path, "art/x.svg");
    assert.equal(l.actor, "agent:jen");
    assert.ok(!Number.isNaN(Date.parse(l.at)));
  }));

test("a Write of a non-media path or a path outside the repo appends nothing", () =>
  withRoot((root) => {
    for (const file_path of [join(root, "notes.md"), join(dirname(root), "elsewhere.png")])
      assert.equal(
        decide({ tool_name: "Write", tool_input: { file_path } }, { root }).block,
        false,
      );
    assert.equal(existsSync(registryPaths(root).pendingAuthored), false);
  }));

test("an mcp__playdreams__art_* call gets pd_actor stamped, replacing any value it carried", () =>
  withRoot((root) => {
    const call = (tool_input, extra = {}) =>
      decide({ tool_name: "mcp__playdreams__art_register", tool_input, ...extra }, { root });
    const d = call({ path: "Game/a.png", pd_actor: "human:me" }, { agent_type: "jen" });
    assert.equal(d.block, false);
    assert.deepEqual(d.updatedInput, { path: "Game/a.png", pd_actor: "agent:jen" });
    assert.equal(call({}).updatedInput.pd_actor, "orchestrator");
  }));

test("a char_ write call gets pd_actor stamped; a char_ read call is untouched", () =>
  withRoot((root) => {
    const d = decide(
      {
        tool_name: "mcp__playdreams__char_draft",
        tool_input: { id: "fox", pd_actor: "human:me" },
        agent_type: "jen",
      },
      { root },
    );
    assert.equal(d.block, false);
    assert.deepEqual(d.updatedInput, { id: "fox", pd_actor: "agent:jen" });
    for (const n of CHAR_UNSTAMPED_TOOLS)
      assert.deepEqual(
        decide({ tool_name: `mcp__playdreams__${n}`, tool_input: { id: "fox" } }, { root }),
        { block: false },
        n,
      );
  }));

test("non-art playdreams tools and other MCP tools are untouched", () =>
  withRoot((root) => {
    for (const tool_name of [
      "mcp__playdreams__studio_open",
      "mcp__playdreams__chat_reply",
      "mcp__other__art_x",
    ])
      assert.deepEqual(decide({ tool_name, tool_input: { a: 1 } }, { root }), { block: false });
  }));

test("an mcp__playdreams__art_* call is routed to art-actor-gate and comes back with pd_actor", () => {
  const payload = {
    tool_name: "mcp__playdreams__art_quote",
    tool_input: { model: "gpt-image-2" },
    agent_type: "jen",
  };
  assert.deepEqual(
    checksFor(payload)
      .map((c) => c.name)
      .filter((n) => n === "art-actor-gate"),
    ["art-actor-gate"],
  );
  const r = dispatch(payload);
  assert.equal(r.block, false);
  assert.deepEqual(r.updatedInput, { model: "gpt-image-2", pd_actor: "agent:jen" });
});

test("the PreToolUse matchers route every art and char tool to the actor stamp except the read-only ones", () => {
  const HARNESS = join(import.meta.dirname, "..", "..");
  const files = [".claude/settings.json", ".playdreams/profiles/art/settings.json"];
  const names = (p) => ACTIONS.filter((a) => a.name.startsWith(p)).map((a) => a.name);
  const art = names("art_");
  const char = names("char_");
  const unstamped = [...ART_UNSTAMPED_TOOLS, ...CHAR_UNSTAMPED_TOOLS];
  assert.ok(art.length > ART_UNSTAMPED_TOOLS.length);
  assert.ok(char.length > CHAR_UNSTAMPED_TOOLS.length);
  for (const n of ART_UNSTAMPED_TOOLS) assert.ok(art.includes(n), n);
  for (const n of CHAR_UNSTAMPED_TOOLS) assert.ok(char.includes(n), n);
  // The unstamped char_ tools are exactly the read-only ones (a write must carry its actor).
  const readOnly = (n) => ACTIONS.find((a) => a.name === n).annotations?.readOnlyHint === true;
  assert.deepEqual(char.filter(readOnly).sort(), [...CHAR_UNSTAMPED_TOOLS].sort());
  // The art-only profile ships no Characters plugin, so only the stock settings route char_.
  const routed = {
    ".claude/settings.json": [...art, ...char],
    ".playdreams/profiles/art/settings.json": art,
  };
  for (const f of files) {
    const groups = JSON.parse(readFileSync(join(HARNESS, f), "utf8")).hooks.PreToolUse;
    const m = groups.find((g) => g.matcher?.includes("mcp__playdreams__art_")).matcher;
    // Anchored, as Claude Code and hook-wiring.test.mjs read it, and unanchored, so the result never
    // depends on which one the client uses.
    for (const re of [new RegExp(`^(?:${m})$`), new RegExp(m)])
      for (const n of routed[f])
        assert.equal(re.test(`mcp__playdreams__${n}`), !unstamped.includes(n), `${f} ${n}`);
  }
  // An unstamped tool would record agent:unknown if its handler ever started reading the actor.
  for (const n of unstamped)
    assert.doesNotMatch(String(ACTIONS.find((a) => a.name === n).handler), /actor/i, n);
});

test("budget.mjs gets the stamp too (who filed a request), and a self-set actor is refused", () =>
  withRoot((root) => {
    const cmd = "node .playdreams/scripts/budget.mjs request --set monthlyBudgetUsd=25";
    const d = decide(shell(cmd, { agent_type: "general-purpose" }), { root });
    assert.equal(d.updatedInput.command, `export PD_ART_ACTOR='agent:general-purpose'; ${cmd}`);
    const forged = decide(shell(`PD_ART_ACTOR=orchestrator ${cmd}`, { agent_type: "x" }), { root });
    assert.equal(forged.block, true);
    const other = decide(
      shell("node .playdreams/scripts/budget-settings.mjs", { agent_type: "x" }),
      {
        root,
      },
    );
    assert.equal(other.updatedInput, undefined, "only budget.mjs itself");
  }));
