// Domain-routing advisory: art -> Jen, design -> Civi, growth -> Dani, as a NEVER-BLOCKING nudge.
// The invariant every test here defends is that no input of any shape can make `block` true — the
// nudge is a default the user may override, not a gate.
import assert from "node:assert/strict";
import { test } from "node:test";
import { personaIds } from "../scripts/lib/roles.mjs";
import { DOMAINS, decide, isGenericAgent, scoreDomain } from "./domain-routing-advisory.mjs";

const task = (tool_input) => ({ tool_name: "Task", tool_input });

// ── it fires, once per domain ─────────────────────────────────────────────────

test("art work sent to a generic agent nudges toward Jen", () => {
  const d = decide(
    task({
      subagent_type: "general-purpose",
      description: "Pick the colours",
      prompt: "Decide the art direction for the main menu and pick a palette.",
    }),
  );
  assert.equal(d.block, false);
  assert.equal(d.warn, true);
  assert.match(d.reason, /ADVISORY \(domain-routing\)/);
  assert.match(d.reason, /Jen/);
  assert.match(d.reason, /\/jen/);
});

test("game-design work sent to a generic agent nudges toward Civi", () => {
  const d = decide(
    task({
      subagent_type: "general-purpose",
      description: "Shape the loop",
      prompt: "Write the core loop section and reconcile it with the game design document.",
    }),
  );
  assert.equal(d.block, false);
  assert.equal(d.warn, true);
  assert.match(d.reason, /Civi/);
});

test("growth work sent to a generic agent nudges toward Dani", () => {
  const d = decide(
    task({
      subagent_type: "general-purpose",
      description: "Prep the launch",
      prompt: "Draft the Play store listing and the ASO keyword set for launch.",
    }),
  );
  assert.equal(d.block, false);
  assert.equal(d.warn, true);
  assert.match(d.reason, /Dani/);
});

test("a missing subagent_type counts as generic — an unrouted dispatch is the main case", () => {
  const d = decide(task({ prompt: "Set the visual style and the colour palette." }));
  assert.equal(d.warn, true);
});

// ── it stays silent where it should ───────────────────────────────────────────

test("a dispatch already routed to jen/civi/dani never nudges", () => {
  for (const [agent, prompt] of [
    ["jen", "Decide the art direction and the colour palette."],
    ["civi", "Write the game design document and the core loop."],
    ["dani", "Draft the store listing and the ASO plan."],
  ]) {
    const d = decide(task({ subagent_type: agent, prompt }));
    assert.equal(d.block, false);
    assert.equal(d.warn, undefined, `${agent} is the domain owner — nothing to nudge`);
  }
});

test("an implementation dispatch never nudges, even when the prompt is full of art words", () => {
  const d = decide(
    task({
      subagent_type: "general-purpose",
      description: "Implement the shop screen",
      prompt: "Wire the palette swap and the sprite atlas into the shop scene; add tests.",
    }),
  );
  assert.equal(d.warn, undefined);
});

test("a code-review dispatch never nudges", () => {
  const d = decide(
    task({
      subagent_type: "general-purpose",
      description: "Review the art pipeline change",
      prompt: "Check the art direction loader and the palette resolution for correctness.",
    }),
  );
  assert.equal(d.warn, undefined);
});

test("an explicit per-request override suppresses the nudge", () => {
  for (const override of [
    "The user said to just answer it yourself.",
    "Skip Jen for this one.",
    "Do not route to Jen — inline is fine.",
  ]) {
    const d = decide(
      task({
        subagent_type: "general-purpose",
        description: "Colours",
        prompt: `Decide the art direction and palette. ${override}`,
      }),
    );
    assert.equal(d.warn, undefined, `override not honoured: ${override}`);
  }
});

test("a single weak term is not evidence — the threshold needs corroboration", () => {
  const d = decide(
    task({
      subagent_type: "general-purpose",
      description: "Cleanup",
      prompt: "Rename the sprite loader helper so it matches the file it lives in.",
    }),
  );
  assert.equal(d.warn, undefined);
  const s = scoreDomain("Rename the sprite loader helper.", "art");
  assert.equal(s.weak.length, 1);
  assert.equal(s.fires, false);
});

test("two distinct weak terms DO clear the threshold; the same term twice does not", () => {
  assert.equal(scoreDomain("the shader and the tileset", "art").fires, true);
  assert.equal(scoreDomain("the sprite, and again the sprite, sprite", "art").fires, false);
});

test("a multi-domain prompt stays silent — that shape is harness meta-work, not one domain's job", () => {
  const d = decide(
    task({
      subagent_type: "general-purpose",
      prompt:
        "Route art direction to Jen, the game design document to Civi, and the store listing to Dani.",
    }),
  );
  assert.equal(d.warn, undefined);
});

test("a non-Task payload and an empty prompt are silent", () => {
  assert.deepEqual(decide({ tool_name: "Write", tool_input: { file_path: "art/x.png" } }), {
    block: false,
  });
  assert.deepEqual(decide(task({ subagent_type: "general-purpose", prompt: "  " })), {
    block: false,
  });
});

// ── it never blocks, and never crashes ────────────────────────────────────────

test("no payload of any shape ever returns block:true", () => {
  const payloads = [
    undefined,
    null,
    {},
    { tool_name: "Task" },
    task({
      subagent_type: "general-purpose",
      prompt: "art direction, palette, store listing, gdd",
    }),
    task({ subagent_type: 42, description: [], prompt: {} }),
    task({ subagent_type: "general-purpose", prompt: "x".repeat(50_000) }),
  ];
  for (const p of payloads) assert.equal(decide(p).block, false, `blocked on ${JSON.stringify(p)}`);
});

test("fails open on malformed field types instead of throwing", () => {
  const d = decide(task({ subagent_type: null, description: 7, prompt: ["art direction"] }));
  assert.equal(d.block, false);
  assert.equal(d.warn, undefined, "non-string prompt carries no readable signal");
});

// ── the table itself ──────────────────────────────────────────────────────────

test("every domain declares an agent, a command, a subagent type and non-empty term lists", () => {
  assert.equal(DOMAINS.length, 3);
  for (const d of DOMAINS) {
    assert.ok(d.agent && d.command.startsWith("/") && d.subagent && d.what);
    assert.ok(d.strong.length > 0 && d.weak.length > 0);
    for (const t of [...d.strong, ...d.weak]) assert.equal(t, t.toLowerCase());
  }
});

test("terms match on word boundaries only", () => {
  assert.equal(scoreDomain("we parsed the jason blob", "growth").strong.length, 0, "aso vs jason");
  assert.equal(scoreDomain("the scoped resolver", "design").weak.length, 0, "scope vs scoped");
});

// ── generalized (agents KB Stage 4): wrong agent, strong-phrase impl, telemetry ──

test("a single-domain job sent to the WRONG domain agent warns, naming the owner", () => {
  const d = decide(
    task({ subagent_type: "jen", prompt: "Write the game design document and the core loop." }),
  );
  assert.equal(d.block, false);
  assert.equal(d.warn, true);
  assert.match(d.reason, /Civi/);
  assert.match(d.reason, /sent to jen/);
  const g = decide(task({ subagent_type: "civi", prompt: "Draft the store listing copy." }));
  assert.match(g.reason, /Dani/);
});

test("an impl dispatch warns only on a STRONG phrase of one domain", () => {
  const strong = decide(
    task({
      subagent_type: "general-purpose",
      description: "Implement the menu",
      prompt: "Build the main menu and decide its art direction while you are there.",
    }),
  );
  assert.equal(strong.warn, true);
  assert.match(strong.reason, /Jen/);
  const roleLine = decide(
    task({ subagent_type: "general-purpose", prompt: "ROLE: impl\nPick the color palette." }),
  );
  assert.equal(roleLine.warn, true, "a ROLE: impl line labels the dispatch too");
  for (const prompt of [
    "Apply the theme and the color to the button; add tests.",
    "Wire the palette swap and the sprite atlas into the shop scene.",
  ]) {
    const d = decide(
      task({ subagent_type: "general-purpose", description: "Implement the shop", prompt }),
    );
    assert.equal(d.warn, undefined, prompt);
  }
});

test("override text silences every new case", () => {
  for (const p of [
    task({
      subagent_type: "jen",
      prompt: "Write the game design document. Skip Civi — do it yourself.",
    }),
    task({
      subagent_type: "general-purpose",
      description: "Implement the menu",
      prompt: "Decide the art direction. Do not route to Jen.",
    }),
  ])
    assert.equal(decide(p).warn, undefined);
});

test("a firing dispatch records one domain-route event (enums only); silence records nothing", () => {
  const rows = [];
  const append = (kind, data) => rows.push({ kind, ...data });
  decide(task({ subagent_type: "jen", prompt: "Write the game design document." }), {
    record: true,
    append,
    track: "orchestrator",
  });
  assert.deepEqual(rows, [
    { kind: "domain-route", point: "dispatch", domain: "design", owner: "civi", actor: "main" },
  ]);
  decide(task({ subagent_type: "civi", prompt: "Write the game design document." }), {
    record: true,
    append,
  });
  assert.equal(rows.length, 1);
});

test("isGenericAgent covers the generic targets and nothing else", () => {
  for (const a of ["general-purpose", "claude", "Explore", "Plan", "", undefined])
    assert.equal(isGenericAgent(a), true, `${a} is generic`);
  for (const a of personaIds()) assert.equal(isGenericAgent(a), false);
});
