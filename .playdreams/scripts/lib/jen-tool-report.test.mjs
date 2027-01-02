// @policy-exempt: copies the three capability input files into a fixture project; a unit test, not a repo-wide rule
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadJenInputs } from "../model-report.mjs";
import {
  grantBuckets,
  granted,
  jenTasks,
  jenToolReport,
  renderJenReport,
} from "./jen-tool-report.mjs";
import { makeTempDir, spawnEnvForTests } from "./test-tmp.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const REV = "0683814117bd";
const T = (s) => `2026-11-29T10:${String(s).padStart(2, "0")}:00.000Z`;

// One Jen attempt (start/end window) with telemetry in its window, a legacy row, and noise.
const RUNS = [
  {
    ts: T(0),
    role: "dispatch:jen",
    model: "opus",
    task: "Restyle the HUD",
    outcome: "started",
    phase: "start",
    attemptId: "toolu_A",
  },
  {
    ts: T(9),
    role: "dispatch:jen",
    model: "opus",
    task: "Restyle the HUD",
    outcome: "unverified",
    phase: "end",
    attemptId: "toolu_A",
    terminal: "completed",
  },
  {
    ts: T(20),
    role: "dispatch:jen",
    model: "sonnet",
    task: "Palette swap",
    outcome: "unreviewed",
    dispatchId: "toolu_B",
  },
  { ts: T(1), role: "dispatch:general-purpose", model: "opus", outcome: "unreviewed" },
];
const EVENTS = [
  { ts: T(2), kind: "mcp", server: "playdreams", tool: "art_list", ok: true, roleRev: REV },
  {
    ts: T(3),
    kind: "mcp",
    server: "playdreams",
    tool: "art_generate_image",
    ok: false,
    roleRev: REV,
  },
  { ts: T(4), kind: "tool-run", via: "skill", name: "inspiration", outcome: "ok", roleRev: REV },
  { ts: T(5), kind: "tool-run", via: "skill", name: "other", outcome: "ok", roleRev: REV },
  {
    ts: T(6),
    kind: "tool-run",
    via: "script",
    name: "jen-verdict",
    outcome: "verdict-no",
    failReason: "rejected",
  },
  {
    ts: T(7),
    kind: "tool-run",
    via: "script",
    name: "jen-verdict",
    outcome: "fail",
    failReason: "exit:1",
  },
  {
    ts: T(7),
    kind: "tool-run",
    via: "script",
    name: "jen-verdict",
    outcome: "tool-failed",
    failReason: "write-failed",
  },
  {
    ts: T(8),
    kind: "tool-run",
    via: "script",
    name: "jen-seam-check",
    outcome: "other",
    failReason: "exit:2",
  },
  { ts: T(8), kind: "tool-run", via: "script", name: "model-router", outcome: "fail" },
  { ts: T(8), kind: "hookgate", gate: "art-record", action: "block" },
  { ts: T(8), kind: "hookgate", gate: "budget-guard", action: "block" },
  { ts: T(30), kind: "mcp", server: "context7", tool: "query-docs", ok: false, roleRev: "none" },
];
const TOOLS = [
  "Read",
  "Skill",
  "mcp__pd-asset-bank__*",
  "mcp__playdreams__art_list",
  "mcp__playdreams__art_generate_image",
];

test("grantBuckets and granted: core vs per-server, a glob covers its server", () => {
  assert.deepEqual(grantBuckets(TOOLS), {
    total: 5,
    core: 2,
    buckets: { "pd-asset-bank": 1, playdreams: 2 },
  });
  assert.ok(granted(TOOLS, "pd-asset-bank", "search_assets"));
  assert.ok(granted(TOOLS, "playdreams", "art_list"));
  assert.ok(!granted(TOOLS, "playdreams", "studio_open"));
});

test("jenTasks: an attempt gets a start/end window; a legacy row has none", () => {
  const t = jenTasks(RUNS);
  assert.equal(t.length, 2);
  const a = t.find((x) => x.id === "toolu_A");
  assert.ok(a.from && a.to && a.from < a.to);
  assert.equal(a.outcome, "unverified");
  const b = t.find((x) => x.id === "toolu_B");
  assert.equal(b.from, null);
});

test("jenToolReport: selection errors split from tool faults and verdict-no; per-task use", () => {
  const r = jenToolReport({
    runs: RUNS,
    events: EVENTS,
    tools: TOOLS,
    skills: ["inspiration", "x"],
    jenRevs: new Set([REV]),
  });
  assert.deepEqual(r.errors, { "skill-fail": 1, "mcp-error": 1, "script-misuse": 1 });
  assert.equal(r.errorTotal, 3);
  assert.deepEqual(r.faults, { "tool-failed": 1, unverifiable: 1 });
  assert.equal(r.context["art-gate-deny"], 1, "art denials are context, outside the total");
  assert.deepEqual(r.scripts["jen-verdict"], {
    runs: 3,
    ok: 0,
    "verdict-no": 1,
    misuse: 1,
    "tool-failed": 1,
    unverifiable: 0,
  });
  assert.ok(!r.scripts["model-router"], "only jen-* scripts are counted");
  const a = r.tasks.find((t) => t.id === "toolu_A");
  assert.deepEqual(a.used, [
    "mcp:playdreams/art_generate_image",
    "mcp:playdreams/art_list",
    "skill:inspiration",
    "skill:other",
  ]);
  assert.equal(a.grantUsedShare, 2 / 5);
  assert.equal(r.grant.skillsVisible, 2);
  assert.equal(r.jenEvents, 4, "the context7 row is not Jen's");
  const text = renderJenReport(r);
  assert.match(text, /tool-selection errors: 3/);
  assert.match(text, /no start\/end window \(legacy row\)/);
  assert.match(text, /jen-verdict\s+3/);
});

test("jenToolReport on empty telemetry reports zeros, never throws", () => {
  const r = jenToolReport({});
  assert.equal(r.errorTotal, 0);
  assert.match(renderJenReport(r), /no Jen dispatch recorded/);
});

/** A fixture project: the capability inputs copied from this repo plus the fixture logs. */
function fixtureProject() {
  const root = makeTempDir("pd-jen-report-");
  for (const rel of [
    ".playdreams/personas/capabilities.json",
    ".playdreams/scripts/playdreams-mcp/pinned-catalogue.json",
    ".playdreams/scripts/playdreams-mcp/local-tools.json",
  ]) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    copyFileSync(join(REPO, rel), join(root, rel));
  }
  mkdirSync(join(root, ".playdreams", "skills", "inspiration"), { recursive: true });
  writeFileSync(
    join(root, ".playdreams", "skills", "inspiration", "SKILL.md"),
    "---\nname: inspiration\n---\n",
  );
  const tr = join(root, ".playdreams", "var", "tracking");
  mkdirSync(tr, { recursive: true });
  const jsonl = (rows) => `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`;
  writeFileSync(join(tr, "model-runs.jsonl"), jsonl(RUNS));
  writeFileSync(join(tr, "telemetry.jsonl"), jsonl(EVENTS));
  const st = join(root, ".playdreams", "var", "state");
  mkdirSync(st, { recursive: true });
  writeFileSync(
    join(st, "persona-deliverables.json"),
    JSON.stringify({
      version: 1,
      entries: [
        {
          role: "jen",
          deliverable: "art-direction",
          hash: "a",
          revs: { role: REV, base: REV, deps: REV },
        },
      ],
    }),
  );
  return root;
}

test("loadJenInputs reads a fixture project: grant, skills, logs, and Jen's recorded revision", async () => {
  const inputs = await loadJenInputs(fixtureProject());
  assert.ok(inputs.tools.length > 50, `Jen's real grant resolves (${inputs.tools.length})`);
  assert.deepEqual(inputs.skills, ["inspiration"]);
  assert.equal(inputs.runs.length, RUNS.length);
  assert.ok(inputs.jenRevs.has(REV));
});

test("CLI: model-report --jen --root <fixture> prints the report (and --json parses)", () => {
  const root = fixtureProject();
  const cli = join(REPO, ".playdreams", "scripts", "model-report.mjs");
  const run = (extra) =>
    spawnSync(process.execPath, [cli, "--jen", "--root", root, ...extra], {
      windowsHide: true,
      encoding: "utf8",
      env: spawnEnvForTests(),
    });
  const text = run([]);
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /JEN — grants/);
  assert.match(text.stdout, /tool-selection errors: 3/);
  const json = JSON.parse(run(["--json"]).stdout);
  assert.equal(json.errorTotal, 3);
  assert.equal(json.tasks.length, 2);
});
