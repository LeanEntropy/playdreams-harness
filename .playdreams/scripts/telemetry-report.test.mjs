import assert from "node:assert/strict";
import { test } from "node:test";
import {
  fmtDur,
  renderCentral,
  reportAdoption,
  reportAgents,
  reportArt,
  reportCompanion,
  reportGameplay,
  reportGaps,
  reportMcp,
  reportTiming,
} from "./telemetry-report.mjs";

test("fmtDur renders s/m/h", () => {
  assert.equal(fmtDur(45000), "45s");
  assert.equal(fmtDur(38 * 60000), "38m");
  assert.equal(fmtDur(86 * 60000), "86m"); // below the 90m hour-rollover threshold
  assert.equal(fmtDur(150 * 60000), "2h 30m");
  assert.equal(fmtDur(null), "?");
});

test("reportMcp aggregates calls, err%, and D/P/N usefulness", () => {
  const ev = [
    { kind: "mcp", ctx: {}, server: "asset-bank", tool: "search", ok: true },
    { kind: "mcp", ctx: {}, server: "asset-bank", tool: "search", ok: false },
    { kind: "mcp", ctx: {}, server: "asset-bank", tool: "search", match: "partial" },
  ];
  const out = reportMcp(ev, "");
  assert.match(out, /asset-bank/);
  assert.match(out, /50%/); // 1 of 2 calls errored
  assert.match(out, /0\/1\/0/); // one partial verdict
});

test("reportArt backfills failReason from notes for historical rows", () => {
  const costs = [
    {
      provider: "runcomfy",
      model: "flux",
      outcome: "fail",
      notes: "RunComfy result has no output.image",
    },
    {
      provider: "runcomfy",
      model: "flux",
      outcome: "fail",
      notes: "request timed out after 180000ms",
    },
    { provider: "runcomfy", model: "flux", outcome: "pass" },
  ];
  const out = reportArt(costs);
  assert.match(out, /empty-output:1/);
  assert.match(out, /timeout:1/);
  assert.match(out, /67%/); // 2 of 3 failed
});

test("reportAgents computes first-pass rate + top reasonCodes + SR reject", () => {
  const ev = [
    {
      kind: "agent",
      agent: "jen",
      deliverable: "art-direction",
      outcome: "revised",
      attempt: 2,
      reasonCode: "palette",
    },
    {
      kind: "agent",
      agent: "jen",
      deliverable: "screenshot-review",
      outcome: "rejected",
      attempt: 1,
      reasonCode: "silhouette-64px",
    },
    { kind: "agent", agent: "civi", deliverable: "gdd", outcome: "accepted", attempt: 1 },
  ];
  const out = reportAgents(ev, []);
  assert.match(out, /palette:1/);
  assert.match(out, /civi/);
  assert.match(out, /100%/); // civi first-pass
});

test("reportCompanion splits the response-channel mix", () => {
  const ev = [{ kind: "companion", channel: "prompt", scope: "r7" }];
  const replies = [
    { scope: "s:hud", verdict: "approve", comment: "" }, // used option
    { scope: "s:hud", verdict: "", comment: "looks bad" }, // free-text only
  ];
  const out = reportCompanion(ev, [], replies);
  assert.match(out, /used option {2}.*1/);
  assert.match(out, /free-text only {2}.*1/);
  assert.match(out, /bypass.*1/);
});

test("renderCentral renders raw insight rows (project/category/sev/observation) plus the category summary", () => {
  const r = {
    byKind: [{ kind: "mcp", engine: "godot", genre: "match-3", n: 4 }],
    insights: [{ category: "gotcha", n: 2 }],
    insightRows: [
      {
        project: "example-game",
        version: "1.142.0",
        ts: "2026-06-29",
        category: "gotcha",
        observation: "engine gate fired on config.json not the sentinel",
        severity: "major",
        fingerprint: "abc",
      },
      {
        project: "arcade-game",
        ts: "2026-06-28",
        category: "friction",
        observation: "had to deviate from the documented flow",
        severity: "minor",
        fingerprint: "def",
      },
    ],
  };
  const out = renderCentral(r);
  assert.match(out, /insights by category/); // summary kept
  assert.match(out, /recent insights/); // rows section
  assert.match(out, /example-game/);
  assert.match(out, /engine gate fired/);
  assert.match(out, /major/);
  assert.match(out, /1\.142\.0/); // reporting version rendered
  assert.ok(!out.includes("undefined")); // version-less row renders blank, never "undefined"
});

test("renderCentral warns when insight rows hit the read cap", () => {
  const cap = 3;
  const rows = Array.from({ length: cap }, (_, i) => ({
    project: "p",
    version: "1.142.0",
    category: "gotcha",
    observation: `o${i}`,
    severity: "info",
  }));
  const out = renderCentral({ byKind: [], insightRows: rows, insightRowsCap: cap });
  assert.match(out, /WARNING: insight rows hit the read cap \(3\)/);
  // below the cap -> no warning
  const below = renderCentral({ byKind: [], insightRows: rows.slice(0, 2), insightRowsCap: cap });
  assert.ok(!below.includes("read cap"));
});

test("renderCentral truncates long observations and is robust to missing/empty fields", () => {
  const long = "x".repeat(200);
  const out = renderCentral({
    byKind: [],
    insightRows: [{ project: "p", category: "gotcha", observation: long, severity: "info" }],
  });
  assert.match(out, /\.\.\./); // truncated with an ascii ellipsis
  assert.ok(!out.includes(long)); // full 200-char string not emitted
  // no insightRows -> no rows section, no throw
  assert.ok(!renderCentral({ byKind: [] }).includes("recent insights"));
});

test("reportGameplay counts fix cycles by reason", () => {
  const ev = [
    { kind: "play-iter", featureId: "F1", attempt: 1, reason: "review" },
    { kind: "play-iter", featureId: "F1", attempt: 2, reason: "visual" },
  ];
  const out = reportGameplay(ev, null);
  assert.match(out, /F1 {2,}2 {2,}1 {2,}1/);
});

test("reportGaps ranks none/partial verdicts by server/tool/query (B5)", () => {
  const events = [
    {
      kind: "mcp",
      server: "eng",
      tool: "get_system_recipe",
      match: "none",
      query: "rts formation",
    },
    {
      kind: "mcp",
      server: "eng",
      tool: "get_system_recipe",
      match: "none",
      query: "rts formation",
    },
    { kind: "mcp", server: "eng", tool: "get_system_recipe", match: "partial", query: "idle loop" },
    { kind: "mcp", server: "eng", tool: "get_system_recipe", match: "direct", query: "match-3" },
    { kind: "mcp", server: "docs", tool: "search", match: "none" },
  ];
  const out = reportGaps(events);
  assert.match(out, /rts formation/);
  assert.match(out, /idle loop/);
  assert.match(out, /\(no query recorded\)/);
  assert.ok(!/match-3/.test(out), "direct matches are not gaps");
  const rtsIdx = out.indexOf("rts formation");
  const idleIdx = out.indexOf("idle loop");
  assert.ok(rtsIdx < idleIdx, "more/harder misses rank first");
});

test("reportAdoption shows baseline->latest->delta and never invents a number", () => {
  const ev = [
    {
      kind: "adoption",
      ts: "2026-07-20T00:00:00.000Z",
      metric: "capture-flake-rate",
      value: 0.2,
      phase: "baseline",
      item: "1.2",
    },
    {
      kind: "adoption",
      ts: "2026-07-27T00:00:00.000Z",
      metric: "capture-flake-rate",
      value: 0.05,
      phase: "post",
      item: "1.2",
    },
    { kind: "adoption", ts: "2026-07-27T00:00:00.000Z", metric: "not-a-metric", value: 99 },
  ];
  const out = reportAdoption(ev);
  assert.match(out, /capture-flake-rate/);
  assert.match(out, /-0\.15/); // delta computed from the recorded rows only
  assert.ok(!out.includes("not-a-metric"), "unknown series never render");
  // every unmeasured metric says why, and prints no number
  assert.match(out, /bake-usage .*not collected: /);
  assert.match(out, /parallel-work-rework-rate .*not collected: /);
});

test("reportAdoption flags a post-only measurement as BASELINE MISSING", () => {
  const out = reportAdoption([
    {
      kind: "adoption",
      ts: "2026-07-27T00:00:00.000Z",
      metric: "bake-usage",
      value: 4,
      phase: "post",
    },
  ]);
  assert.match(out, /BASELINE MISSING/);
  assert.match(out, /\(no baseline\)/);
});

// ── absence of data vs absence of a problem ──────────────────────────────────
test("reportGaps distinguishes 'no misses' from 'no verdicts exist'", () => {
  // NO verdicts at all — the view must refuse to answer, and say what to run.
  const noVerdicts = reportGaps([
    { kind: "mcp", server: "x", tool: "y", ok: true },
    { kind: "mcp", server: "x", tool: "y", ok: true },
  ]);
  assert.match(noVerdicts, /0 of 2 calls/);
  assert.match(noVerdicts, /CANNOT ANSWER/);
  assert.match(noVerdicts, /telemetry\.mjs verdict --server/);
  assert.ok(!/no known gaps/.test(noVerdicts), "must never read as good news");

  // Verdicts recorded, all direct — a real measurement, and it says what it does not cover.
  const judged = reportGaps([
    { kind: "mcp", server: "x", tool: "y", ok: true },
    { kind: "mcp", server: "x", tool: "y", ok: true },
    { kind: "mcp", server: "x", tool: "y", match: "direct" },
  ]);
  assert.match(judged, /1 of 2 calls/);
  assert.match(judged, /no gaps among the 1 judged/);
  assert.match(judged, /1 unjudged calls are OUTSIDE this view/);
  assert.ok(!/CANNOT ANSWER/.test(judged));
});

test("reportGaps carries the denominator onto the populated backlog too", () => {
  const out = reportGaps([
    { kind: "mcp", server: "eng", tool: "get_system_recipe", ok: true },
    {
      kind: "mcp",
      server: "eng",
      tool: "get_system_recipe",
      match: "none",
      query: "rts formation",
    },
  ]);
  assert.match(out, /MCP verdicts recorded: 1 of 1 calls/);
  assert.match(out, /rts formation/);
});

test("reportTiming always prints the hook-gate section, and says which kind of empty it is", () => {
  // No hookgate events at all -> cannot distinguish no-friction from not-instrumented.
  const none = reportTiming([], null);
  assert.match(none, /hook-gate blocks \(friction\)/);
  assert.match(none, /no hookgate events recorded at all/);

  // Events exist, none blocked -> a real zero.
  const measured = reportTiming([{ kind: "hookgate", gate: "engine", action: "standdown" }], null);
  assert.match(measured, /0 blocks across 1 recorded hookgate events/);

  const blocked = reportTiming(
    [
      { kind: "hookgate", gate: "engine", action: "block" },
      { kind: "hookgate", gate: "engine", action: "block" },
    ],
    null,
  );
  assert.match(blocked, /engine {2,}2/);
});

// ── the five central sections the Worker returns and renderCentral used to drop ──
const CENTRAL_FIXTURE = {
  byKind: [{ kind: "mcp", engine: "godot", genre: "", n: 1724 }],
  mcp: [{ engine: "godot", server: "plugin_figma_figma", calls: 683, err: 0 }],
  gaps: [{ server: "eng", tool: "get_system_recipe", match: "none", n: 3 }],
  hookgate: [
    { gate: "template-scan", n: 9 },
    { gate: "engine", n: 6 },
  ],
  byProject: [
    { project: "example-game", n: 1600, active_days: 34, last_seen: "2026-08-12T09:00:00.000Z" },
    { project: "unity-game", n: 0, active_days: 0, last_seen: "" },
  ],
  byVersion: [
    { version: "1.113.0", n: 900 },
    { version: "", n: 890 },
  ],
  byDay: Array.from({ length: 45 }, (_, i) => ({ day: `2026-07-${String(i + 1)}`, n: i })),
};

test("renderCentral renders hookgate, gaps, byDay, byProject and byVersion", () => {
  const out = renderCentral(CENTRAL_FIXTURE);
  assert.match(out, /knowledge gaps/);
  assert.match(out, /get_system_recipe/);
  assert.match(out, /hook-gate blocks \(friction\)/);
  assert.match(out, /template-scan {2,}9/);
  assert.match(out, /per-project activity/);
  assert.match(out, /example-game {2,}1600 {2,}34 {2,}2026-08-12/);
  assert.match(out, /unity-game/);
  assert.match(out, /per harness version/);
  assert.match(out, /\(unstamped\) {2,}890/);
  assert.match(out, /events per day \(last 30 of 45 recorded days\)/);
});

test("renderCentral's empty gaps/hookgate report absence of DATA, never absence of a problem", () => {
  const out = renderCentral({
    byKind: [],
    mcp: [{ engine: "godot", server: "eng", calls: 1724, err: 0 }],
  });
  assert.match(out, /no none\/partial verdicts among 1724 MCP calls/);
  assert.match(out, /cannot tell 'the servers answered well' from 'nobody judged'/);
  assert.match(out, /absence of data, not absence of friction/);
  // and it still renders with nothing at all in the payload
  assert.doesNotThrow(() => renderCentral({}));
});

test("renderCentral lists switched-off projects and the raw-row cap", () => {
  const out = renderCentral({
    reportingOff: [
      { project: "quiet-game", version: "1.167.0", off_since: "2026-10-20T00:00:00Z" },
    ],
    rawCapped: true,
    rawRowsCap: 50000,
  });
  assert.match(out, /reporting OFF \(1 project/);
  assert.match(out, /quiet-game/);
  assert.match(out, /capped at the newest 50000/);
  assert.doesNotMatch(renderCentral({}), /reporting OFF|capped at/);
});

test("renderCentral lists OUTDATED projects first (plan 1.3)", () => {
  const out = renderCentral({
    byKind: [{ kind: "mcp", engine: "", genre: "", n: 1 }],
    latestVersion: "1.170.0",
    outdated: [
      { project: "ancient", version: "unknown", behind: null, reason: "unknown", lastSeen: "" },
      {
        project: "roguelike-game",
        version: "1.114.3",
        behind: 56,
        reason: "behind",
        lastSeen: "2026-10-01T00:00:00Z",
      },
    ],
  });
  assert.ok(out.startsWith("OUTDATED (2; current release v1.170.0"));
  assert.match(out, /roguelike-game\s+1\.114\.3\s+56/);
  assert.match(out, /ancient\s+unknown\s+unknown/);
  assert.ok(out.indexOf("OUTDATED") < out.indexOf("events by kind"));
  assert.doesNotMatch(renderCentral({ byKind: [] }), /OUTDATED/);
});

test("3.5 renderCentral: knowledgePending names kb-review.mjs pull; absent or zero prints nothing", () => {
  assert.match(
    renderCentral({ byKind: [], knowledgePending: 4 }),
    /knowledge: 4 rows pending — kb-review\.mjs pull/,
  );
  assert.ok(!renderCentral({ byKind: [] }).includes("knowledge:"));
  assert.ok(!renderCentral({ byKind: [], knowledgePending: 0 }).includes("knowledge:"));
});

// Renamed MCP servers: old-name rows report under the pd- name, one row per server.
const renamedRows = (out, name) => out.split("\n").filter((l) => l.split(/\s+/).includes(name));
const OLD_NAME = /(^|\s)(asset-bank|godot.game.engineering|pd-gdk|game-design-knowledge)\s/m;

test("reportMcp and reportGaps fold old server names into the pd- names", () => {
  const call = (server, tool, extra = { ok: true }) => ({
    kind: "mcp",
    ctx: {},
    server,
    tool,
    ...extra,
  });
  const ev = [
    call("asset-bank", "search_assets"),
    call("pd-asset-bank", "search_assets"),
    call("godot_game_engineering", "get_system_recipe"),
    call("pd-godot-engineering", "get_system_recipe", { ok: false }),
    call("pd-gdk", "search_genres"),
    call("game-design-knowledge", "search_genres"),
    call("pd-game-design-knowledge", "search_genres"),
    call("asset-bank", "search_assets", { match: "none", query: "dragon" }),
    call("pd-asset-bank", "search_assets", { match: "none", query: "dragon" }),
  ];
  const mcp = reportMcp(ev, "").split("verdict coverage")[0];
  assert.doesNotMatch(mcp, OLD_NAME);
  const ab = renamedRows(mcp, "pd-asset-bank");
  assert.equal(ab.length, 1);
  assert.match(ab[0], /search_assets\s+2\s/);
  const gge = renamedRows(mcp, "pd-godot-engineering");
  assert.equal(gge.length, 1);
  assert.match(gge[0], /get_system_recipe\s+2\s+50%/);
  const gdk = renamedRows(mcp, "pd-game-design-knowledge");
  assert.equal(gdk.length, 1);
  assert.match(gdk[0], /search_genres\s+3\s/);
  const gaps = reportGaps(ev);
  assert.doesNotMatch(gaps, OLD_NAME);
  const gapRows = renamedRows(gaps, "pd-asset-bank");
  assert.equal(gapRows.length, 1);
  assert.match(gapRows[0], /dragon\s+2\s+0/);
});

test("renderCentral folds old server names in the MCP and gap rows, summing their counts", () => {
  const out = renderCentral({
    byKind: [],
    mcp: [
      { engine: "godot", server: "godot-game-engineering", calls: 38, err: 2 },
      { engine: "godot", server: "pd-godot-engineering", calls: 2, err: 1 },
      { engine: "godot", server: "asset-bank", calls: 5, err: 0 },
    ],
    gaps: [
      { server: "godot_game_engineering", tool: "get_system_recipe", match: "none", n: 3 },
      { server: "pd-godot-engineering", tool: "get_system_recipe", match: "none", n: 1 },
    ],
  });
  assert.doesNotMatch(out, OLD_NAME);
  const rows = renamedRows(out, "pd-godot-engineering");
  assert.equal(rows.length, 2); // one MCP row + one gap row
  assert.match(rows[0], /godot\s+pd-godot-engineering\s+40\s+3/);
  assert.match(rows[1], /pd-godot-engineering\s+get_system_recipe\s+none\s+4/);
  assert.match(renamedRows(out, "pd-asset-bank")[0], /5\s+0/);
});

test("central renderers strip terminal escapes and control bytes from remote strings", () => {
  const evil = "\x1b]0;pwn\x07name\x1b[2J\x9b31m\r\nx\x00‮";
  const r = {
    latestVersion: evil,
    outdated: [{ project: evil, version: evil, behind: 12, lastSeen: evil }],
    byKind: [{ kind: evil, engine: evil, genre: evil, n: 1 }],
    hookgate: [{ gate: evil, n: 1 }],
    agents: [{ agent: evil, reason: evil, n: 1 }],
    agentCost: [{ role: `dispatch:${evil}`, runs: 1, inputTokens: 1, outputTokens: 1, costUsd: 0 }],
    attemptRows: [
      { attemptId: evil, role: evil, phase: "start", ts: "2026-11-30T00:00:00Z" },
      { attemptId: evil, role: evil, phase: "end", terminal: evil, ts: "2026-11-30T00:01:00Z" },
    ],
    skills: [{ name: evil, n: 1, file: 0, fail: 0 }],
    routes: [{ owner: evil, actor: evil, point: evil, domain: evil, n: 1 }],
    byProject: [{ project: evil, n: 1, active_days: 1, last_seen: evil }],
    byVersion: [{ version: evil, n: 1 }],
    insightRows: [
      { project: evil, version: evil, category: evil, severity: evil, observation: evil },
    ],
  };
  const out = renderCentral(r);
  assert.match(out, /name/);
  assert.doesNotMatch(out, /pwn/, "OSC payload removed with its sequence");
  // Only newline separates lines; no ESC, no other C0/C1 byte, no bidi override survives.
  const bad = [...out].filter((ch) => {
    const c = ch.codePointAt(0);
    if (c === 0x0a) return false;
    return c < 0x20 || (c >= 0x7f && c <= 0x9f) || (c >= 0x202a && c <= 0x202e);
  });
  assert.deepEqual(bad, []);
});
