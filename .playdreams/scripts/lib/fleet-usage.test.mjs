// Plan 4.3: the fleet usage page (text + dashboard section) from a /usage payload fixture.
import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeFromReport, renderDashboard } from "../telemetry-dashboard.mjs";
import { fetchUsage, renderUsageHtml, renderUsageText, summarizeUsage } from "./fleet-usage.mjs";

const PAYLOAD = {
  range: { from: "2026-10-01", to: "2026-10-31" },
  knownVia: ["skill", "command", "script", "pipeline"],
  toolRuns: [
    { via: "skill", name: "gds-gdd", outcome: "ok", n: 3, avgMs: 200 },
    { via: "skill", name: "gds-gdd", outcome: "fail", n: 1, avgMs: 600 },
    { via: "skill", name: "civi", outcome: "ok", n: 1, avgMs: null },
    { via: "command", name: "new-game", outcome: "ok", n: 2, avgMs: 50 },
    { via: "script", name: "validate", outcome: "other", n: 1, avgMs: 10 },
    { via: "pipeline", name: "jen-generate", outcome: "fail", n: 2, avgMs: 1500 },
    { via: "pipeline", name: "jen-generate", outcome: "ok", n: 2, avgMs: 2500 },
    { via: "agent", name: "civi", outcome: "fail", n: 1, avgMs: null },
    { via: "", name: "x", outcome: "ok", n: 1, avgMs: null },
  ],
  failReasons: [{ via: "pipeline", name: "jen-generate", reason: "ENOENT", n: 2 }],
  unknownVia: [
    { via: "agent", n: 1 },
    { via: "", n: 1 },
  ],
  costs: [
    {
      provider: "runcomfy",
      model: "wan-2.2",
      operation: "video",
      outcome: "pass",
      charges: 1,
      items: 1,
      usd: 0.5,
      unpriced: 0,
    },
    {
      provider: "openai",
      model: "gpt-image-2",
      operation: "generate",
      outcome: "pass",
      charges: 3,
      items: 4,
      usd: 0.12,
      unpriced: 0,
    },
    {
      provider: "openai",
      model: "gpt-image-2",
      operation: "generate",
      outcome: "fail",
      charges: 1,
      items: 1,
      usd: 0,
      unpriced: 1,
    },
  ],
  toolGaps: [
    {
      fingerprint: "fp-x",
      observation: "no harness path for X",
      severity: "minor",
      n: 2,
      firstSeen: "2026-10-19",
      lastSeen: "2026-10-21T00:00:00Z",
    },
  ],
};

test("summarize: per-via totals, fail rates, weighted duration, model success + spend", () => {
  const s = summarizeUsage(PAYLOAD);
  const sec = Object.fromEntries(s.sections.map((x) => [x.via, x]));
  assert.equal(sec.skill.runs, 5);
  assert.equal(sec.skill.fail, 1);
  const gdd = sec.skill.rows[0];
  assert.deepEqual([gdd.name, gdd.runs, gdd.ok, gdd.fail], ["gds-gdd", 4, 3, 1]);
  assert.equal(gdd.avgMs, 300, "weighted by run count");
  assert.equal(sec.pipeline.runs, 4);
  assert.equal(sec.script.rows[0].other, 1);
  assert.deepEqual(s.unknownRows.map((r) => r.via).sort(), ["", "agent"]);
  const img = s.models.find((m) => m.provider === "openai");
  assert.deepEqual(
    [img.media, img.charges, img.pass, img.fail, img.unpriced],
    ["image", 4, 3, 1, 1],
  );
  assert.equal(s.models[0].media, "video", "highest spend first");
  assert.equal(s.spend.charges, 5);
  assert.ok(Math.abs(s.spend.usd - 0.62) < 1e-9);
});

test("text: every section renders with its totals; unknown via is listed", () => {
  const t = renderUsageText(PAYLOAD);
  assert.match(t, /2026-10-01 \.\. 2026-10-31/);
  assert.match(t, /SKILLS — 2 name\(s\), 5 run\(s\), fail rate 20%/);
  assert.match(t, /COMMANDS — 1 name\(s\), 2 run\(s\), fail rate 0%/);
  assert.match(t, /SCRIPTS — 1 name\(s\), 1 run\(s\)/);
  assert.match(t, /PIPELINES — 1 name\(s\), 4 run\(s\), fail rate 50%/);
  assert.match(t, /UNKNOWN via — 2 value\(s\)/);
  assert.match(t, /agent/);
  assert.match(t, /\(none\)/);
  assert.match(t, /ENOENT/);
  assert.match(t, /5 charge\(s\), success 80%, spend \$0\.62/);
  assert.match(t, /UNPRICED: 1 charge/);
  assert.match(t, /OPEN TOOL-GAP INSIGHTS — 1/);
  assert.match(t, /no harness path for X/);
  assert.doesNotMatch(t.split("\n").slice(1).join("\n"), /project/i, "no project column or row");
});

test("2.2: verdict-no and tool-failed are counted and rated apart, never as fail or other", () => {
  const p = {
    toolRuns: [
      { via: "script", name: "jen-verdict", outcome: "ok", n: 5, avgMs: 10 },
      { via: "script", name: "jen-verdict", outcome: "verdict-no", n: 4, avgMs: 10 },
      { via: "script", name: "jen-verdict", outcome: "tool-failed", n: 1, avgMs: 10 },
    ],
  };
  const sec = summarizeUsage(p).sections.find((x) => x.via === "script");
  const r = sec.rows[0];
  assert.deepEqual([r.runs, r.ok, r.fail, r.verdictNo, r.toolFailed, r.other], [10, 5, 0, 4, 1, 0]);
  assert.deepEqual([sec.verdictNo, sec.toolFailed], [4, 1]);
  const t = renderUsageText(p);
  assert.match(
    t,
    /SCRIPTS — 1 name\(s\), 10 run\(s\), fail rate 0%, verdict-no 40%, tool-failed 10%/,
  );
  assert.match(t, /no%/);
  assert.match(t, /tool-fail%/);
  assert.doesNotMatch(renderUsageText(PAYLOAD), /verdict-no/, "no rates for a section with none");
  assert.match(renderUsageHtml(p), /verdict-no 40%, tool-failed 10%/);
});

test("text: an empty payload says so instead of rendering nothing", () => {
  const t = renderUsageText({});
  assert.match(t, /all time/);
  assert.match(t, /unknown via: none/);
  assert.match(t, /\(none open\)/);
});

test("html: the dashboard carries the fleet section, escaped, with no project column", () => {
  const p = {
    ...PAYLOAD,
    toolGaps: [{ ...PAYLOAD.toolGaps[0], observation: "<script>x</script>" }],
  };
  const h = renderUsageHtml(p);
  assert.match(h, /<section id="fleet-usage">/);
  assert.match(h, /Pipelines &mdash; 4 run\(s\), fail rate 50%/);
  assert.match(h, /Unknown <code>via<\/code> values &mdash; 2/);
  assert.match(h, /spend \$0\.62/);
  assert.ok(!h.includes("<script>x"));
  assert.doesNotMatch(h, /<th>Project<\/th>/);
  assert.equal(renderUsageHtml(null), "");
  const page = renderDashboard(normalizeFromReport({ usage: PAYLOAD }), { generatedAt: "t" });
  assert.match(page, /id="fleet-usage"/);
  assert.doesNotMatch(renderDashboard(normalizeFromReport({}), {}), /id="fleet-usage"/);
});

test("fetchUsage targets /usage with the owner key and the range", async () => {
  let seen;
  const fetchFn = async (url, init) => {
    seen = { url, auth: init.headers.authorization };
    return { ok: true, json: async () => ({ ok: 1 }) };
  };
  await fetchUsage({
    endpoint: "https://c.example/ingest",
    token: "k",
    from: "2026-10-01",
    fetchFn,
  });
  assert.equal(seen.url, "https://c.example/usage?from=2026-10-01");
  assert.equal(seen.auth, "Bearer k");
  const failing = async () => ({ ok: false, status: 404 });
  await assert.rejects(
    fetchUsage({ endpoint: "https://c.example/ingest", token: "k", fetchFn: failing }),
    /HTTP 404/,
  );
});
