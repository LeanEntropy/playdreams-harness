// metrics-pull with the AdMob source (the GA4/Play pull is metrics-pull.test.mjs).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { TOKEN_URL } from "./lib/google-auth.mjs";
import { parseCsv } from "./lib/metrics-csv.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { parseArgs, runPull } from "./metrics-pull.mjs";

const X = Date.UTC(2026, 10, 11, 12);
const json = (o, status = 200) => new Response(JSON.stringify(o), { status });
const ADMOB_ENV = {
  ADMOB_PUBLISHER_ID: "ca-app-pub-1234567890123456",
  ADMOB_OAUTH_CLIENT_ID: "cid",
  ADMOB_OAUTH_CLIENT_SECRET: "cs",
  ADMOB_REFRESH_TOKEN: "rt",
};
const admobFetch = async (url) => {
  if (String(url) === TOKEN_URL) return json({ access_token: "at", expires_in: 3600 });
  return json([
    { header: { localizationSettings: { currencyCode: "USD" } } },
    {
      row: {
        dimensionValues: { DATE: { value: "20261101" } },
        metricValues: { ESTIMATED_EARNINGS: { microsValue: "3000000" } },
      },
    },
    { footer: { matchingRowCount: "1" } },
  ]);
};

test("--source all includes admob", async () => {
  const project = makeTempDir("metrics-pull-sources-");
  assert.ok(parseArgs(["--source", "all"], { now: () => X }).sources.includes("admob"));
  const out = join(project, "out");
  const args = parseArgs(
    ["--source", "admob", "--since", "2026-11-01", "--until", "2026-11-01", "--out", out],
    { now: () => X },
  );
  const res = await runPull({ args, env: ADMOB_ENV, fetchFn: admobFetch, now: () => X });
  assert.equal(res.exitCode, 0);
  const rows = parseCsv(readFileSync(join(out, "daily-metrics.csv"), "utf8")).rows;
  assert.ok(rows.some((r) => r.source === "admob" && r.metric === "ad_revenue" && r.value === "3"));
});
