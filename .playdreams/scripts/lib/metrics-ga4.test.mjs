import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { TOKEN_URL } from "./google-auth.mjs";
import { fetchRaw, MANDATORY_REPORTS, normalize, REQUIRED_ENV } from "./metrics-ga4.mjs";

const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const saFile = JSON.stringify({ client_email: "sa@x.iam", private_key: privateKey });
const readFileFn = () => saFile;
const env = { GA4_PROPERTY_ID: "123", GA4_SERVICE_ACCOUNT_JSON: "/fixture/sa.json" };

const ret = (date, nth, metric, value, channel) =>
  channel === undefined
    ? { date, report: "retention", dimension: "cohortNthDay", dimension_value: nth, metric, value }
    : {
        date,
        report: "retention",
        dimension: "cohortNthDay|channel_group",
        dimension_value: `${nth}|${channel}`,
        metric,
        value,
      };
const find = (rows, metric, dimKey = "") =>
  rows.filter((r) => r.metric === metric && r.dimension_key === dimKey);

test("contract constants", () => {
  assert.deepEqual(MANDATORY_REPORTS, ["users", "events", "retention"]);
  assert.deepEqual(REQUIRED_ENV, ["GA4_PROPERTY_ID", "GA4_SERVICE_ACCOUNT_JSON"]);
});

test("normalize emits retention_d1 and retention_d7 from zero-padded cohortNthDay", () => {
  const d = "2026-10-01";
  const rows = normalize([
    ret(d, "0001", "cohortActiveUsers", "40"),
    ret(d, "0001", "cohortTotalUsers", "100"),
    ret(d, "0007", "cohortActiveUsers", "25"),
    ret(d, "0007", "cohortTotalUsers", "100"),
  ]);
  assert.equal(find(rows, "retention_d1")[0].value, 0.4);
  assert.equal(find(rows, "retention_d7")[0].value, 0.25);
  assert.equal(find(rows, "cohort_users")[0].value, 100);
  assert.ok(rows.every((r) => r.source === "ga4" && r.date === d));
});

test("normalize skips a cohort with zero or missing total", () => {
  const rows = normalize([
    ret("2026-10-01", "0001", "cohortActiveUsers", "0"),
    ret("2026-10-01", "0001", "cohortTotalUsers", "0"),
    ret("2026-10-02", "0001", "cohortActiveUsers", "5"),
  ]);
  assert.equal(rows.filter((r) => r.metric.startsWith("retention_")).length, 0);
  assert.equal(find(rows, "cohort_users").length, 0);
});

test("normalize emits per-channel retention with dimension_key channel_group", () => {
  const d = "2026-10-01";
  const rows = normalize([
    ret(d, "0001", "cohortActiveUsers", "30", "Paid Search"),
    ret(d, "0001", "cohortTotalUsers", "60", "Paid Search"),
    ret(d, "0001", "cohortActiveUsers", "10", "Direct"),
    ret(d, "0001", "cohortTotalUsers", "40", "Direct"),
  ]);
  const paid = find(rows, "retention_d1", "channel_group").find(
    (r) => r.dimension_value === "Paid Search",
  );
  assert.equal(paid.value, 0.5);
  assert.equal(
    find(rows, "cohort_users", "channel_group").find((r) => r.dimension_value === "Direct").value,
    40,
  );
  // the blended row sums the channel partition: 40 / 100
  assert.equal(find(rows, "retention_d1")[0].value, 0.4);
  assert.equal(find(rows, "cohort_users")[0].value, 100);
});

test("normalize maps users and first_open, and drops other events", () => {
  const rows = normalize([
    {
      date: "2026-10-01",
      report: "users",
      dimension: "",
      dimension_value: "",
      metric: "sessions",
      value: "9",
    },
    {
      date: "2026-10-01",
      report: "users",
      dimension: "",
      dimension_value: "",
      metric: "activeUsers",
      value: "7",
    },
    {
      date: "2026-10-01",
      report: "events",
      dimension: "eventName",
      dimension_value: "first_open",
      metric: "eventCount",
      value: "3",
    },
    {
      date: "2026-10-01",
      report: "events",
      dimension: "eventName",
      dimension_value: "level_started",
      metric: "eventCount",
      value: "8",
    },
  ]);
  assert.deepEqual(rows.map((r) => [r.metric, r.value]).sort(), [
    ["active_users", 7],
    ["first_open", 3],
    ["sessions", 9],
  ]);
});

test("fetchRaw refuses before any request when GA4_PROPERTY_ID is unset", async () => {
  const fetchFn = async () => {
    throw new Error("fetch must not be called");
  };
  await assert.rejects(
    fetchRaw({
      since: "2026-10-01",
      until: "2026-10-02",
      env: { GA4_SERVICE_ACCOUNT_JSON: "/p" },
      fetchFn,
      readFileFn,
    }),
    /GA4_PROPERTY_ID/,
  );
});

test("fetchRaw posts runReport to the property", async () => {
  const urls = [];
  const bodies = [];
  const fetchFn = async (url, init) => {
    urls.push(String(url));
    if (String(url) === TOKEN_URL)
      return new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }));
    bodies.push(JSON.parse(init.body));
    assert.equal(init.headers.authorization, "Bearer tok");
    return new Response(JSON.stringify({ rows: [] }));
  };
  const res = await fetchRaw({
    since: "2026-10-01",
    until: "2026-10-02",
    retentionSince: "2026-09-20",
    env,
    fetchFn,
    readFileFn,
  });
  assert.equal(urls[0], TOKEN_URL);
  assert.equal(urls[1], "https://analyticsdata.googleapis.com/v1beta/properties/123:runReport");
  assert.deepEqual(res.failedReports, []);
  const cohortBody = bodies.find((b) => b.cohortSpec);
  assert.deepEqual(
    cohortBody.dimensions.map((d) => d.name),
    ["cohort", "cohortNthDay", "firstUserDefaultChannelGroup"],
  );
  assert.equal(cohortBody.cohortSpec.cohorts.length, 13); // 2026-09-20 .. 2026-10-02
  assert.equal(cohortBody.cohortSpec.cohortsRange.endOffset, 30);
  const eventsBody = bodies.find((b) => b.dimensionFilter);
  assert.deepEqual(eventsBody.dimensionFilter.filter.inListFilter.values, ["first_open"]);
});

test("a failed report lands in failedReports and yields no rows for it", async () => {
  const fetchFn = async (url, init) => {
    if (String(url) === TOKEN_URL) return new Response(JSON.stringify({ access_token: "t" }));
    const body = JSON.parse(init.body);
    if (body.cohortSpec)
      return new Response(JSON.stringify({ error: { message: "boom" } }), { status: 500 });
    if (body.dimensionFilter) return new Response(JSON.stringify({ rows: [] }));
    return new Response(
      JSON.stringify({
        rows: [
          {
            dimensionValues: [{ value: "20261001" }],
            metricValues: [{ value: "1" }, { value: "2" }, { value: "3" }],
          },
        ],
      }),
    );
  };
  const res = await fetchRaw({
    since: "2026-10-01",
    until: "2026-10-01",
    env,
    fetchFn,
    readFileFn,
  });
  assert.ok(res.failedReports.includes("retention"));
  assert.ok(!res.failedReports.includes("users"));
  assert.equal(res.raw.filter((r) => r.report === "retention").length, 0);
  assert.ok(res.notes.some((n) => /retention/.test(n) && /500/.test(n)));
});
