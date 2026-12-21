// 6.5 / 6.7 at the collector — a finding envelope (record kind "finding", proof "sourced", 1–5 cited
// sources in meta matching the evidence refs, a reviewBy that fits its class) is accepted; every
// malformed one is rejected with a reason; every source-URL vector gets the same verdict from the
// worker's row check as from the client's sourceUrlRefusals.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { buildEnvelope, buildRecord } from "../../../scripts/lib/field-knowledge-nomination.mjs";
import { sourceUrlRefusals } from "../../../scripts/lib/research-finding.mjs";
import { checkRow } from "./knowledge.js";

const V = JSON.parse(
  readFileSync(join(import.meta.dirname, "fingerprint-vectors.json"), "utf8"),
);
const sha = (s) => createHash("sha256").update(s).digest("hex");
const TOKEN = sha("kb:quokka");
const CLAIM =
  "Store listing video under 30 s converts better for casual mobile titles, because viewers drop off before the first tap.";
const SRC = [
  { url: "https://www.gdconf.com/report-2026", title: "GDC State of the Industry 2026", accessed: "2026-10-01" },
  { url: "https://developer.android.com/distribute/best-practices/launch/store-listing", title: "Store listing best practices", accessed: "2026-10-02" },
];

function finding({ sources = SRC, refs, reviewBy = "2027-04-01", cls = "market", proof = "sourced", kind = "finding", meta = {} } = {}) {
  const record = buildRecord({
    agent: "dani",
    scope: "universal",
    engine: "any",
    kind,
    claim: CLAIM,
    ...(kind === "finding" ? { reviewBy } : {}),
    evidence: (refs ?? sources.map((s) => s.url)).map((ref) => ({ type: "source", outcome: "sourced", ref, hash: "0123456789abcdef" })),
  });
  const env = buildEnvelope(record, {
    nominatedOn: "2026-10-26",
    harnessVersion: "1.174.0",
    source: "agent",
    projectToken: TOKEN,
    proof,
    flags: [],
    observedIn: { engine: "godot", genre: null },
    class: cls,
    sources,
    ...meta,
  });
  return { eventId: sha(`${env.record.fingerprint}${env.meta.projectToken}`), ...env };
}
const verdict = async (r) => (await checkRow(r, "2026-10-26")).reason;

test("a valid market finding (sourced, 2 sources, reviewBy) and a design finding (null) are accepted", async () => {
  assert.equal(await verdict(finding()), null);
  assert.equal(await verdict(finding({ cls: "design", reviewBy: null })), null);
  assert.equal(await verdict(finding({ sources: SRC.slice(0, 1) })), null);
});

test("malformed findings are rejected with a reason", async () => {
  const src = (url, extra = {}) => [{ ...SRC[0], url, ...extra }];
  const cases = [
    ["proof other than sourced", finding({ proof: "feature-done" })],
    ["a lesson carrying sourced", finding({ kind: "rule", proof: "sourced" })],
    ["0 sources", finding({ sources: [] , refs: [SRC[0].url] })],
    ["6 sources", finding({ sources: Array.from({ length: 6 }, (_, i) => ({ ...SRC[0], url: `https://x${i}.org/r` })) })],
    ["a source URL missing from the refs", finding({ refs: [SRC[0].url, "https://other.org/r"] })],
    ["file:", finding({ sources: src("file:///x") })],
    ["localhost", finding({ sources: src("http://localhost/r") })],
    ["10.0.0.5", finding({ sources: src("http://10.0.0.5/r") })],
    ["[::1]", finding({ sources: src("http://[::1]/r") })],
    [".internal", finding({ sources: src("https://wiki.internal/r") })],
    [".home.arpa", finding({ sources: src("https://nas.home.arpa/r") })],
    ["IPv4-mapped", finding({ sources: src("http://[::ffff:10.0.0.1]/r") })],
    ["IPv4-compatible", finding({ sources: src("http://[::7f00:1]/r") })],
    ["NAT64", finding({ sources: src("http://[64:ff9b::192.168.0.1]/r") })],
    ["CGNAT", finding({ sources: src("http://100.64.0.1/r") })],
    ["0.0.0.0/8", finding({ sources: src("http://0.1.2.3/r") })],
    ["decimal IPv4", finding({ sources: src("http://2130706433/r") })],
    ["user info", finding({ sources: src("https://user:pw@x.com/r") })],
    ["token query", finding({ sources: src("https://x.com/r?token=abc") })],
    ["121-char title", finding({ sources: [{ ...SRC[0], title: "t".repeat(121) }] })],
    ["future accessed", finding({ sources: [{ ...SRC[0], accessed: "2026-12-01" }] })],
    ["design with a reviewBy date", finding({ cls: "design", reviewBy: "2027-04-01" })],
    ["market with reviewBy null", finding({ reviewBy: null })],
  ];
  for (const [why, r] of cases) assert.ok(await verdict(r), `${why} must be rejected`);
});

test("every source-URL vector: the worker's verdict equals sourceUrlRefusals'", async () => {
  for (const v of V.sourceUrls) {
    const r = finding({ sources: [{ ...SRC[0], url: v.url }] });
    const workerRefused = Boolean(await verdict(r));
    assert.equal(workerRefused, sourceUrlRefusals(v.url).length > 0, v.url);
    assert.equal(workerRefused, v.refused, v.url);
  }
});

test("a finding a project staged, applied and queued is accepted by the worker's row check", async () => {
  const fx = await import("../../../scripts/lib/agent-lesson.fixtures.test.mjs");
  const { NOTE, writeNote } = await import("../../../scripts/lib/research.fixtures.test.mjs");
  const { stageFindings } = await import("../../../scripts/lib/research-finding-stage.mjs");
  const { collectEntries } = await import("../../../scripts/lib/telemetry-streams.mjs");
  const root = fx.project();
  writeNote(root, "dani", "video-length", NOTE());
  await stageFindings({ root, ctx: fx.CTX, now: fx.NOW });
  await fx.apply(root);
  const rows = collectEntries(root, { projectId: "pid" }).entries.filter((e) => e.stream === "knowledge");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].rec.record.kind, "finding");
  const c = await checkRow(rows[0].rec, "2026-10-26");
  assert.equal(c.reason, null);
});
