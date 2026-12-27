// @policy-test
// PRODUCTION INVARIANT: a fresh Godot or Unity install produces byte-for-byte the configuration
// surfaces it produced before the web track was split off — `.claude/settings.json`, `.mcp.json`,
// `CLAUDE.md`, `AGENTS.md`, and every projected `.claude/{skills,agents,contexts,commands}` file.
// The fixture was captured from main (v1.158.0) BEFORE any web-track change; perf-gate/SKILL.md
// was refreshed to main v1.159.0 (Wave 7 run-perf --scene); the civi/dani/jen agents and the
// learn/orchestrator commands to v1.174.0 (agents KB: lesson lines); the civi agent again after
// v1.176.0 (feature contracts, regression-prevention Stage 1); the civi agent, execute-plan skill
// and settings.json for Stage 3 (feedback archive hooks, revalidate); settings.json, write-plan,
// reference-game-intake and the economy skills for the 2026-11-02 insights waves, then the jen agent,
// boot-smoke, growth-model-generation, store-listing-authoring and write-plan at their integration;
// the jen agent and vfx-plan-generation for motion loops (seamless coded backgrounds); .mcp.json,
// figma-ui-compose, install-to-existing-game and select-engine for version-free tool installs
// (`tool-currency.mjs install`); unity-capture, unity-playmode-smoke and unity-validate for the
// real-Unity plugin 1.x fixes (v1.183.3); .mcp.json again when the local GDK server stopped shipping
// (pd-gdk plan 6 Task 3: pd-gdk is the only design-knowledge server); .mcp.json, settings.json,
// the agents and the server-naming skills/commands for the pd- MCP rename (2026-11-12 plan); the
// learn command and the new skill-authoring skill for agents writing project skills (skill gaps
// offered in every project); settings.json (log-knowledge filters for .playdreams/project-skills) and
// reference-game-intake (frozen word count) for the v1.186.0 release-suite fixes; unity-playmode-smoke
// for project-local storage (test results under .playdreams/var/tmp, 2026-11-15 storage fix);
// settings.json (read-only art tools skip the PreToolUse dispatcher) and the jen agent (studio_*
// / chat_* / art_* MCP line, studio_open lands on the Gallery) for the 2026-11-16 studio work.
// The jen agent again for the studio nav rename (Sprite Studio -> Sprites, 2026-11-17), and for the
// tool rename (Sprite Studio -> Art Studio, /sprite-studio -> /art-studio, 2026-11-17), and for
// studio_sprites_open joining the chat-turn ToolSearch preload (2026-11-18), and for the worktree-aware
// studio (art_import_version tool, workdir on every art write, 2026-11-18), and for the Art Studio
// gallery/sprites plan (art_delete and the chat-confirmed trash, D2; the chat can do everything the
// page can, X0; the sprite and settings tools joining the chat-turn preload, 2026-11-21), and for
// art_scan_stop (scan preemption, 6cc372ef); the civi agent for design-ruling.mjs (locked ruling
// allocator, a06bc246); settings.json for the studio wake surviving /clear (SessionStart
// clear|resume hook, 19669a97) and its studio.wakeHours timeout (d6ebc28f). The dani agent for its
// <= 250-char description (role-layer plan Task 1.1); all three agents for "your applied lessons" (1.2),
// and for the explicit `unproven` lesson tag the parser now accepts (2026-11-23); all three agents'
// role-revision markers when the Companion page prefixes left the registry (2026-11-23); all three
// agents for the one AGENT MEMORY sentence and insight bullet, Jen's Lessons and Research split (Task 7.5);
// the jen and dani agents for the owner's eval labels (2026-11-24), and select-engine for the editor
// bridge setting (4cf41f68). The civi and jen agents, settings.json, execute-plan, validate and
// video-to-frames-import for M6 (validate_gdscript retired; the write-time hook runs the rules).
// The civi/dani/jen agents and civi/jen commands for v1.193.1 (memory + insights registry-required,
// Jen's scripts/ui + assets + themes, Civi's narrowed command claim). The agents for v1.193.2: the
// civcharts grant and the comma-joined tools: line. The agents for v1.193.3: the project persona
// overlay (a942730e). For v1.193.5: the civi agent (Figma grant narrowed to get_figma_data,
// 6ad5799d), settings.json (SubagentStart memory delivery cd7ca6a3, attempt records c249cb43, skill
// runs 7e7c947b), economy-sheets-sync and kpi-dashboard (mainSessionOnly flag, 1b87b021) and
// execute-plan (review only on the owner's yes, f133f598). For v1.193.7: store-listing-authoring
// (claims must name a GDD feature — the 6.4 store-claim validator); settings.json (concurrent
// subagent cap removed, each user sets their own); the gds-game-architecture and gds-check-implementation-readiness
// skills (main-session-only, plan 6.2); the five GDS design skills (main-session-only, shorter
// descriptions, plan 6.3). For v1.193.9: publish-to-mobile-store
// (release manifest, typed approval, plan — agent-structure Phase 5); dani.md (the UA-loop persona
// revision, e186c1c5). The civi/dani/jen agents for skill ownership (each persona names every
// skill it owns, capabilities.json skills). execute-plan for the native-loop safeguards (plan 8.1:
// test-first.mjs red/check, the feature lifecycle, feature reviews' AUTHORED-BY + durable findings).
// For plan 8.3 (GDS production half retired, native loop for every build): gds-check-implementation-
// readiness, video-read, the orchestrator and read-video commands, and the INTENDED game-status, new-game
// and promote hashes. execute-plan for the plan-8.1 code-review fixes (test-first needs runner
// evidence: node --test or GUT; every red-recorded case must run and pass — 2026-12-01).
// The jen agent and the new shared world-taste skill for the engine-neutral world-taste split
// (Godot/Unity get the 3D taste skill; three.js keeps world-taste-threejs — 2026-12-01).
// The jen agent for v1.200.1 (a generation is approved from the chat or the studio card).
// growth-model-generation, reference-art-production and video-read for the ship-surface privacy
// scrub (no private reference corpus or proprietary market source named — 2026-12-03).
// growth-model-generation again: restores its pointer to the dated market figures, still no vendor named (2026-12-05).
// Re-pinned 2026-12-04 for changes a stale-base fixture commit (11254032) never captured: settings.json
// and the three agents for the retired legacy pd-* tool names (398960a6); the unity-capture,
// unity-playmode-smoke and unity-validate skills routing through mcp-wrap (bd84eeb4); .mcp.json
// (fixture and INTENDED) for the retired mcp.unified=false rollback (6dd3fd2a); the jen agent for
// the colour check and review composite (d08161df); capture-screenshot for named reproducible Godot
// shots (run-capture --shot, 44bfebc5). Re-pinned 2026-12-04 for the market-data restore: civi gains
// WebSearch/WebFetch, civi + dani and the economy/growth-model skills name the live-data rule.
// Re-pinned 2026-12-06: settings.json and the civi/jen agents drop the dead mcp__framelink_figma__
// spelling (Claude Code keeps the .mcp.json key `framelink-figma` as is). Then .mcp.json (fixture and
// INTENDED), figma-ui-compose and figma-screen-sync: framelink-figma composes only with FIGMA_PAT.
// Re-pinned 2026-12-06: the fixture composes .mcp.json as the CLI does (recompose for the recorded
// engine, empty env), so the unity pin gains its unity server and .mcp.json leaves INTENDED; the
// source checkout's own .mcp.json and an OS-env FIGMA_PAT no longer change the result.
// Re-pinned 2026-12-07: /civi's main-session GDS sentence moves into roles.json (command.light), so
// role-docs renders it; the civi agent's role hash follows. Also the sign-in wording already on main
// in /install-to-existing-game, /new-game, /playdreams-keys and /setup-game.
// Re-pinned 2026-12-08: the jen agent and the inspiration, reference-art-production and
// vfx-plan-generation skills call the asset bank the CC0 Assets Library and drop the Kenney name.
// Re-pinned 2026-12-08: the jen agent's deps hash follows the rewritten ART_ETHOS.md slop list.
// Re-pinned 2026-12-16: the world-taste skill's judge step points to the postcard sampler
// (_postcard-sampler.md: seeded reachable views, fixed + held-out sets, blind judge), then to
// the distance troubleshooting doc (_world-distance.md).
// Re-pinned 2026-12-17: the blender-assets skill owns imported-GLB inspection and cleanup
// (blender-glb.mjs, re-import check) and the Blender process-safety rules.
// Re-pinned 2026-12-17: /update-playdreams-harness says release signing is off until a key is pinned.
// Re-pinned 2026-12-17: art-investigate offers two tiling routes (jen-make-tileable.mjs or the seam fix).
// The jen agent, ui-concept-generation and video-to-frames-import for the art tooling redo (openai is
// the default image backend, art-gen is the one route to paid images — 2026-12-23).
// Re-pinned 2026-12-23: settings.json (char_extensions is read-only, so it skips the actor stamp).
// Re-pinned 2026-12-24: a fresh godot .mcp.json has no editor bridge (the shipped config.json says
// `editorBridge: "none"`); the unity pin is unchanged.
// Re-pinned 2026-12-24: execute-plan proves a feature before it marks it done (Phase 2 2.1).
// Re-pinned 2026-12-24 (Phase 2, 2.4a): /install-to-existing-game and /test-existing-game no longer
// install, /upgrade-engine only on godot; setup-game, start-from-reference, gds-gdd and
// reference-game-intake stop naming them.
// Re-pinned 2026-12-24: the jen agent's role hash follows its web variant's priced image model, and
// capture-screenshot says how a capture window stays hidden.
// Regenerate it only for a deliberate production change:
// Re-pinned 2026-12-24: engine rules moved to .claude/engine-manual.md, own plan format (2.3, 2.8).
// Re-pinned 2026-12-25 (Phase 3 B1): the unity engine manual and unity-validate name unity-test.mjs.
// Re-pinned 2026-12-25: /new-game and /start-from-reference offer the windows target (Phase 3 B3).
// Re-pinned 2026-12-25: the update command adopts .harness-new scripts and hooks one per command.
// Re-pinned 2026-12-26: /upgrade-engine says that the user decides, and asks to play the game after.
// Re-pinned 2026-12-26: /upgrade-engine has --fix-record and accepts known failing tests by name.
// Re-pinned 2026-12-27: the description of the update command says what it does today.
// Re-pinned 2026-12-27: /upgrade-engine names the project it works on and stops in another worktree.
// Re-pinned 2026-12-27: /upgrade-engine has --report.
// UPDATE_GOLDEN=1 node --test .playdreams/scripts/engine-track-golden.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { installFresh, surfaceHashes } from "./engine-track-fixture.mjs";
import { overlayProjected } from "./lib/manifest-overlay.mjs";
import { installDifferences } from "./lib/prepared-project-testkit.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(HERE, "__fixtures__", "engine-track", "production-golden.json");

// The ONLY deliberate production deltas since the fixture was captured, each with its reason. They
// are command docs, not configuration: the two places a Godot/Unity install offers web now hand off
// to the web track (`engine-track.mjs web`) instead of walking web through the gate ledger. Every
// other surface — settings.json, .mcp.json, CLAUDE.md, AGENTS.md, skills, agents, contexts and the
// other commands — must still match main byte for byte. (new-game.md also asks the genre, v1.168;
// every command carries one tool-run emit line, telemetry plan Wave 2.3; game-status.md lists the
// `knowledge` offer — field-knowledge nominations awaiting the owner, telemetry plan Wave 3.4;
// new-game.md asks intake questions one at a time, _questioning.md, v1.180; select-engine.md runs
// `tool-currency.mjs install` after an engine switch; new-game.md runs the PlayDreams key setup,
// _pd-key-setup.md, pd-gdk plan 3 Task 8; new-game.md allows mcp-probe.mjs for the pd-gdk check,
// pd-gdk plan 5 Task 6; game-status.md prints the gdk-cache discovery line, plan 5 Task 7;
// update-playdreams-harness.md says the key step completes a pending pd-gdk migration, plan 6 Task 2;
// new-game.md and setup-game.md name the design-knowledge server pd-gdk, plan 6 Task 4; game-status,
// new-game, setup-game and select-engine name the PD servers by their pd- names, 2026-11-12 plan;
// update-playdreams-harness.md reports local skills a new harness skill overlaps, agents-write-skills;
// update-playdreams-harness.md gates /migrate-claude-md to track-less engines, web-track update fixes;
// update-playdreams-harness.md cites update-report.json and warns pre-v1.96.0 only, web-track update fixes;
// update-playdreams-harness.md explains mcp-user.json and the .mcp.json auto-adopt, upgrade-fix;
// install-to-existing-game.md says --yes no longer overrides an unsupported engine, web-track update fixes;
// select-engine, new-game and promote switch engines with ONE engine-switch.mjs step (and say it refuses a dirty tree; promote offers it beside the new-project default), web-track update fixes Task 10; .mcp.json when fresh
// installs started on the unified playdreams server, v1.188.1; select-engine.md says "its editor
// bridge" instead of naming gopeak, editor-bridge-as-a-setting 4cf41f68; update-playdreams-harness.md
// names --mark-resolved, already-merged files and the persona overlay, update residue fixes 89f8f405;
// update-playdreams-harness.md says --source defaults to the stamped update-source.json, 4cd852cd;
// playdreams-keys.md is new: /playdreams-keys opens Art Studio on the Keys page; promote.md runs the GDS GDD/architecture skills in the main session, 51b29434;
// playdreams-keys.md gains the trial and connect wording, C5 3071b8f8; new-game, setup-game and
// install-to-existing-game print the trial line instead of running the key setup, sign-in plan C6;
// playdreams-keys opens route keys and new-game, setup-game and install-to-existing-game name the
// Keys page, Keys plan stage 5; settings.json denies Read(./.env) and Read(./.env.local), Keys plan
// stage 8 (G7), and playdreams-keys names Move and Detect, stage 10; install-to-existing-game locates a
// nested game, 4e331304; setup-game checks placement first, existing-game install plan Task 1;
// install-to-existing-game names the report's .md twin, plan Task 5; playdreams-keys names the studio
// listener, e1f69bfa; new-game, setup-game, install-to-existing-game and playdreams-keys tell the user
// paid art stays off until a budget is set, BUDGET_NOT_SET; update-playdreams-harness says a private
// repo needs GitHub read access, 1baff010.)
const INTENDED = {
  // jen agent: art_star + art_set_source join its tool line, phrases trimmed for the size ratchet;
  // art_extract joins it and the extraction-cutout offer is added (2026-12-09); the deps marker
  // follows ART_ETHOS.md's concept-as-build-target rule (E4, 2026-12-17)
  ".claude/agents/jen.md": "313944f86a8028b828f49be99374fddc718e0091178a0040f38d8f26d19fe4b0",
  // settings: the studio-session SessionStart hook (permission record, Jen brief) (2026-12-10);
  // the PreToolUse matcher routes char_ write tools to the actor stamp (characters Task 7, 2026-12-20);
  // hook limits in seconds and onFailure "block" on PreToolUse (Phase 1 1.7b, 2026-12-24);
  // the log-knowledge filters name .claude/engine-manual.md (Phase 2 2.3, 2026-12-24);
  // update-recover.mjs takes a cut-off update back at session start (2026-12-26)
  ".claude/settings.json": "e259953d8f5733e75d937488b4e34ce13ed8886e373e0afe40405203810b7fae",
  // game-status: keep the "done, not verified" label (Phase 2 2.1, 2026-12-24)
  ".claude/commands/game-status.md":
    "92b790dd678785d941e7ef9669e9372845a285486388db33ab1217f8559aa896",
  // new-game records empty scans through the matcher instead of writing the ledger directly; a
  // skipped-by-user scan is the user's to record with `!` (safety-and-control final fix-up, M5).
  // No default engine version (2026-12-20 plan Task 3): godot's version comes from the binary.
  // The reference route is no longer called Godot-only (2026-12-24).
  ".claude/commands/new-game.md":
    "e0d223edefe4d1049a38520168584f2f8971c65f46455ea3a40bdab6739c30fc",
  // Reference intake also records empty scans through the matcher and asks the user to record a skip
  // with `!` (M5).
  ".claude/commands/start-from-reference.md":
    "bb084324c5690e6bcbb700ce67b74352c9acc8af144d3b511afc05d1823a08d2",
  // promote: step 1 runs the advisory play-contract check (GAME.md item D, 2026-12-17)
  ".claude/commands/promote.md": "71b3da93bfe335e5ed595c85d0595a3f1a2adb6439ca91b5d24e385816c2831d",
  // setup-game: step 6 omits --version unless detection gave a concrete one (engine re-review F2,
  // 2026-12-15)
  ".claude/commands/setup-game.md":
    "7ee29f67244d06fe380abbfd2568bd03fc8d75cdb1ca284451bb0ab204a2063a",
  // select-engine: no default engine version (2026-12-20 plan Task 3): step 2 runs
  // engine-version.mjs --engine, uses a detected version, else asks "Which <Engine> version will
  // you use?" and suggests the latest release; the gate goes through scope-state-cli resolve-engine.
  // Sol review fixes (2026-12-20 R7): the version step runs for web too (before the web branch
  // stops), the Unity pointer is unnumbered, and the switch/gate neutral line is relayed once.
  ".claude/commands/select-engine.md":
    "48ad56845f54f2f0f3557752c449b0367002deabb9f5761d4005f61c7d495e7b",
  ".claude/commands/playdreams-keys.md":
    "a0bec4b2f29da4e48170c977be080adc5e689071142874d5be34db57767a4b54",
  // art-studio is new: /art-studio opens the studio and Jen's dedicated session, the listener only
  // as the fallback when her open fails (2026-12-22)
  ".claude/commands/art-studio.md":
    "e914e628f5df14f0a58de6d2ff7ffca03c6f47043b6fab193fb5dbaaa137a4fa",
  // Signed updates explain source selection, tag fallback and user-only overrides; signing is off
  // until a key is pinned (signing dormant, 2026-12-17). Model choices written into model-router.mjs
  // move to the `routing` setting, so only .mcp.json is never auto-resolved (Phase 2 2.5, 2026-12-24).
  // One command, questions with answers, and undo (2026-12-26).
  ".claude/commands/update-playdreams-harness.md":
    "8ad9eb97c57969da4f1b05e695becc907861d41c6cb8f9cd4a1b97f0c6209855",
};

// Surfaces generated by the optional private add-ons (lib/manifest-overlay.mjs `projected`) are left
// out, so the pin is the same from a checkout with or without them.
const PROJECTED = overlayProjected(path.resolve(HERE, "..", ".."));
const corePin = (hashes) =>
  Object.fromEntries(
    Object.entries(hashes).filter(([k]) => !PROJECTED.some((p) => k === p || k.startsWith(p))),
  );

// The one full install of each engine is also the one that is compared file by file with the checkout.
const GODOT_ONLY = [
  ...["autoloads/", ".claude/commands/upgrade-engine.md", ".playdreams/code-templates/"],
  ...[".playdreams/engines/godot/", ".playdreams/mcp-servers/godot-game-engineering/"],
];
const WITHHELD = {
  godot: [".playdreams/engines/unity/", ".playdreams/engines/web/"],
  unity: [...GODOT_ONLY, ".playdreams/engines/web/"],
};
// Pinned by the golden hashes instead, or written by the fixture.
const MADE = [
  ...[".claude/agents/", ".claude/contexts/", ".claude/skills/", ".claude/engine-manual.md"],
  ...[".mcp.json", ".playdreams/config.json"],
];

for (const engine of ["godot", "unity"]) {
  test(`production golden: a fresh ${engine} install is byte-identical to main`, async () => {
    const target = installFresh(engine);
    try {
      const got = corePin(surfaceHashes(target));
      if (process.env.UPDATE_GOLDEN === "1") {
        const all = fs.existsSync(FIXTURE) ? JSON.parse(fs.readFileSync(FIXTURE, "utf8")) : {};
        all[engine] = got;
        fs.mkdirSync(path.dirname(FIXTURE), { recursive: true });
        fs.writeFileSync(FIXTURE, `${JSON.stringify(all, null, 2)}\n`);
        return;
      }
      const want = { ...JSON.parse(fs.readFileSync(FIXTURE, "utf8"))[engine], ...INTENDED };
      assert.deepEqual(got, want);
      assert.deepEqual(
        await installDifferences(target, { withheld: WITHHELD[engine], made: MADE }),
        {
          missing: [],
          extra: [],
          wrong: [],
        },
      );
    } finally {
      fs.rmSync(target, { recursive: true, force: true });
    }
  });
}
