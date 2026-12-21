// The Tier-3 status lines share the SessionStart ceiling with injected memory: capTotalInjection
// drops memory sections once the whole banner passes it. Two guarantees:
// 1. Over worst-case memory (every source past its per-source budget) every Tier-3 line fits at its
//    maximum length and nothing is dropped. If this fails, shorten STATUS_LINE_MAX — never raise a
//    budget.
// 2. A FULLY active banner (every optional non-memory line firing) passes the ceiling with no
//    Tier-3 line at all, so no line cap can make room there. The status lines are withheld before
//    any memory section drops: the memory kept is exactly what the same banner without them keeps.
import assert from "node:assert/strict";
import { test } from "node:test";
import { composeBanner } from "../hooks/session-banner.mjs";
import { ANCHOR_MARK } from "../hooks/transcript-anchors.mjs";
import { livenessBanner } from "./hook-liveness.mjs";
import { envBannerLines } from "./lib/env-explain.mjs";
import { AUTO_MARK } from "./memory-daily.mjs";
import {
  capTotalInjection,
  injectDaily,
  injectMemory,
  injectNotes,
  SESSIONSTART_INJECTION_CEILING,
  STATUS_POINTER,
} from "./memory-inject.mjs";
import { STATUS_LINE_MAX } from "./memory-status.mjs";
import { datedMemory, GAME_MEMORY, SESSION_NOTES } from "./paths.mjs";
import { initState, summarizeState } from "./scope-state.mjs";

const bullets = (n, tag) =>
  Array.from({ length: n }, (_, i) => `- ${tag} ${i} ${"x".repeat(90)}`).join("\n");
const daily = (tag) =>
  `## Handoff\n\n${bullets(60, `${tag}-pinned`)}\n\n${AUTO_MARK}\n\n${bullets(30, `${tag}-auto`)}\n\n${ANCHOR_MARK}\n${bullets(20, `${tag}-anchor`)}\n`;

function worstCaseParts() {
  return {
    harnessVersion: "[harness] v1.149.1",
    scopeSummary: summarizeState(initState({ name: "T" }, () => "t")),
    gameMemory: injectMemory(`# Facts\n\n${bullets(80, "fact")}\n`, GAME_MEMORY),
    sessionNotes: injectNotes(`## Status\n\n${bullets(40, "note")}\n`, SESSION_NOTES),
    todayLog: {
      date: "2026-09-24",
      content: injectDaily(daily("today"), "today", datedMemory("2026-09-24")),
    },
    yesterdayLog: {
      date: "2026-09-23",
      content: injectDaily(daily("yday"), "yesterday", datedMemory("2026-09-23")),
    },
  };
}

const tier3 = ["[memory] overflow", "[memory] MEMORY.md", "[auto-memory] confirmed"]
  .map((p) => `${p} `.padEnd(STATUS_LINE_MAX, "."))
  .join("\n");

// Every optional non-memory line session-banner.mjs gather() can print, at its longest fixed text
// as measured from the source (the literals live inline in gather(), so their lengths are pinned
// here), and the count-bearing ones at realistic sizes. Remeasure when a banner line changes.
function fullyActive() {
  const pad = (n, tag) => `[${tag}] `.padEnd(n, ".");
  const publisher = {
    status: "error",
    code: "ENOENT",
    message: "file not found",
    duplicates: ["X"],
    deprecated: ["Y"],
  };
  return {
    hookLiveness: livenessBanner({
      status: "blackout-suspected",
      detail: "no PreToolUse heartbeat in the last 12 tool calls",
    }),
    legacyWarning: pad(160, "layout"),
    unreadBanner: pad(140, "companion"),
    envDrift: envBannerLines({
      newKeys: ["A_KEY", "B_KEY"],
      publisher,
      pdKey: { present: false },
    }).join("\n"),
    uiConsolidation: pad(161, "ui"),
    vfxJuice: pad(127, "vfx"),
    economyModel: pad(154, "economy"),
    growthNudge: pad(149, "growth"),
    playable: pad(185, "playable"),
    lessons: [pad(110, "lessons"), pad(45, "lessons"), pad(100, "lessons")].join("\n"),
    reconcilePending: true,
  };
}

test("every Tier-3 line active at max length drops no memory section", () => {
  const parts = worstCaseParts();
  const without = composeBanner(parts);
  const withLines = composeBanner({ ...parts, memoryBudget: tier3 });
  assert.equal(capTotalInjection(without, SESSIONSTART_INJECTION_CEILING), without);
  assert.equal(
    capTotalInjection(withLines, SESSIONSTART_INJECTION_CEILING),
    withLines,
    `banner with Tier-3 lines is ${withLines.length} chars; a memory section was dropped`,
  );
});

test("fully active banner: status lines are withheld before any memory section", () => {
  const parts = { ...worstCaseParts(), ...fullyActive() };
  const without = composeBanner(parts);
  assert.ok(without.length > SESSIONSTART_INJECTION_CEILING, "the fixture must exercise the cap");
  const cappedWithout = capTotalInjection(without, SESSIONSTART_INJECTION_CEILING);
  const cappedWith = capTotalInjection(
    composeBanner({ ...parts, memoryBudget: tier3 }),
    SESSIONSTART_INJECTION_CEILING,
  );
  assert.ok(cappedWith.length <= SESSIONSTART_INJECTION_CEILING);
  assert.ok(!/^\[(memory|auto-memory)\] (overflow|MEMORY|confirmed)/m.test(cappedWith));
  const lines = cappedWith.split("\n").filter((l) => l !== STATUS_POINTER);
  assert.equal(lines.join("\n"), cappedWithout, "Tier-3 lines cost no memory");
});

test("under the ceiling nothing is withheld", () => {
  const banner = composeBanner({ harnessVersion: "[harness] v1", memoryBudget: tier3 });
  assert.equal(capTotalInjection(banner, SESSIONSTART_INJECTION_CEILING), banner);
});
