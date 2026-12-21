import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { AUTO_MARK } from "../scripts/memory-daily.mjs";
import { capTotalInjection, SESSIONSTART_INJECTION_CEILING } from "../scripts/memory-inject.mjs";
import {
  COMPANION_DIR,
  COMPANION_REPLIES,
  datedMemory,
  GAME_MEMORY,
  HOOK_LIVENESS,
  MEMORY_DIR,
  RECONCILE_PENDING,
  SCOPE_STATE,
  SESSION_NOTES,
  STATE_DIR,
} from "../scripts/paths.mjs";
import { initState } from "../scripts/scope-state.mjs";
import { composeBanner, gather, sessionNotesVisible } from "./session-banner.mjs";
import { ANCHOR_MARK } from "./transcript-anchors.mjs";

// Hermetic: the developer's own auto-memory settings must never reach these assertions.
process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";

const FIXED_NOW = new Date("2026-06-18T12:00:00.000Z"); // today 06-18, yesterday 06-17

test("composeBanner: empty parts -> empty string", () => {
  assert.equal(composeBanner({}), "");
  assert.equal(composeBanner(), "");
});

test("composeBanner: a section has header + body and no trailing blank line", () => {
  const out = composeBanner({ scopeSummary: "stage: intake" });
  assert.equal(out, "=== SCOPE STATE (gate ledger) ===\nstage: intake");
  assert.ok(!out.endsWith("\n"));
});

test("composeBanner: all sections render in order", () => {
  const out = composeBanner({
    scopeSummary: "S",
    unreadBanner: "[companion] 2 unread human replies — read: ...",
    gameMemory: "M",
    sessionNotes: "N",
    todayLog: { date: "2026-06-18", content: "T" },
    yesterdayLog: { date: "2026-06-17", content: "Y" },
    reconcilePending: true,
  });
  const order = [
    "=== SCOPE STATE (gate ledger) ===",
    "[companion] 2 unread",
    "=== GAME MEMORY (permanent facts) ===",
    "=== SESSION NOTES (current status) ===",
    "=== SESSION LOG: 2026-06-18 ===",
    "=== SESSION LOG: 2026-06-17 ===",
    "[reconcile] Pending",
  ];
  let last = -1;
  for (const needle of order) {
    const i = out.indexOf(needle);
    assert.ok(i > last, `"${needle}" out of order`);
    last = i;
  }
});

test("sessionNotesVisible: comments/empty only -> false; real content -> true", () => {
  assert.equal(sessionNotesVisible("<!-- a -->\n\n<!-- b -->\n"), false);
  assert.equal(sessionNotesVisible(""), false);
  assert.equal(sessionNotesVisible("<!-- hdr -->\n## Status\nbuilding the grid\n"), true);
});

function tmp() {
  return makeTempDir("ph-banner-");
}

test("SessionStart warns about a lost production Stop even before the first heartbeat", () => {
  const root = tmp();
  mkdirSync(join(root, STATE_DIR), { recursive: true });
  mkdirSync(join(root, ".claude"));
  const config = join(root, ".playdreams/config.json");
  const settings = join(root, ".claude/settings.json");
  const banner = () => composeBanner(gather(root, FIXED_NOW));
  writeFileSync(config, JSON.stringify({ engine: "godot" }));
  writeFileSync(settings, '{"hooks":{"Stop":[]}}');
  assert.match(banner(), /\[hooks\].*Stop.*\.claude\/settings\.json/);
  const entry = { type: "command", command: "node .playdreams/hooks/stop-dispatch.mjs" };
  writeFileSync(settings, JSON.stringify({ hooks: { Stop: [{ hooks: [entry] }] } }));
  assert.doesNotMatch(banner(), /\[hooks\]/);
  writeFileSync(join(root, HOOK_LIVENESS), '{"pretool":{"n":50},"stop":{"n":0}}');
  assert.match(banner(), /\[hooks\].*Stop.*50/);
  writeFileSync(config, JSON.stringify({ engine: "web" }));
  assert.doesNotMatch(banner(), /\[hooks\]/);
});

test("gather: a pre-restructure project surfaces the legacy-layout warning first", () => {
  const root = tmp();
  try {
    mkdirSync(join(root, ".civi"), { recursive: true }); // legacy state dir, no var/
    const p = gather(root, FIXED_NOW);
    assert.match(p.legacyWarning, /Legacy harness layout detected/);
    assert.match(composeBanner(p), /^\[layout\] Legacy harness layout/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("gather: empty project -> no parts", () => {
  const root = tmp();
  try {
    assert.deepEqual(gather(root, FIXED_NOW), {});
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("gather: picks up MEMORY.md, scope-state, dated logs, reconcile flag", () => {
  const root = tmp();
  try {
    writeFileSync(join(root, GAME_MEMORY), "# Game facts\ncozy puzzle\n");
    mkdirSync(join(root, STATE_DIR), { recursive: true });
    writeFileSync(join(root, SCOPE_STATE), JSON.stringify(initState({ name: "T" }, () => "t")));
    writeFileSync(join(root, RECONCILE_PENDING), "{}");
    mkdirSync(join(root, MEMORY_DIR), { recursive: true });
    writeFileSync(join(root, datedMemory("2026-06-18")), "today log");
    writeFileSync(join(root, datedMemory("2026-06-17")), "yesterday log");

    const p = gather(root, FIXED_NOW);
    assert.match(p.gameMemory, /cozy puzzle/);
    assert.equal(typeof p.scopeSummary, "string");
    assert.ok(p.scopeSummary.length > 0);
    // Logs are now PROJECTED for injection: the pinned content survives and a recovery pointer is
    // appended (naming the on-disk file + transcript-search), rather than the raw file being injected.
    assert.equal(p.todayLog.date, "2026-06-18");
    assert.match(p.todayLog.content, /today log/);
    assert.match(p.todayLog.content, /\[handoff\].*transcript-search\.mjs/);
    assert.equal(p.yesterdayLog.date, "2026-06-17");
    assert.match(p.yesterdayLog.content, /yesterday log/);
    assert.equal(p.reconcilePending, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("gather + cap: four maxed memory sources render under the ceiling, keeping priorities", () => {
  const root = tmp();
  try {
    // Each source larger than its injection budget, so projection MUST bite.
    const bulk = (tag, n) =>
      Array.from({ length: n }, (_, i) => `- ${tag} ${i} ${"x".repeat(60)}`).join("\n");
    const daily = (pin, anc) =>
      `# Handoff\n\n${pin}\n\n${AUTO_MARK}\n\nAUTO-DROP-ME ${bulk("auto", 40)}\n\n${ANCHOR_MARK}\n\n${anc}`;
    writeFileSync(join(root, GAME_MEMORY), `# MEMORY-FACTS\n\n${bulk("fact", 60)}`);
    mkdirSync(join(root, dirname(SESSION_NOTES)), { recursive: true });
    writeFileSync(join(root, SESSION_NOTES), `## Status\n\nNOTES-KEEP\n${bulk("note", 60)}`);
    writeFileSync(
      join(root, datedMemory("2026-06-18")),
      daily(`TODAY-KEEP\n${bulk("t", 60)}`, bulk("- scripts: a.mjs", 20)),
    );
    writeFileSync(
      join(root, datedMemory("2026-06-17")),
      daily(`YEST\n${bulk("y", 60)}`, bulk("- scripts: b.mjs", 20)),
    );

    const p = gather(root, FIXED_NOW);
    const final = capTotalInjection(composeBanner(p), SESSIONSTART_INJECTION_CEILING);
    assert.ok(final.length <= SESSIONSTART_INJECTION_CEILING, `final ${final.length} ≤ 9000`);
    assert.ok(final.includes("MEMORY-FACTS"), "MEMORY.md (highest priority) survives");
    assert.ok(final.includes("TODAY-KEEP"), "today pinned survives");
    assert.ok(!final.includes("AUTO-DROP-ME"), "auto-region bullets are never injected");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("gather: session-notes shown only with real content; companion banner counts unread", () => {
  const root = tmp();
  try {
    mkdirSync(join(root, dirname(SESSION_NOTES)), { recursive: true });
    writeFileSync(join(root, SESSION_NOTES), "<!-- only a comment -->\n\n");
    assert.equal(gather(root, FIXED_NOW).sessionNotes, undefined);
    writeFileSync(join(root, SESSION_NOTES), "<!-- h -->\n## Status\nworking\n");
    assert.match(gather(root, FIXED_NOW).sessionNotes, /working/);

    mkdirSync(join(root, COMPANION_DIR), { recursive: true });
    writeFileSync(
      join(root, COMPANION_REPLIES),
      JSON.stringify({
        ts: "2026-06-18T00:00:00Z",
        scope: "x",
        ref: "r",
        verdict: "approve",
        comment: "",
      }) + "\n",
    );
    const banner = gather(root, FIXED_NOW).unreadBanner;
    assert.match(banner, /\[companion\] 1 unread human reply/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("composeBanner: env-drift line renders when present", () => {
  const out = composeBanner({
    envDrift: "[env] 2 new config key(s) available in .env.example — run: ...",
  });
  assert.match(out, /^\[env\] 2 new config key/);
});

test("composeBanner: UI-consolidation nudge renders when present", () => {
  const out = composeBanner({
    uiConsolidation: "[ui] 3 UI screens and no template consolidation yet — dispatch Jen ...",
  });
  assert.match(out, /^\[ui\] 3 UI screens/);
});

test("gather: nudges UI consolidation at 3+ screens when not yet proposed; silent once proposed", () => {
  const root = tmp();
  try {
    mkdirSync(join(root, "scenes/ui"), { recursive: true });
    for (const s of ["pause_screen", "game_over", "settings"])
      writeFileSync(join(root, `scenes/ui/${s}.tscn`), "[gd_scene]");
    assert.match(gather(root, FIXED_NOW).uiConsolidation, /3 UI screens/);
    // once scope-state records uiTemplates.proposed, the nudge goes away
    mkdirSync(join(root, ".playdreams/var/state"), { recursive: true });
    writeFileSync(
      join(root, ".playdreams/var/state/scope-state.json"),
      JSON.stringify({ schemaVersion: 1, uiTemplates: { proposed: true } }),
    );
    assert.equal(gather(root, FIXED_NOW).uiConsolidation, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("gather: prototype lane -> no VFX or UI-consolidation nudge (deferred to /promote)", () => {
  const root = tmp();
  try {
    mkdirSync(join(root, "scenes/ui"), { recursive: true });
    for (const s of ["pause_screen", "game_over", "settings"])
      writeFileSync(join(root, `scenes/ui/${s}.tscn`), "[gd_scene]");
    mkdirSync(join(root, STATE_DIR), { recursive: true });
    const feature = { id: "f1", status: "done" };
    writeFileSync(join(root, SCOPE_STATE), JSON.stringify({ schemaVersion: 1, feature }));
    const prod = gather(root, FIXED_NOW);
    assert.match(prod.vfxJuice, /Core loop works/);
    assert.match(prod.uiConsolidation, /3 UI screens/);
    const proto = { schemaVersion: 1, lane: "prototype", feature };
    writeFileSync(join(root, SCOPE_STATE), JSON.stringify(proto));
    const p = gather(root, FIXED_NOW);
    assert.equal(p.vfxJuice, undefined);
    assert.equal(p.uiConsolidation, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("composeBanner: VFX/juice nudge renders when present", () => {
  const out = composeBanner({
    vfxJuice: "[vfx] Core loop works and no VFX plan yet — dispatch Jen ...",
  });
  assert.match(out, /^\[vfx\] Core loop works/);
});

test("gather: nudges VFX when the core loop works & not proposed; silent once proposed", () => {
  const root = tmp();
  try {
    // a done feature in scope-state is a works-now signal, and no vfx-plan.json exists yet
    mkdirSync(join(root, STATE_DIR), { recursive: true });
    writeFileSync(
      join(root, SCOPE_STATE),
      JSON.stringify({ schemaVersion: 1, feature: { id: "f1", status: "done" } }),
    );
    assert.match(gather(root, FIXED_NOW).vfxJuice, /Core loop works/);
    // once scope-state records vfxPlan.proposed, the nudge goes away
    writeFileSync(
      join(root, SCOPE_STATE),
      JSON.stringify({
        schemaVersion: 1,
        feature: { id: "f1", status: "done" },
        vfxPlan: { proposed: true },
      }),
    );
    assert.equal(gather(root, FIXED_NOW).vfxJuice, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("composeBanner: economy nudge renders when present", () => {
  const out = composeBanner({
    economyModel: "[economy] GDD approved and no economy model yet — dispatch Civi ...",
  });
  assert.match(out, /^\[economy\] GDD approved/);
});

test("gather: nudges the economy model once Gate B + GDD land; silent once proposed", () => {
  const root = tmp();
  try {
    mkdirSync(join(root, STATE_DIR), { recursive: true });
    mkdirSync(join(root, "docs"), { recursive: true });
    writeFileSync(join(root, "docs/GDD.md"), "# GDD");
    writeFileSync(
      join(root, SCOPE_STATE),
      JSON.stringify({ schemaVersion: 1, gates: { B_gdd: { status: "approved" } } }),
    );
    assert.match(gather(root, FIXED_NOW).economyModel, /economy-model-generation/);
    // once scope-state records economyModel.proposed, the nudge goes away
    writeFileSync(
      join(root, SCOPE_STATE),
      JSON.stringify({
        schemaVersion: 1,
        gates: { B_gdd: { status: "approved" } },
        economyModel: { proposed: true },
      }),
    );
    assert.equal(gather(root, FIXED_NOW).economyModel, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("composeBanner: growth nudge renders when present", () => {
  const out = composeBanner({
    growthNudge: "[growth] GDD approved and no growth model yet — dispatch Dani ...",
  });
  assert.match(out, /^\[growth\] GDD approved/);
});

test("gather: nudges the growth model once Gate B + GDD land; silent once proposed", () => {
  const root = tmp();
  try {
    mkdirSync(join(root, STATE_DIR), { recursive: true });
    mkdirSync(join(root, "docs"), { recursive: true });
    writeFileSync(join(root, "docs/GDD.md"), "# GDD");
    writeFileSync(
      join(root, SCOPE_STATE),
      JSON.stringify({ schemaVersion: 1, gates: { B_gdd: { status: "approved" } } }),
    );
    assert.match(gather(root, FIXED_NOW).growthNudge, /growth-model-generation/);
    // once scope-state records growthModel.proposed, the nudge goes away
    writeFileSync(
      join(root, SCOPE_STATE),
      JSON.stringify({
        schemaVersion: 1,
        gates: { B_gdd: { status: "approved" } },
        growthModel: { proposed: true },
      }),
    );
    assert.equal(gather(root, FIXED_NOW).growthNudge, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("composeBanner: the harness version is one line, above the scope-state section", () => {
  const out = composeBanner({
    harnessVersion: "[harness] v1.107.0",
    scopeSummary: "stage: intake",
  });
  assert.equal(out, "[harness] v1.107.0\n\n=== SCOPE STATE (gate ledger) ===\nstage: intake");
});

test("gather: prints the harness version — the tracked manifest outranks a stale marker", () => {
  const root = tmp();
  try {
    mkdirSync(join(root, ".playdreams"), { recursive: true });
    writeFileSync(
      join(root, ".playdreams/template-manifest.json"),
      JSON.stringify({ templateVersion: "1.99.0" }),
    );
    assert.equal(gather(root, FIXED_NOW).harnessVersion, "[harness] v1.99.0");
    writeFileSync(
      join(root, ".playdreams/harness-version.json"),
      JSON.stringify({ version: "1.97.0" }),
    );
    assert.equal(gather(root, FIXED_NOW).harnessVersion, "[harness] v1.99.0");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("gather: surfaces env drift when .env lacks a seen-baseline key", () => {
  const root = tmp();
  try {
    mkdirSync(join(root, ".playdreams"), { recursive: true });
    writeFileSync(
      join(root, ".env.example"),
      "# OpenAI.\nOPENAI_API_KEY=\n# Gemini.\nGEMINI_API_KEY=\n",
    );
    writeFileSync(join(root, ".env"), "OPENAI_API_KEY=sk-SECRET\n");
    writeFileSync(
      join(root, ".playdreams/harness-version.json"),
      JSON.stringify({ envKeysSeen: ["OPENAI_API_KEY"] }),
    );
    const p = gather(root, FIXED_NOW);
    assert.match(p.envNewKeys, /\[env\] 1 new config key/);
    assert.match(p.envNewKeys, /GEMINI_API_KEY/);
    assert.ok(!p.envNewKeys.includes("sk-SECRET"), "no value leaked into the banner");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── the director's playable checkout ────────────────────────────────────────

test("the playable-checkout line appears only when there is one AND it needs something", () => {
  assert.equal(
    composeBanner({}).includes("[playable]"),
    false,
    "silent when nothing is registered",
  );
  assert.match(
    composeBanner({
      playable: "[playable] the director's playable checkout is 3 commit(s) behind",
    }),
    /\[playable\].*3 commit\(s\) behind/,
  );
});

test("gather() never lets the playable check block the banner", () => {
  // A directory that is not a git repository at all: playableStatus returns `unknown`, which is
  // not an actionable state and must produce no nag — and, whatever it returns, gather() must
  // still hand back the rest of the banner rather than throwing out of the SessionStart hook.
  const root = tmp();
  try {
    const p = gather(root, FIXED_NOW);
    assert.equal(p.playable, undefined, "`unknown` is not an actionable state and must not nag");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a missing publisher file is SHOWN (never swallowed) and the rest of the banner still renders", async () => {
  const { writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { makeTempDir } = await import("../scripts/lib/test-tmp.mjs");
  const root = makeTempDir("banner-pub-");
  const missing =
    process.platform === "win32"
      ? "C:\\projects\\pd-nowhere-studio-7f3a\\.env.publisher"
      : "/srv/pd-nowhere-studio-7f3a/.env.publisher";
  writeFileSync(join(root, ".env"), `PUBLISHER_ENV_FILE=${missing}\n`);
  const banner = composeBanner(gather(root));
  assert.match(banner, /PUBLISHER_ENV_FILE PUBLISHER_MISSING/);
  // Keys plan G5: diagnostics name the file by role, never by path.
  assert.match(banner, /publisher file \(PUBLISHER_ENV_FILE\) does not exist/);
  assert.doesNotMatch(banner, /pd-nowhere-studio-7f3a/);
});

test("agent lessons: staged or applied ones leave the banner unchanged (gather -> composeBanner)", () => {
  const root = makeTempDir("pd-banner-agent-lessons-");
  const banner = () => String(composeBanner(gather(root)));
  const before = banner();
  const dir = join(root, ".playdreams", "var", "lessons");
  mkdirSync(dir, { recursive: true });
  const c = {
    id: "L-20261026-aaaaaa",
    kind: "agent-lesson",
    role: "jen",
    lesson: "x",
    status: "proposed",
  };
  writeFileSync(join(dir, `${c.id}.json`), JSON.stringify(c));
  assert.equal(banner(), before);
  writeFileSync(join(dir, `${c.id}.json`), JSON.stringify({ ...c, status: "applied" }));
  assert.equal(banner(), before);
});
