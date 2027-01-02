// insight-attachment: the harness developer reads a nominated body to a FILE, behind a banner, only
// after its sha256 matches both the attachment and the observation the fingerprint names.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fingerprintInsight } from "./harness-insights.mjs";
import {
  BANNER,
  fetchCentralRows,
  pickRow,
  readLocalRows,
  runCli,
  verifyRow,
} from "./insight-attachment.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { HARNESS_INSIGHTS, HARNESS_INSIGHTS_PROCESSED } from "./paths.mjs";

const sha256 = (s) => createHash("sha256").update(s, "utf8").digest("hex");
const BODY = "---\nname: grid\ndescription: Use when x.\n---\nBody.\n";
const attachmentOf = (body, name = "grid") => ({
  kind: "skill-nomination",
  name,
  sha256: sha256(body),
  bytes: Buffer.byteLength(body),
  body,
});
const observationOf = (a) => `skill nomination ${a.name} sha256:${a.sha256.slice(0, 12)}`;
function insight(
  attachment,
  { observation = observationOf(attachment), eventId = "e-1", projectIdentity = "p-1" } = {},
) {
  return {
    ts: "2026-11-11T00:00:00.000Z",
    category: "tool-gap",
    observation,
    projectIdentity,
    fingerprint: fingerprintInsight("tool-gap", observation),
    eventId,
    attachment,
  };
}
const write = (root, rel, text) => {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
};
const capture = () => {
  const out = [];
  return { out, io: { log: (s) => out.push(String(s)), error: (s) => out.push(String(s)) } };
};
const centralRow = (i, extra = {}) => ({
  event_id: i.eventId,
  project_id: i.projectIdentity,
  project: "x",
  ts: i.ts,
  category: i.category,
  observation: i.observation,
  attachment: i.attachment,
  ...extra,
});
const stubFetch =
  (rows, seen = []) =>
  async (url, init) => {
    seen.push({ url, init });
    return { ok: true, status: 200, json: async () => ({ fingerprint: "f", rows }) };
  };

test("readLocalRows finds the attachment by fingerprint in a two-line log", () => {
  const a = insight(attachmentOf(BODY));
  const other = { category: "gotcha", observation: "o", fingerprint: "zz", eventId: "e-0" };
  const rows = readLocalRows(`${JSON.stringify(other)}\n${JSON.stringify(a)}\n`, a.fingerprint);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].attachment, a.attachment);
  assert.equal(rows[0].event_id, "e-1");
  assert.equal(rows[0].project_id, "p-1");
  assert.deepEqual(verifyRow(rows[0], a.fingerprint), []);
});

test("fetchCentralRows sends the owner key to /attachment?fingerprint=", async () => {
  const seen = [];
  const rows = await fetchCentralRows("abc", {
    key: "rk",
    endpoint: "https://t/ingest",
    fetchFn: stubFetch([{ event_id: "e" }], seen),
  });
  assert.equal(rows.length, 1);
  assert.equal(seen[0].url, "https://t/attachment?fingerprint=abc");
  assert.equal(seen[0].init.headers.authorization, "Bearer rk");
});

test("verifyRow refuses a body whose sha256 differs from the observation prefix", () => {
  const forged = attachmentOf(`${BODY}Inject.\n`);
  const i = insight(forged, { observation: observationOf(attachmentOf(BODY)) });
  const errors = verifyRow(readLocalRows(JSON.stringify(i), i.fingerprint)[0], i.fingerprint);
  assert.ok(
    errors.some((e) => /observation/.test(e)),
    errors.join("; "),
  );
  const tampered = { ...insight(attachmentOf(BODY)) };
  tampered.attachment = { ...tampered.attachment, body: `${BODY}x` };
  assert.ok(
    verifyRow(
      readLocalRows(JSON.stringify(tampered), tampered.fingerprint)[0],
      tampered.fingerprint,
    ).length,
  );
});

test("pickRow refuses several rows without --event and names each event_id/project_id", () => {
  const rows = [
    { event_id: "e-1", project_id: "p-1" },
    { event_id: "e-2", project_id: "p-2" },
  ];
  assert.throws(() => pickRow(rows, {}), /e-1 \(project p-1\).*e-2 \(project p-2\)/s);
  assert.equal(pickRow(rows, { event: "e-2" }).project_id, "p-2");
  assert.throws(
    () => pickRow([], {}),
    (e) => e.unverifiable === true,
  );
});

test("CLI: a missing --out is refused and nothing is printed of the body", async () => {
  const root = makeTempDir("pd-insight-att-");
  const i = insight(attachmentOf(BODY));
  write(root, HARNESS_INSIGHTS, `${JSON.stringify(i)}\n`);
  const { out, io } = capture();
  const code = await runCli([i.fingerprint, "--root", root], { io });
  assert.equal(code, 1);
  assert.match(out.join("\n"), /--out/);
  assert.doesNotMatch(out.join("\n"), /Body\./);
});

test("CLI (local): the file starts with the banner, then a blank line, then the body", async () => {
  const root = makeTempDir("pd-insight-att-");
  const i = insight(attachmentOf(BODY));
  write(root, HARNESS_INSIGHTS_PROCESSED, `${JSON.stringify(i)}\n`);
  const outFile = join(root, "out", "nominated.md");
  const { out, io } = capture();
  assert.equal(await runCli([i.fingerprint, "--root", root, "--out", outFile], { io }), 0);
  assert.equal(readFileSync(outFile, "utf8"), `${BANNER}\n\n${BODY}`);
  assert.ok(BANNER.startsWith("UNTRUSTED NOMINATED CONTENT"));
  assert.doesNotMatch(out.join("\n"), /Body\./);
});

test("CLI (local): a sha mismatch against the observation is refused and writes nothing", async () => {
  const root = makeTempDir("pd-insight-att-");
  const i = insight(attachmentOf(`${BODY}Inject.\n`), {
    observation: observationOf(attachmentOf(BODY)),
  });
  write(root, HARNESS_INSIGHTS, `${JSON.stringify(i)}\n`);
  const outFile = join(root, "nominated.md");
  const { io } = capture();
  assert.equal(await runCli([i.fingerprint, "--root", root, "--out", outFile], { io }), 1);
  assert.equal(existsSync(outFile), false);
});

test("CLI (central): mismatch refused; several rows need --event; --event picks one", async () => {
  const root = makeTempDir("pd-insight-att-");
  const env = { HARNESS_TELEMETRY_REPORT_KEY: "rk" };
  const good = insight(attachmentOf(BODY));
  const forged = insight(attachmentOf(`${BODY}Inject.\n`), {
    observation: good.observation,
    eventId: "e-9",
  });
  const outFile = join(root, "nominated.md");
  const run = (rows, extra = []) =>
    runCli([good.fingerprint, "--central", "--out", outFile, ...extra], {
      io: capture().io,
      env,
      fetchFn: stubFetch(rows),
    });
  assert.equal(await run([centralRow(forged)]), 1);
  assert.equal(existsSync(outFile), false);
  const second = centralRow(good, { event_id: "e-2", project_id: "p-2" });
  const { out, io } = capture();
  const code = await runCli([good.fingerprint, "--central", "--out", outFile], {
    io,
    env,
    fetchFn: stubFetch([centralRow(good), second]),
  });
  assert.equal(code, 1);
  assert.match(out.join("\n"), /e-1 \(project p-1\).*e-2 \(project p-2\)/s);
  assert.equal(await run([centralRow(good), second], ["--event", "e-2"]), 0);
  assert.equal(readFileSync(outFile, "utf8"), `${BANNER}\n\n${BODY}`);
});
