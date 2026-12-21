// The SessionStart stdout budget (banner-fit.mjs). Over the ceiling the cheap lines give way first:
// Tier-3 status lines are withheld, then every offer collapses into one [offers] line, and only then
// does a memory section drop. Under the ceiling the output is exactly the old dispatch stdout.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { livenessBanner } from "../scripts/hook-liveness.mjs";
import { envBannerLines } from "../scripts/lib/env-explain.mjs";
import { AUTO_MARK } from "../scripts/memory-daily.mjs";
import {
  injectDaily,
  injectMemory,
  injectNotes,
  SESSIONSTART_INJECTION_CEILING,
  STATUS_POINTER,
} from "../scripts/memory-inject.mjs";
import { STATUS_LINE_MAX } from "../scripts/memory-status.mjs";
import { datedMemory, GAME_MEMORY, SESSION_NOTES } from "../scripts/paths.mjs";
import { initState, summarizeState } from "../scripts/scope-state.mjs";
import {
  CLASSES,
  fitSessionStart,
  OFFER_NAMES,
  offerLines,
  PART_CLASS,
  renderStdout,
} from "./banner-fit.mjs";
import { composeBanner } from "./session-banner.mjs";
import { ANCHOR_MARK } from "./transcript-anchors.mjs";

const CEIL = SESSIONSTART_INJECTION_CEILING;
const bullets = (n, tag) =>
  Array.from({ length: n }, (_, i) => `- ${tag} ${i} ${"x".repeat(90)}`).join("\n");
const daily = (tag) =>
  `## Handoff\n\n${bullets(60, `${tag}-pinned`)}\n\n${AUTO_MARK}\n\n${bullets(30, `${tag}-auto`)}\n\n${ANCHOR_MARK}\n${bullets(20, `${tag}-anchor`)}\n`;
const pad = (n, tag) => `[${tag}] `.padEnd(n, ".");

// Every memory source past its per-source budget.
const memoryParts = () => ({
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
});

// Every non-memory part at its longest (same sizes as memory-status-ceiling.test.mjs).
function otherParts() {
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
    harnessVersion: "[harness] v1.150.1",
    scopeSummary: summarizeState(initState({ name: "T" }, () => "t")),
    unreadBanner: pad(140, "companion"),
    memoryBudget: ["[memory] overflow", "[memory] MEMORY.md", "[auto-memory] confirmed"]
      .map((p) => `${p} `.padEnd(STATUS_LINE_MAX, "."))
      .join("\n"),
    envDrift: envBannerLines({ publisher, pdKey: { present: false } }).join("\n"),
    envNewKeys: envBannerLines({ newKeys: ["A_KEY", "B_KEY"] }).join("\n"),
    uiConsolidation: pad(161, "ui"),
    vfxJuice: pad(127, "vfx"),
    economyModel: pad(154, "economy"),
    growthNudge: pad(149, "growth"),
    playable: pad(185, "playable"),
    lessons: [pad(110, "lessons"), pad(45, "lessons"), pad(100, "lessons")].join("\n"),
    reconcilePending: true,
    measure: [pad(350, "measure"), pad(350, "measure")].join("\n"),
    engine: [pad(150, "engine"), pad(150, "engine"), pad(150, "engine")].join("\n"),
  };
}

const RECONCILE = composeBanner({ reconcilePending: true });
const linesOf = (parts, cls) =>
  Object.keys(parts)
    .filter((k) => PART_CLASS[k] === cls && parts[k])
    .flatMap((k) => (k === "reconcilePending" ? [RECONCILE] : String(parts[k]).split("\n")));
const sectionOf = (header, body) => `${header}\n${String(body).replace(/\s+$/, "")}`;
const memorySections = (p) =>
  [
    p.gameMemory && sectionOf("=== GAME MEMORY (permanent facts) ===", p.gameMemory),
    p.sessionNotes && sectionOf("=== SESSION NOTES (current status) ===", p.sessionNotes),
    p.todayLog && sectionOf(`=== SESSION LOG: ${p.todayLog.date} ===`, p.todayLog.content),
    p.yesterdayLog &&
      sectionOf(`=== SESSION LOG: ${p.yesterdayLog.date} ===`, p.yesterdayLog.content),
  ].filter(Boolean);

// Deterministic PRNG (mulberry32) so a failing seed reproduces.
function rng(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("property: memory never drops while an offer or status line survives", () => {
  const all = otherParts();
  let drops = 0;
  for (let seed = 1; seed <= 400; seed++) {
    const r = rng(seed);
    const parts = { ...memoryParts() };
    for (const [k, v] of Object.entries(all)) if (r() < 0.6) parts[k] = v;
    const out = fitSessionStart(parts);
    assert.ok(out.length <= CEIL, `seed ${seed}: ${out.length} > ${CEIL}`);
    const kept = new Set(out.split("\n"));
    for (const line of linesOf(parts, "critical"))
      assert.ok(kept.has(line), `seed ${seed}: critical line dropped: ${line.slice(0, 40)}`);
    const memoryDropped = memorySections(parts).some((s) => !out.includes(s));
    if (!memoryDropped) continue;
    drops++;
    for (const line of [...linesOf(parts, "offer"), ...linesOf(parts, "status")])
      assert.ok(!kept.has(line), `seed ${seed}: memory dropped but kept ${line.slice(0, 40)}`);
  }
  assert.ok(drops > 0, "no seed reached a memory drop — the property ran on nothing");
});

test("worst case: every part at max fits the ceiling and keeps MEMORY.md, today and notes", () => {
  const parts = { ...memoryParts(), ...otherParts() };
  assert.ok(renderStdout(parts).length > CEIL, "the fixture must exercise the cap");
  const out = fitSessionStart(parts);
  assert.ok(out.length <= CEIL, `${out.length} > ${CEIL}`);
  const [mem, notes, today] = memorySections(parts);
  for (const s of [mem, notes]) assert.ok(out.includes(s), s.split("\n")[0]);
  assert.ok(out.includes(today.split(ANCHOR_MARK)[0].trimEnd()), "today pinned kept");
  assert.match(
    out,
    /^\[offers\] 9 pending \(env, ui, vfx, economy, growth, playable, lessons, reconcile, measure\) — run \/game-status$/m,
  );
  assert.ok(out.split("\n").find((l) => l.startsWith("[offers]")).length <= 110);
  assert.ok(!/^\[(?:ui|vfx|economy|growth|measure)\] /m.test(out), "no verbose offer survives");
});

test("status is withheld before offers collapse", () => {
  // Shed offers until withholding status alone is enough; vfx is never shed.
  const parts = { ...memoryParts(), ...otherParts() };
  const noStatus = () => renderStdout({ ...parts, memoryBudget: undefined }).length;
  const shed = ["measure", "lessons", "playable", "growthNudge", "economyModel", "engine"];
  shed.push("uiConsolidation", "envNewKeys", "reconcilePending", "hookLiveness", "legacyWarning");
  for (const k of shed) if (noStatus() > CEIL) delete parts[k];
  assert.ok(renderStdout(parts).length > CEIL && noStatus() <= CEIL, "fixture sizing");
  const out = fitSessionStart(parts);
  assert.ok(out.length <= CEIL);
  assert.match(out, /^\[vfx\] /m, "offers stay verbose when withholding status is enough");
  assert.ok(!out.includes("[auto-memory] confirmed"));
  assert.ok(out.includes(STATUS_POINTER) || out.length + STATUS_POINTER.length > CEIL);
});

test("the [capability] status line renders after [art] and drops before any offer collapses", () => {
  const capability = "[capability] 1 harness change set(s) here may help every project.";
  const small = { art: "[art] 1 provenance write failed", capability, vfxJuice: "[vfx] juice" };
  const lines = renderStdout(small).split("\n");
  assert.equal(lines.indexOf(capability), lines.indexOf(small.art) + 1, "right after [art]");
  const parts = { ...memoryParts(), ...otherParts(), capability };
  const noStatus = () => renderStdout({ ...parts, memoryBudget: undefined, capability: undefined });
  const shed = ["measure", "lessons", "playable", "growthNudge", "economyModel", "engine"];
  shed.push("uiConsolidation", "envNewKeys", "reconcilePending", "hookLiveness", "legacyWarning");
  for (const k of shed) if (noStatus().length > CEIL) delete parts[k];
  assert.ok(renderStdout(parts).length > CEIL && noStatus().length <= CEIL, "fixture sizing");
  const out = fitSessionStart(parts);
  assert.ok(!out.includes("[capability]"), "the status line is dropped");
  assert.match(out, /^\[vfx\] /m, "no offer collapsed");
  assert.ok(!out.includes("[offers]"));
});

test("every composeBanner part key maps to exactly one class", () => {
  const src = readFileSync(new URL("./session-banner.mjs", import.meta.url), "utf8");
  const body = src.slice(
    src.indexOf("export function composeBanner"),
    src.indexOf("export function gather"),
  );
  const keys = new Set([...body.matchAll(/\bp\.(\w+)/g)].map((m) => m[1]));
  for (const k of [
    "queue",
    "repo",
    "postSteps",
    "signIn",
    "measure",
    "engine",
    "toolsHealth",
    "tools",
    "toolsUpdates",
    "models",
    "modelsUpdates",
    "studio",
    "art",
    "capability",
    "worktrees",
  ])
    keys.add(k); // added by session-dispatch
  assert.deepEqual([...keys].sort(), Object.keys(PART_CLASS).sort());
  for (const [k, c] of Object.entries(PART_CLASS)) assert.ok(CLASSES.includes(c), `${k}: ${c}`);
  const offers = Object.keys(PART_CLASS).filter((k) => PART_CLASS[k] === "offer");
  assert.deepEqual(offers.sort(), Object.keys(OFFER_NAMES).sort());
});

test("under the ceiling: the stdout is exactly the old dispatch output", () => {
  const typical = {
    harnessVersion: "[harness] v1.150.1",
    scopeSummary: summarizeState(initState({ name: "T" }, () => "t")),
    memoryBudget: "[memory] MEMORY.md holds more than SessionStart injects",
    ...memoryParts(),
    envDrift: envBannerLines({ publisher: { status: "error", code: "E", message: "m" } })[0],
    envNewKeys: envBannerLines({ newKeys: ["A_KEY"] })[0],
    vfxJuice: pad(127, "vfx"),
    reconcilePending: true,
    measure: pad(350, "measure"),
    engine: pad(150, "engine"),
  };
  // The old dispatch printed each of these with its own console.log.
  const { measure, engine, envNewKeys, ...banner } = typical;
  const legacy = [
    composeBanner({ ...banner, envDrift: `${banner.envDrift}\n${envNewKeys}` }),
    measure,
    engine,
  ].join("\n");
  assert.ok(legacy.length <= CEIL);
  assert.equal(fitSessionStart(typical), legacy);
  assert.equal(fitSessionStart({}), "");
});

// The collapsed line says "run /game-status", so the panel must name every offer it could hide.
test("/game-status lists every offer the banner can collapse (derived from PART_CLASS)", () => {
  const collapsible = Object.keys(PART_CLASS).filter((k) => PART_CLASS[k] === "offer");
  for (const key of collapsible) {
    const parts = { [key]: key === "reconcilePending" ? true : `[${key}] pending offer text` };
    const lines = offerLines(parts);
    assert.equal(lines.length, 1, `${key}: the panel lists exactly one line`);
    const want =
      key === "reconcilePending" ? /^\[reconcile\] Pending/ : `[${key}] pending offer text`;
    if (typeof want === "string") assert.equal(lines[0], want);
    else assert.match(lines[0], want);
  }
  assert.deepEqual(offerLines({ scopeSummary: "x", engine: "y" }), [], "non-offers never listed");
});

test("[tools] install health is critical and prints before the unsupported lines", () => {
  assert.equal(PART_CLASS.toolsHealth, "critical");
  const toolsHealth =
    "[tools] gopeak: install broken (missing @modelcontextprotocol/sdk) — run tool-currency.mjs install";
  const out = fitSessionStart({ engine: "[engine] x", toolsHealth, tools: "[tools] t" });
  assert.equal(out, `[engine] x\n${toolsHealth}\n[tools] t`);
});

test("[tools]: unsupported lines are critical; the updates line collapses to `tools` over the ceiling", () => {
  assert.equal(PART_CLASS.tools, "critical");
  assert.equal(PART_CLASS.toolsUpdates, "offer");
  const tools =
    "[tools] ! context7 3.2.3 is unsupported (below the minimum 4.0.0). Ask me to plan the update.";
  const toolsUpdates =
    "[tools] updates: vite 8.1.3 → 8.3.6 (unverified). Ask me to plan an update.";
  assert.equal(
    fitSessionStart({ engine: "[engine] x", tools, toolsUpdates }),
    `[engine] x\n${tools}\n${toolsUpdates}`,
  );
  const out = fitSessionStart({ ...memoryParts(), ...otherParts(), tools, toolsUpdates });
  assert.ok(out.length <= CEIL);
  assert.ok(out.split("\n").includes(tools), "the unsupported line survives");
  assert.match(out, /^\[offers\] \d+ pending \(.*\btools\) — run \/game-status$/m);
  assert.ok(!out.includes(toolsUpdates));
  assert.deepEqual(offerLines({ toolsUpdates }), [toolsUpdates]);
});

test("[update] post-steps backstop line is critical and prints after the repo checks", () => {
  assert.equal(PART_CLASS.postSteps, "critical");
  assert.equal(
    fitSessionStart({ repo: "[repo] r", postSteps: "[update] p", engine: "[engine] e" }),
    "[repo] r\n[update] p\n[engine] e",
  );
});

test("[sign-in] refused-key line is critical and prints right after the post-steps line", () => {
  assert.equal(PART_CLASS.signIn, "critical");
  assert.equal(
    fitSessionStart({ postSteps: "[update] p", signIn: "[sign-in] s", studio: "studio: 1" }),
    "[update] p\n[sign-in] s\nstudio: 1",
  );
});
