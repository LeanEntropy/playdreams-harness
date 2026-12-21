import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildDashboard, KPI_DASHBOARD, SIZE_CAP_BYTES } from "./kpi-dashboard.mjs";
import { esc, redact } from "./kpi-dashboard-render.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { ECONOMY_MODEL, GROWTH_MODEL, GROWTH_OBSERVATIONS, GROWTH_REVIEW } from "./paths.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const PRESET = join(HERE, "..", "economy-presets", "casual-puzzle.json");
const NOW = () => Date.parse("2026-10-22T12:00:00Z");

function put(root, rel, obj) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), JSON.stringify(obj));
}

function growthModel(over = {}) {
  return {
    meta: { schemaVersion: 1, genreId: "casual/puzzle/match-3" },
    positioning: {
      audience: { primary: "commuters", secondary: "lapsed match-3 players" },
      hook: "Cozy puzzles in five minutes",
      promise: "A calm board every session",
      differentiators: [{ claim: "hand-drawn boards", evidence: "GDD §2" }],
      competitiveSet: [],
    },
    storeStrategies: { play: {}, apple: {} },
    acquisition: {
      evaluationDay: 7,
      targetRoasAtEvaluationDay: { value: 1.2, source: "assumption" },
      organicInstallShare: { value: 0.4, source: "research" },
      channels: [{ id: "meta", installShare: 1, cpiUsd: { value: 2.6, source: "direct" } }],
      retentionBands: { d1: [0.3, 0.45], d7: [0.1, 0.2], source: "research" },
    },
    verdictThresholds: { scalableRoas: 1.2, marginalRoas: 1.0 },
    ...over,
  };
}

function fullRoot() {
  const root = makeTempDir("kpi-full-");
  mkdirSync(dirname(join(root, ECONOMY_MODEL)), { recursive: true });
  copyFileSync(PRESET, join(root, ECONOMY_MODEL));
  put(root, GROWTH_MODEL, growthModel());
  put(root, GROWTH_OBSERVATIONS, {
    cohorts: [
      {
        id: "c1",
        channel: "meta",
        spendUsd: 100,
        installs: 40,
        cpiUsd: 2.5,
        d1: 0.4,
        d7: 0.15,
        collectedAt: "2026-10-01",
      },
    ],
  });
  put(root, GROWTH_REVIEW, {
    verdict: "marginal",
    roasAtEvaluationDay: 1.05,
    ltvAtEvaluationDay: 2.73,
    blendedPaidCpiUsd: 2.6,
    evaluationDay: 7,
    ltvBasis: "gross",
    conquest: { open: false, blockedBy: ["no budget step"] },
    generatedAt: "2099-01-01T00:00:00Z",
  });
  return root;
}

test("absent inputs → both sides render as not modelled / unmeasured, never as good", () => {
  const root = makeTempDir("kpi-absent-");
  const r = buildDashboard({ root, now: NOW });
  assert.equal(r.status, "ok");
  assert.equal(r.outPath, join(root, KPI_DASHBOARD));
  const html = readFileSync(r.outPath, "utf8");
  assert.equal(r.snapshot.economy.status, "absent");
  assert.equal(r.snapshot.growth.status, "absent");
  assert.match(html, /not modelled yet/);
  assert.match(html, /economy-model-generation/);
  assert.match(html, /growth-model-generation/);
  assert.doesNotMatch(html, /badge good/);
  assert.match(html, /2026-10-22T12:00:00\.000Z/);
});

test("growth model without a review or cohorts → UA verdict unmeasured", () => {
  const root = makeTempDir("kpi-noreview-");
  put(root, GROWTH_MODEL, growthModel());
  const { snapshot } = buildDashboard({ root, now: NOW });
  const html = readFileSync(join(root, KPI_DASHBOARD), "utf8");
  assert.equal(snapshot.growth.status, "ok");
  assert.equal(snapshot.growth.review, null);
  assert.match(html, /badge none">unmeasured/);
  assert.match(html, /growth-review\.mjs has not run/);
  assert.match(html, /No measured cohorts yet/);
});

test("invalid economy model → unmeasured with an issue count", () => {
  const root = makeTempDir("kpi-invalid-");
  put(root, ECONOMY_MODEL, { version: 2, currencies: "nope" });
  const { snapshot } = buildDashboard({ root, now: NOW });
  assert.equal(snapshot.economy.status, "invalid");
  assert.ok(snapshot.economy.issues > 0);
  assert.match(readFileSync(join(root, KPI_DASHBOARD), "utf8"), /fails validation/);
});

test("full inputs render the solvency verdict, flows, positioning, UA verdict and cohorts", () => {
  const root = fullRoot();
  const { snapshot, bytes } = buildDashboard({ root, now: NOW, title: "Cozy Tiles" });
  const html = readFileSync(join(root, KPI_DASHBOARD), "utf8");
  assert.equal(snapshot.economy.verdict, "solvent");
  assert.match(html, /badge good">solvent/);
  assert.match(html, /win-reward/);
  assert.match(html, /premium-booster/);
  assert.match(html, /Cozy puzzles in five minutes/);
  assert.match(html, /badge warn">marginal/);
  assert.match(html, /no budget step/);
  assert.match(html, /class="src direct">measured/);
  assert.match(html, /class="src assumption">assumed/);
  assert.match(html, /Measured cohorts/);
  assert.equal(snapshot.growth.observations.installs, 40);
  assert.equal(snapshot.growth.review.stale, false);
  assert.match(html, /<title>Cozy Tiles<\/title>/);
  assert.match(html, /prefers-color-scheme:dark/);
  assert.match(html, /name="viewport"/);
  assert.doesNotMatch(html, /<script|https?:\/\/|<link /i, "self-contained: no scripts or URLs");
  assert.ok(bytes < SIZE_CAP_BYTES);
});

test("text fields are HTML-escaped", () => {
  const root = makeTempDir("kpi-escape-");
  const g = growthModel();
  g.positioning.hook = `<script>alert("x")</script>&`;
  g.positioning.differentiators = [{ claim: `<img src=x onerror=1>`, evidence: "e" }];
  put(root, GROWTH_MODEL, g);
  buildDashboard({ root, now: NOW, title: "<b>T</b>" });
  const html = readFileSync(join(root, KPI_DASHBOARD), "utf8");
  assert.doesNotMatch(html, /<script>alert/);
  assert.doesNotMatch(html, /<img src=x/);
  assert.match(html, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;&amp;/);
  assert.match(html, /<title>&lt;b&gt;T&lt;\/b&gt;<\/title>/);
  assert.equal(esc(`'"`), "&#39;&quot;");
});

test("no secret-looking value, env value or project path leaks into the page", () => {
  const root = fullRoot();
  // Fake tokens assembled at runtime so the secret scanner never sees a literal key in source.
  const secrets = [
    ["sk-ant-api03", "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789"].join("-"),
    ["ghp", "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"].join("_"),
    ["AKIA", "ABCDEFGHIJKLMNOP"].join(""),
    "0123456789abcdef0123456789abcdef01234567",
  ];
  const g = growthModel();
  g.positioning.hook = `hook ${secrets[0]}`;
  g.positioning.promise = `promise ${secrets[1]} ${secrets[2]}`;
  g.positioning.audience.secondary = secrets[3];
  put(root, GROWTH_MODEL, g);
  process.env.PD_KPI_TEST_SECRET = "envsecretvalue-should-never-appear";
  try {
    buildDashboard({ root, now: NOW });
  } finally {
    delete process.env.PD_KPI_TEST_SECRET;
  }
  const html = readFileSync(join(root, KPI_DASHBOARD), "utf8");
  for (const s of secrets) assert.equal(html.includes(s), false, s);
  assert.match(html, /\[redacted\]/);
  assert.equal(html.includes("envsecretvalue"), false);
  assert.equal(html.includes(root), false, "no absolute project path");
  assert.equal(html.toLowerCase().includes(root.toLowerCase().replaceAll("\\", "/")), false);
  assert.equal(
    redact("casual/puzzle/match-3 and a plain sentence"),
    "casual/puzzle/match-3 and a plain sentence",
  );
});

test("size stays under the cap however large the model is", () => {
  const root = fullRoot();
  const econ = JSON.parse(readFileSync(join(root, ECONOMY_MODEL), "utf8"));
  const big = "x".repeat(2000);
  const g = growthModel();
  g.positioning.differentiators = Array.from({ length: 500 }, (_, i) => ({
    claim: `${i} ${big}`,
    evidence: "e",
  }));
  put(root, GROWTH_MODEL, g);
  writeFileSync(join(root, ECONOMY_MODEL), JSON.stringify(econ));
  const r = buildDashboard({ root, now: NOW });
  assert.equal(r.status, "ok");
  assert.ok(r.bytes < SIZE_CAP_BYTES, `${r.bytes} bytes`);
  assert.equal(r.snapshot.growth.differentiators.length, 12);
});

test("a review older than the growth model is flagged stale", () => {
  const root = fullRoot();
  put(root, GROWTH_REVIEW, { verdict: "scalable", generatedAt: "2000-01-01T00:00:00Z" });
  const { snapshot } = buildDashboard({ root, now: NOW });
  assert.equal(snapshot.growth.review.stale, true);
  assert.match(readFileSync(join(root, KPI_DASHBOARD), "utf8"), /re-run growth-review/);
});
