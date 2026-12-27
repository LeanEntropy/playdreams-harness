// @policy-test
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import nodePath from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { renderRoutingTable } from "./claude-md-blocks.mjs";

// SIZE-BUDGET GUARD for the always-on context surface (doctrine Non-negotiable #8: a decidable
// rule belongs in a test, not in prose asking anyone to "keep it short"). harness-doctrine.md is
// imported into EVERY session of EVERY project via CLAUDE.md's @-import — it is ~75% of the
// always-on harness context budget, and it grew ~7.9KB in the six days before this guard existed
// because nothing stopped it. The budget is the measured size at guard-introduction plus a small
// headroom margin, NOT an aspirational target: raise it only as a deliberate, reviewed decision.
//
// CLAUDE.md itself is deliberately NOT budgeted here: its game region is project-owned (a project
// legitimately grows it), and its only harness-owned prose — the GENERATED:model-routing block —
// is rendered from code by claude-md-blocks.mjs, so that renderer's output is budgeted instead.

const REPO_ROOT = nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), "..", "..");
const DOCTRINE_REL = ".playdreams/harness-doctrine.md";

// RATCHET DOWN on every trim — a budget left at the old ceiling only prevents regression, it never
// rewards reduction, and the slack silently becomes the new normal. Lower this line whenever the
// doctrine shrinks; raising it stays a deliberate, reviewed decision.
//   45,425 B (2026-08-01, guard introduced)
//   41,367 B (2026-08-04, moved the four one-shot auto-routes to agent-extensions/_auto-routes.md
//             and deleted the Gotchas closing restatement) + ~1.1KB headroom
//   42,615 B (2026-08-23, RAISED to 42,700 — a reviewed +138 B: the Shared-tree bullet now names
//             the bare `git stash` alongside `git commit -a`/`--amend`. Same shared-checkout
//             hazard, different verb, and now hook-enforced (hooks/stash-scope-gate.mjs), so the
//             line has to exist for the deny message to point at. The WHY stays on-demand in
//             agent-extensions/_agent-operating-model.md § Shared tree, which is unbudgeted.)
//   43,123 B (2026-09-06, RAISED to 43,200 — a reviewed +500 B: DOMAIN OWNERSHIP, the default that
//             art goes to Jen, game/product design to Civi, growth to Dani, for questions as well
//             as writes. It has to be always-on: it governs how the orchestrator answers the very
//             first turn of a session, before any on-demand file could be opened. The full rule,
//             the borderline calls and the advisory hook's contract stay on-demand in
//             agent-extensions/_domain-ownership.md, which is unbudgeted.)
//   36,120 B (2026-09-06, compression pass: References rewritten as a terse routing index, and
//             redundancy trimmed everywhere a rule was already stated in a more binding section.
//             No rule removed — substantive detail was RELOCATED to the on-demand files that own
//             it (the procedural-bake output contract -> agent-extensions/_art-direction.md,
//             opus-compat-migrate -> agent-extensions/_agent-operating-model.md, the solvency-sim
//             Monte-Carlo flags + the Sheets round-trip -> agent-extensions/_economy-design.md).
//             -7,021 B, -16.3%.) + 80 B headroom
//   36,408 B (2026-09-07, RAISED to 36,500 — a reviewed +300 B: `codex exec` must always pass
//             `--model <id>`. codex-cli 0.153.4 made `gpt-6-astra` the default when no model is
//             configured, so an omitted flag silently runs an external review at ~2.5x the cost of
//             `gpt-5.6-sol`. It has to be always-on because the invocation is typed ad hoc from
//             the main session — there is no wrapper script to enforce it, and no on-demand file
//             is read before the command is typed.)
//   37,249 B (2026-09-19, RAISED to 37,300 — a reviewed +800 B: "the GDD holds systems, not values;
//             the tuned numbers live in committed docs/balancing.csv". It has to be always-on: it
//             governs how Civi writes EVERY GDD, and the gdd-balancing-gate's exemption semantics
//             (enforced only for projects under the rule — never the prototype lane or a grandfathered
//             project, and any sheet named by the balancingSheet pointer satisfies it) are what stop
//             the orchestrator from wrongly treating an existing game as blocked, on the first turn,
//             before any on-demand file is read. The full contract stays on-demand in the gds-gdd /
//             reference-gdd-terminus skills and agent-extensions/_economy-design.md, all unbudgeted.)
//   37,431 B (2026-09-30, RAISED to 37,500 — a reviewed +147 B, an owner decision: one References
//             row for `/reference-teardown` (research-only, off by default). A routing index row is
//             the only always-on surface a new on-demand workflow gets; everything else about it —
//             the stages, the guardrails, the enforcement map — stays on-demand in
//             agent-extensions/_reference-teardown*.md, which are unbudgeted.)
//   37,392 B (2026-11-06, ratcheted to 37,400 — § External reviewers names the wrapper and roles
//             instead of concrete Codex model ids; the ids moved to the policy data, -93 B.)
//   37,454 B (2026-11-14, RAISED to 37,500 — +62 B, the plan-ordered References row for
//             `_art-studio.md` (art registry, Gallery, art-studio.mjs). Same rule as 2026-09-30: a
//             routing row is the only always-on surface; the registry doctrine stays on-demand.)
//   28,870 B (2026-11-24, ratcheted to 28,870 — MCP & tokens plan M5.2: References, Gotchas,
//             Canonical layer, Memory & continuity and Security moved to agent-extensions/
//             _references.md, _gotchas.md, _memory-continuity.md and _export-security.md; one
//             "On-demand doctrine" section points to them and keeps the `stays` directives word for
//             word. harness-dev/scripts/doctrine-reach.test.mjs proves no directive was lost. -8,597 B.)
//   30,007 B (2026-11-25, RAISED to 30,007 — +1,137 B, the reviewed M5.2 cue fixes: the web security
//             rules, the self-contained game directory and the engine gate are back as `stays` (their
//             claimed hook enforcement covers only part of each rule and no lookup cue leads to them),
//             and the `_references.md` pointer names the topics it routes so a CLI or guide lookup
//             has a visible trigger.)
//   30,074 B (2026-11-25, RAISED to 30,074 — +67 B, the owner-approved M6 wording: the two lines that
//             named validate_gdscript now name the write-time hook, its rule classes and the
//             `# validate-allow:` escape instead.)
//   28,068 B (2026-11-30, ratcheted to 28,150 — plan item 4.7, set from the start-context bench: the
//             doctrine was 36% (7,739 est. tokens) of a 21,319-token implementer start. The remaining
//             text is mostly rules, so only descriptive steps moved — the prototype-lane flow, the
//             visual loop's per-engine commands, VFX planning, the turn-end gate's record list, the
//             balancing-sheet tooling, the LSP note and dispatch telemetry — to
//             agent-extensions/_workflow-detail.md. Every rule keeps its doctrine line. -1,956 B.)
//   27,249 B (2026-12-24, ratcheted to 27,250 — package 2.3: the engine-only rules moved to
//             engines/godot/doctrine.md and engines/unity/doctrine.md. A project loads its own part
//             through .claude/engine-manual.md, so each part has its own limit below.)
const DOCTRINE_BUDGET_BYTES = 27250;
// What a Unity project loads (common + part) stays under the 28,148 B it loaded before the split.
const ENGINE_PART_BUDGET_BYTES = { godot: 1650, unity: 720 };
// Rendered CLAUDE.md model-routing block (table + reviewer-floor footnote). 666 B since the footnote
// was cut to the one claim the table can't make for itself plus a doctrine pointer (was ~980 B).
const ROUTING_BLOCK_BUDGET_BYTES = 1000;

test(`harness-doctrine.md stays within its always-on byte budget (${DOCTRINE_BUDGET_BYTES}B)`, () => {
  const size = Buffer.byteLength(
    readFileSync(nodePath.join(REPO_ROOT, DOCTRINE_REL), "utf8").replaceAll("\r\n", "\n"),
  );
  assert.ok(
    size <= DOCTRINE_BUDGET_BYTES,
    `${DOCTRINE_REL} is ${size} bytes — over its ${DOCTRINE_BUDGET_BYTES}-byte always-on budget by ${
      size - DOCTRINE_BUDGET_BYTES
    }. Every byte here loads into every session of every project. Fix: move on-demand material ` +
      `(feature docs, one-shot triggers, stage-specific playbooks) into .playdreams/agent-extensions/ ` +
      `and leave a one-line pointer in the On-demand doctrine section — do not raise the budget without review. ` +
      `Adding something new? Put the ADDITION in .playdreams/agent-extensions/ and leave a one-line ` +
      `pointer in the doctrine — the headroom here is tens of bytes, not a paragraph.`,
  );
});

for (const [engine, budget] of Object.entries(ENGINE_PART_BUDGET_BYTES))
  test(`the ${engine} engine manual stays within its always-on byte budget (${budget}B)`, () => {
    const rel = `.playdreams/engines/${engine}/doctrine.md`;
    const text = readFileSync(nodePath.join(REPO_ROOT, rel), "utf8").replaceAll("\r\n", "\n");
    const size = Buffer.byteLength(text);
    assert.ok(
      size <= budget,
      `${rel} is ${size} bytes, over its ${budget}-byte budget. It loads into every ${engine} ` +
        `session: put detail in .playdreams/engines/${engine}/agent-extensions/ and name the file.`,
    );
  });

test("a Unity project loads less than the 28,148 B it loaded before the split", () => {
  assert.ok(DOCTRINE_BUDGET_BYTES + ENGINE_PART_BUDGET_BYTES.unity < 28148);
});

test(`CLAUDE.md's generated model-routing block stays within budget (${ROUTING_BLOCK_BUDGET_BYTES}B)`, () => {
  const size = Buffer.byteLength(renderRoutingTable());
  assert.ok(
    size <= ROUTING_BLOCK_BUDGET_BYTES,
    `renderRoutingTable() emits ${size} bytes — over its ${ROUTING_BLOCK_BUDGET_BYTES}-byte budget by ${
      size - ROUTING_BLOCK_BUDGET_BYTES
    }. This block is always-on in every project's CLAUDE.md. Trim the rendered prose in ` +
      `claude-md-blocks.mjs (detail belongs in the doctrine's Model routing section or the router itself).`,
  );
});
