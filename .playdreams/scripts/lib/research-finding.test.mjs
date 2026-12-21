// 6.5 — field-finding rules: source URLs (scheme, user info, local/private hosts, token parameters,
// key-like runs, length), the project-name check on every URL part, title refusals, the trusted-source
// flag, and the shared vectors the worker port is pinned to. The outbound scrub and the URL rules
// agree: every vector the scrub would alter is refused, and the scrub leaves every passing one intact.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { findLeak } from "../lesson-leak.mjs";
import { claimRefusals } from "./field-knowledge-nomination.mjs";
import { scrubString } from "./outbound-scrub.mjs";
import {
  addMonths,
  privateAddress,
  reviewByDate,
  sourceLeakRefusals,
  sourceUrlRefusals,
  titleRefusals,
  trustFlags,
} from "./research-finding.mjs";

const V = JSON.parse(
  readFileSync(
    join(
      import.meta.dirname,
      "..",
      "..",
      "cloudflare",
      "telemetry-worker",
      "src",
      "fingerprint-vectors.json",
    ),
    "utf8",
  ),
);
const refused = (url) => sourceUrlRefusals(url).length > 0;

test("each source URL rule has a refusing fixture; a public report passes", () => {
  for (const url of [
    "file:///x",
    "ftp://x.com",
    "http://localhost:3000",
    "http://intranet",
    "http://192.168.1.4",
    "http://172.16.0.1",
    "http://169.254.1.1",
    "http://[fd00::1]",
    "http://[::1]",
    "https://u:p@x.com",
    "https://x.com/r?api_key=abc",
    `https://x.com/a/${"0123456789abcdef".repeat(2)}`,
    `https://x.com/${"report-".repeat(72)}`,
    "https://x.com/a b",
  ])
    assert.ok(refused(url), url);
  assert.deepEqual(sourceUrlRefusals("https://www.gdconf.com/report-2026"), []);
  assert.deepEqual(sourceUrlRefusals("http://8.8.8.8/public"), []);
});

test("internal names and IPv4 hidden in IPv6 or encoded forms are refused", () => {
  for (const url of [
    "https://wiki.internal/r",
    "https://nas.local/r",
    "https://box.lan/r",
    "https://git.corp/r",
    "https://router.home/r",
    "https://portal.intranet/r",
    "https://db.localdomain/r",
    "https://printer.home.arpa/r",
    "https://app.localhost/r",
    "https://site.test/r",
    "https://site.invalid/r",
    "https://www.example/r",
    "http://[::ffff:10.0.0.1]/r",
    "http://[::ffff:0a00:0001]/r",
    "http://[::10.0.0.1]/r",
    "http://[::7f00:1]/r",
    "http://[64:ff9b::192.168.0.1]/r",
    "http://[64:ff9b::a9fe:a9fe]/r",
    "http://0.1.2.3/r",
    "http://100.64.0.1/r",
    "http://2130706433/r",
    "http://0x7f.1/r",
    "http://017700000001/r",
    "http://224.0.0.1/r",
  ])
    assert.ok(refused(url), url);
  for (const url of [
    "http://[::ffff:8.8.8.8]/r",
    "http://[64:ff9b::808:808]/r",
    "http://[2606:4700::1111]/r",
    "https://example.com/r",
    "https://internal.dev/r",
  ])
    assert.deepEqual(sourceUrlRefusals(url), [], url);
  assert.equal(privateAddress("[0:0:0:0:0:ffff:7f00:1]"), true);
  assert.equal(privateAddress("[not:an:address]"), true);
});

test("the shared URL vectors: the verdict matches, and the outbound scrub agrees", () => {
  assert.ok(V.sourceUrls.length >= 20);
  for (const v of V.sourceUrls) {
    assert.equal(refused(v.url), v.refused, v.url);
    const altered = scrubString(v.url, {}) !== v.url;
    if (altered) assert.ok(v.refused, `the scrub alters ${v.url}, so it must be refused`);
    if (!v.refused) assert.equal(altered, false, `the scrub must leave ${v.url} intact`);
  }
});

test("a project name in the path, query, fragment, percent-encoded or as a subdomain is refused", () => {
  const tokens = [{ token: "Zephyrion", kind: "project" }];
  const leak = (t) => findLeak(t, tokens);
  for (const url of [
    "https://example.com/zephyrion/report",
    "https://example.com/r?game=zephyrion",
    "https://example.com/r#zephyrion",
    "https://example.com/%5Aephyrion-review",
    "https://zephyrion.example.com/r",
    "https://example.com/blog/zephyrion_launch",
  ])
    assert.match(sourceLeakRefusals(url, leak).join(), /names project content/, url);
  assert.deepEqual(sourceLeakRefusals("https://www.gdconf.com/report-2026", leak), []);
  assert.deepEqual(sourceLeakRefusals("https://example.com/x", null), []);
});

test("titles: one line, <= 120 chars, the claim refusals minus the URI shape", () => {
  assert.deepEqual(titleRefusals("GDC State of the Industry 2026"), []);
  assert.match(titleRefusals("a\nb").join(), /more than one line/);
  assert.match(titleRefusals("x".repeat(121)).join(), /longer than 120/);
  assert.match(titleRefusals("Notes on res/scenes/main").join(), /relative path/);
  assert.match(titleRefusals("Config in player.gd").join(), /file name/);
  assert.match(titleRefusals("").join(), /empty/);
  assert.deepEqual(
    titleRefusals("https://x.com review").filter((r) => /URI/.test(r)),
    [],
    "the URI shape is not a title refusal",
  );
  assert.match(claimRefusals("See https://x.com for the data.").join(), /URI/);
});

test("trusted sources: listed domain or subdomain -> no flag; unlisted -> flag; no list -> none", () => {
  const trusted = { dani: ["gdconf.com"], jen: [] };
  const src = (url) => [{ url, title: "t", accessed: "2026-10-01" }];
  assert.deepEqual(trustFlags("dani", src("https://gdconf.com/a"), trusted), []);
  assert.deepEqual(trustFlags("dani", src("https://www.gdconf.com/a"), trusted), []);
  assert.deepEqual(trustFlags("dani", src("https://other.org/a"), trusted), ["unlisted-source"]);
  assert.deepEqual(trustFlags("civi", src("https://other.org/a"), trusted), []);
  assert.deepEqual(trustFlags("jen", src("https://other.org/a"), trusted), [], "empty = no list");
  assert.deepEqual(trustFlags("dani", src("https://other.org/a"), null), []);
});

test("review-by dates: +6 / +12 months (clamped), design null", () => {
  assert.equal(reviewByDate("market", "2026-11-01"), "2027-05-01");
  assert.equal(reviewByDate("engine", "2026-11-01"), "2027-11-01");
  assert.equal(reviewByDate("design", "2026-11-01"), null);
  assert.equal(addMonths("2026-08-31", 6), "2027-02-28");
  assert.equal(addMonths("nope", 6), null);
});

test("a separator-variant project name in a source URL is refused", () => {
  const leak = (t) => findLeak(t, [{ token: "Aurora Drift", kind: "project" }]);
  for (const url of [
    "https://example.com/aurora-drift/report",
    "https://example.com/r?game=Aurora_Drift",
    "https://auroradrift.example.com/r",
  ])
    assert.match(sourceLeakRefusals(url, leak).join(), /names project content/, url);
});

test("a separator-variant project name in a finding source title is refused", async () => {
  const { nominationErrors } = await import("./knowledge-outbox.mjs");
  const env = {
    record: { kind: "finding" },
    meta: { sources: [{ url: "https://www.gdconf.com/r", title: "Aurora_Drift launch notes" }] },
  };
  const errors = nominationErrors(env, {
    leakTokens: [{ token: "Aurora Drift", kind: "project" }],
  });
  assert.ok(
    errors.some((e) => /title names project content: "Aurora Drift"/.test(e)),
    errors.join(),
  );
});
