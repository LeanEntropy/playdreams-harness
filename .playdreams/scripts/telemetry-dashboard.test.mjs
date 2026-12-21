import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { normalizeFromReport, renderDashboard } from "./telemetry-dashboard.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const report = JSON.parse(readFileSync(join(here, "__fixtures__/telemetry-report.json"), "utf8"));
const opts = { generatedAt: "2026-07-12T00:00:00.000Z" };

test("normalizeFromReport lifts raw rows (incl. new fields) into the flat shape", () => {
  const d = normalizeFromReport(report);
  assert.equal(d.source, "central");
  assert.equal(d.events.length, 8);
  assert.equal(d.aux.length, 6);
  assert.equal(d.insights.length, 2);
  const search = d.events.find((e) => e.tool === "search_recipes");
  assert.equal(search.match, "direct"); // recipe verdict preserved
  assert.equal(search.query, "match 3 board"); // query text now captured
  assert.deepEqual(search.matched, ["grid-board-interaction-match3", "game-manager-match3"]);
  assert.equal(search.hit, 1); // hit coerced to a bit
  assert.equal(search.resultCount, 3);
  // asset-bank search rows carry query + result summary (backlog #1 + #2).
  const abHit = d.events.find((e) => e.server === "pd-asset-bank" && e.hit === 1);
  const abMiss = d.events.find((e) => e.server === "pd-asset-bank" && e.hit === 0);
  assert.equal(abHit?.query, "cozy wood mahjong tiles");
  assert.equal(abMiss?.query, "neon dragon boss"); // the no-result query
  assert.equal(abMiss?.resultCount, 0);
  const costPass = d.aux.find((a) => a.provider === "openai");
  assert.equal(costPass.outcome, "pass"); // image-gen outcome preserved
  assert.equal(costPass.project, "example-game"); // project on aux for the project filter
  const reply = d.aux.find((a) => a.source === "reply" && a.scope === "page:art-tiles");
  assert.ok(reply); // companion scope preserved
});

test("renderDashboard emits every section heading (incl. the new ones)", () => {
  const html = renderDashboard(normalizeFromReport(report), opts);
  for (const h of [
    "Adoption",
    "Per-project",
    "Per-version",
    "Event kinds",
    "Friction",
    "Godot recipe",
    "Asset-bank search",
    "Image generation",
    "Work by stage",
    "Companion usage",
    "Insights feed",
  ])
    assert.match(html, new RegExp(h), `missing section: ${h}`);
});

test("renderDashboard ships the date-range AND project-filter controls", () => {
  const html = renderDashboard(normalizeFromReport(report), opts);
  assert.match(html, /id="from"/);
  assert.match(html, /id="to"/);
  assert.match(html, /data-preset="7"/);
  assert.match(html, /data-preset="all"/);
  assert.match(html, /id="projects"/); // project chips container
  assert.match(html, /buildChips/); // chip builder embedded
  assert.match(html, /projPass/); // project filter composes with the range
  assert.match(html, /function clientMain/);
});

test("renderDashboard bakes in the raw rows as valid embedded JSON", () => {
  const html = renderDashboard(normalizeFromReport(report), opts);
  const m = html.match(/<script type="application\/json" id="tel-data">([\s\S]*?)<\/script>/);
  assert.ok(m, "embedded JSON block present");
  const data = JSON.parse(m[1].replaceAll("\\u003c", "<"));
  assert.equal(data.events.length, 8);
  assert.equal(data.aux.length, 6);
  const projects = new Set(data.events.map((e) => e.project));
  assert.ok(projects.has("example-game") && projects.has("arcade-game")); // >1 project for the filter
  assert.match(html, /gpt-image-2/); // image backend model embedded
  assert.match(html, /page:art-tiles/); // companion scope embedded
  assert.match(html, /neon dragon boss/); // asset-bank no-result query baked in
  assert.match(html, /match 3 board/); // godot recipe query baked in
});

test("renderDashboard output is fully self-contained (no external resources)", () => {
  const html = renderDashboard(normalizeFromReport(report), opts);
  assert.ok(!/src="http/i.test(html), "no external script/img src");
  assert.ok(!/href="http/i.test(html), "no external href");
  assert.ok(!html.includes("//cdn"), "no cdn reference");
  assert.ok(!/<script src/i.test(html), "no external script tag");
  assert.ok(!/<link\b/i.test(html), "no <link> tag");
  assert.ok(!/https?:\/\//i.test(html), "no absolute URL of any kind");
});

test("renderDashboard degrades gracefully on an empty dataset", () => {
  const html = renderDashboard({});
  assert.match(html, /Adoption/); // headings still render (shell)
  assert.match(html, /data-preset="all"/); // controls still present
  assert.match(html, /id="projects"/); // project container still present
  assert.doesNotThrow(() => renderDashboard()); // no arg at all
  assert.match(html, /id="tel-data"/); // empty data block present
});

test("a capped report is re-sorted oldest-first and says it is capped; off projects are listed", () => {
  const capped = {
    rawEvents: [
      { ts: "2026-10-03T00:00:00Z", project: "a", kind: "mcp" },
      { ts: "2026-10-01T00:00:00Z", project: "a", kind: "mcp" },
    ],
    rawAux: [],
    insightRows: [],
    rawCapped: true,
    rawRowsCap: 50000,
    reportingOff: [
      { project: "quiet-game", version: "1.167.0", off_since: "2026-10-20T00:00:00Z" },
    ],
  };
  const d = normalizeFromReport(capped);
  assert.deepEqual(
    d.events.map((e) => e.ts),
    ["2026-10-01T00:00:00Z", "2026-10-03T00:00:00Z"],
  );
  const html = renderDashboard(d, { generatedAt: "now" });
  assert.match(html, /capped: only the newest 50000 raw rows/);
  assert.match(html, /reporting off \(1\): quiet-game \(v1\.167\.0, since 2026-10-20\)/);
  const plain = renderDashboard(normalizeFromReport({ rawEvents: [], rawAux: [] }), {});
  assert.doesNotMatch(plain, /capped:|reporting off/);
});

test("outdated projects are carried from /report and listed FIRST in the notices (plan 1.3)", () => {
  const d = normalizeFromReport({
    rawEvents: [],
    rawAux: [],
    rawCapped: true,
    rawRowsCap: 50000,
    latestVersion: "1.170.0",
    outdated: [{ project: "roguelike-game", version: "1.114.3", behind: 56, reason: "behind" }],
    reportingOff: [{ project: "quiet", version: "1.167.0", off_since: "2026-10-20T00:00:00Z" }],
  });
  const html = renderDashboard(d, { generatedAt: "now" });
  assert.match(
    html,
    /outdated \(1; current v1\.170\.0\): roguelike-game \(v1\.114\.3, 56 minor behind\)/,
  );
  assert.ok(html.indexOf("outdated (1") < html.indexOf("capped:"));
  assert.ok(html.indexOf("outdated (1") < html.indexOf("reporting off"));
  assert.doesNotMatch(renderDashboard(normalizeFromReport({}), {}), /outdated \(/);
});

// Runs the page's in-browser script against a stub DOM and returns the rendered #app HTML.
function runClient(html) {
  const json = html.match(/id="tel-data">([\s\S]*?)<\/script>/)[1];
  const code = html.match(/<script>(\(function clientMain[\s\S]*?)<\/script>/)[1];
  const cls = { add() {}, remove() {}, toggle() {} };
  const el = () => ({
    value: "",
    textContent: "",
    innerHTML: "",
    classList: cls,
    addEventListener() {},
    querySelectorAll: () => [],
  });
  const els = { "tel-data": { textContent: json } };
  const document = {
    getElementById: (id) => (els[id] ??= el()),
    querySelectorAll: () => [],
    querySelector: () => null,
  };
  runInNewContext(code, { document });
  return els.app.innerHTML;
}

test("bench runs and scratch installs fold into one project each until the toggle lists them", () => {
  const ev = (project) => ({
    ts: "2026-11-01T00:00:00Z",
    project,
    kind: "session",
    engine: "godot",
  });
  const d = normalizeFromReport({
    rawEvents: [
      ev("alpha"),
      ev("20261201-075255-godot-2176b38"),
      ev("20261124-155250-godot-1ed33b7"),
      ev("proj-1.191.1-godot"),
    ],
    rawAux: [],
  });
  const html = renderDashboard(d, opts);
  assert.match(html, /<input type="checkbox" id="all-projects"\/>/);
  // the stub DOM, keeping the toggle's change listener so the test can flip it
  const json = html.match(/id="tel-data">([\s\S]*?)<\/script>/)[1];
  const code = html.match(/<script>(\(function clientMain[\s\S]*?)<\/script>/)[1];
  const cls = { add() {}, remove() {}, toggle() {} };
  const listeners = {};
  const el = (id) => ({
    value: "",
    textContent: "",
    innerHTML: "",
    checked: false,
    classList: cls,
    addEventListener: (type, fn) => {
      listeners[`${id}:${type}`] = fn;
    },
    querySelectorAll: () => [],
  });
  const els = { "tel-data": { textContent: json } };
  const document = {
    getElementById: (id) => (els[id] ??= el(id)),
    querySelectorAll: () => [],
    querySelector: () => null,
  };
  runInNewContext(code, { document });
  const folded = els.app.innerHTML;
  assert.match(folded, /<span class="num">1<\/span><span class="lbl">projects<\/span>/);
  assert.match(folded, /<td>bench runs<\/td>/);
  assert.match(folded, /<td>scratch installs<\/td>/);
  assert.doesNotMatch(folded, /20261201-075255-godot-2176b38/);
  els["all-projects"].checked = true;
  listeners["all-projects:change"]();
  const listed = els.app.innerHTML;
  assert.match(listed, /<td>20261201-075255-godot-2176b38<\/td>/);
  assert.match(listed, /<td>proj-1\.191\.1-godot<\/td>/);
  assert.doesNotMatch(listed, /<td>bench runs<\/td>/);
  assert.match(
    listed,
    /<span class="num">1<\/span><span class="lbl">projects<\/span>/,
    "still field only",
  );
});

test("old MCP server names count in the pd- deep-dives and the friction table", () => {
  const row = (server, tool, extra) => ({
    ts: "2026-11-01T00:00:00Z",
    project: "p",
    kind: "mcp",
    engine: "godot",
    server,
    tool,
    ok: 1,
    ...extra,
  });
  const d = normalizeFromReport({
    rawEvents: [
      row("asset-bank", "search_assets", { query: "tiles", hit: 1 }),
      row("pd-asset-bank", "search_assets", { query: "dragon", hit: 0 }),
      row("godot_game_engineering", "search_recipes", { match: "direct" }),
      row("pd-godot-engineering", "search_recipes", { match: "none" }),
    ],
    rawAux: [],
  });
  assert.deepEqual(
    [...new Set(d.events.map((e) => e.server))],
    ["pd-asset-bank", "pd-godot-engineering"],
  );
  const app = runClient(renderDashboard(d, opts));
  assert.match(
    app,
    /<code>pd-asset-bank<\/code> server[^<]*&mdash; 2 in range: 1 returned assets, 1 returned nothing/,
  );
  assert.match(app, /<code>pd-godot-engineering<\/code> server/);
  assert.match(
    app,
    /<td>search_recipes<\/td><td>2<\/td><td>1<\/td><td>0<\/td><td>1<\/td><td>50%<\/td>/,
  );
  assert.match(app, /<td>godot<\/td><td>pd-asset-bank<\/td><td>2<\/td>/);
  assert.match(app, /<td>godot<\/td><td>pd-godot-engineering<\/td><td>2<\/td>/);
  assert.doesNotMatch(app, /<td>(asset-bank|godot.game.engineering)<\/td>/);
});

test("parseArgs: --from/--to take dates; a non-date --from is still a saved report; a bad date throws", async () => {
  const { parseArgs } = await import("./telemetry-dashboard.mjs");
  const a = parseArgs(["--from", "2026-11-01", "--to", "2026-12-09"]);
  assert.deepEqual([a.range, a.report], [{ from: "2026-11-01", to: "2026-12-09" }, ""]);
  assert.equal(parseArgs(["--from", "saved.json"]).report, "saved.json");
  assert.equal(parseArgs(["--report", "r.json", "--to", "2026-12-09"]).report, "r.json");
  assert.throws(() => parseArgs(["--from", "2026-02-30"]), /real date/);
  assert.throws(() => parseArgs(["--from", "2026-12-09", "--to", "2026-12-01"]), /after/);
});

test("normalizeFromReport applies the range to an older collector's raw rows; the page shows the range", () => {
  const report = {
    rawEvents: [
      {
        ts: "2026-10-31T00:00:00.000Z",
        project: "a",
        kind: "mcp",
        engine: "godot",
        version: "1.199.0",
      },
      {
        ts: "2026-11-02T00:00:00.000Z",
        project: "a",
        kind: "mcp",
        engine: "godot",
        version: "1.200.0",
      },
    ],
    rawAux: [],
    insightRows: [{ ts: "2026-10-01T00:00:00.000Z", project: "a", category: "x" }],
  };
  const ds = normalizeFromReport(report, { from: "2026-11-01", to: "" });
  assert.deepEqual(
    ds.events.map((e) => e.ts),
    ["2026-11-02T00:00:00.000Z"],
  );
  assert.equal(ds.insights.length, 0);
  const html = renderDashboard(ds, { generatedAt: "2026-12-09T00:00:00Z" });
  assert.match(html, /range: 2026-11-01 \.\. latest \(UTC, inclusive\)/);
  assert.match(
    html,
    /\{ h: "Engine"/,
    "the per-project table names engine, version, first seen and insights",
  );
});
