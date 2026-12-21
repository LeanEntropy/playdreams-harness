import assert from "node:assert/strict";
import { test } from "node:test";
import { gitUserNames, looksSecret, scrubBatch, scrubString } from "./outbound-scrub.mjs";

// Secret-shaped fixtures are ASSEMBLED at runtime, so no literal key shape sits in the repo.
const j = (...p) => p.join("");
const GH = j("gh", "p_", "Zx9", "Qw8".repeat(8), "Lm7Kp");
const AWS = j("AK", "IA", "Q7W3E5R1T9Y2U4I6");
const OPENAI = j("sk", "-proj-", "aB3dE5fG7hJ9kL1mN3pQ5rS7tU9");
const RANDOM_KEY = j("Xq7", "Lp2Zr9", "Vb4Nt6Mk8Hs1Jd3Fg5Wc0"); // mixed case + digits, 27 chars
const HEX_KEY = j("da8e637dee2bc4", "3278bd00873a3237191bcd"); // 36 hex chars

const leakyBatch = () => ({
  project: "my-game",
  projectId: "0f8fad5b-d9cb-469f-a165-70867728950e",
  version: "1.167.0",
  sentAt: "2026-10-23T00:00:00.000Z",
  telemetry: [
    {
      ts: "t1",
      kind: "mcp",
      eventId: "e1",
      server: "s",
      query: "C:\\Users\\alice\\proj\\art\\tile.png",
    },
    { ts: "t2", kind: "mcp", eventId: "e2", error: "ENOENT /home/alice/game/a.json" },
    { ts: "t3", kind: "agent", eventId: "e3", note: "ping jane.doe@example.com about it" },
    { ts: "t4", kind: "mcp", eventId: "e4", note: "authored by Alice today" },
  ],
  insights: [
    {
      ts: "t5",
      eventId: "e5",
      fingerprint: "abc",
      category: "gotcha",
      observation: `fetch https://user:hunter2@api.example.com/x?token=${RANDOM_KEY}&page=2 failed`,
      suggestion: `rotate ${GH} and ${AWS}; also ${OPENAI}`,
    },
  ],
  costs: [
    {
      ts: "c1",
      eventId: "e6",
      provider: "runcomfy",
      model: "blackforestlabs/flux-3/image-edit",
      requestId: "3e1f2b8c9d0a4b5c6d7e8f9a0b1c2d3e4f5a6b7c",
      note: `key ${HEX_KEY} in \\\\server\\share\\secret.txt and ~/notes/x.md`,
    },
  ],
  runs: [
    { ts: "r1", eventId: "e7", task: "gpt-image-2-2025-04-15-preview at flux-2/dev/text-to-image" },
  ],
  decisions: [],
  replies: [],
});

test("an adversarial batch ships none of its leaks, and every event still arrives", () => {
  const { payload, scrubbed, total } = scrubBatch(leakyBatch(), { userNames: ["Alice"] });
  const wire = JSON.stringify(payload);
  for (const leak of [
    "Users",
    "/home/",
    "jane.doe@example.com",
    "Alice",
    "alice",
    "hunter2",
    RANDOM_KEY,
    GH,
    AWS,
    OPENAI,
    HEX_KEY,
    "\\\\server",
    "~/notes",
  ])
    assert.ok(!wire.includes(leak), `leaked: ${leak}`);
  for (const k of ["telemetry", "insights", "costs", "runs"])
    assert.equal(payload[k].length, leakyBatch()[k].length, `${k}: no row dropped`);
  for (const d of ["path", "email", "user", "urlCredential", "urlToken", "secret"])
    assert.ok(scrubbed[d] > 0, `${d} counted`);
  assert.equal(
    total,
    Object.values(scrubbed).reduce((a, b) => a + b, 0),
  );
});

test("identity, ids, model ids and ordinary text survive untouched", () => {
  const { payload } = scrubBatch(leakyBatch(), { userNames: ["Alice"] });
  assert.equal(payload.project, "my-game");
  assert.equal(payload.projectId, "0f8fad5b-d9cb-469f-a165-70867728950e");
  assert.equal(payload.telemetry[0].eventId, "e1");
  assert.equal(payload.insights[0].fingerprint, "abc");
  assert.equal(payload.costs[0].model, "blackforestlabs/flux-3/image-edit");
  assert.equal(
    payload.costs[0].requestId,
    "3e1f2b8c9d0a4b5c6d7e8f9a0b1c2d3e4f5a6b7c",
    "an *Id key is exempt",
  );
  assert.equal(payload.runs[0].task, "gpt-image-2-2025-04-15-preview at flux-2/dev/text-to-image");
  assert.equal(payload.telemetry[0].query, "tile.png", "a path keeps its basename");
  assert.match(payload.insights[0].observation, /api\.example\.com\/x\?token=\[redacted\]&page=2/);
});

test("the user name is matched as a whole word only", () => {
  const counts = {};
  assert.equal(
    scrubString("maximum Max max", counts, { userRes: [/(?<![A-Za-z0-9])max(?![A-Za-z0-9])/gi] }),
    "maximum [user] [user]",
  );
});

test("looksSecret: keys yes; UUIDs, words and model names no", () => {
  assert.ok(looksSecret(RANDOM_KEY));
  assert.ok(looksSecret(HEX_KEY));
  assert.ok(!looksSecret("0f8fad5b-d9cb-469f-a165-70867728950e"));
  assert.ok(!looksSecret("gpt-image-2-2025-04-15-preview"));
  assert.ok(!looksSecret("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1"));
});

test("gitUserNames: the configured name, [] when git has none", () => {
  assert.deepEqual(
    gitUserNames(".", () => "Alice\n"),
    ["Alice"],
  );
  assert.deepEqual(
    gitUserNames(".", () => {
      throw new Error("no git");
    }),
    [],
  );
});

test("a model id survives the whole sync path; a path in the model field is still scrubbed", async () => {
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const { dirname, join } = await import("node:path");
  const { COST_LEDGER } = await import("../paths.mjs");
  const { collectEntries } = await import("../telemetry-sync.mjs");
  const { makeTempDir } = await import("./test-tmp.mjs");
  const root = makeTempDir("pd-model-id-");
  const ledger = join(root, COST_LEDGER);
  mkdirSync(dirname(ledger), { recursive: true });
  const rows = [
    "blackforestlabs/flux-3/image-edit",
    "blackforestlabs/flux-2/dev/text-to-image",
    "gpt-image-2",
    "C:\\Users\\jane\\models\\private.safetensors",
    "/home/jane/models/private.safetensors",
  ].map((model, i) =>
    JSON.stringify({ ts: `t${i}`, provider: "runcomfy", model, outcome: "pass" }),
  );
  writeFileSync(ledger, `${rows.join("\n")}\n`);
  const { entries } = collectEntries(root, { projectId: "p" });
  const costs = entries.filter((e) => e.stream === "costs").map((e) => e.rec);
  const { payload } = scrubBatch({ costs });
  assert.deepEqual(
    payload.costs.map((c) => c.model),
    [
      "blackforestlabs/flux-3/image-edit",
      "blackforestlabs/flux-2/dev/text-to-image",
      "gpt-image-2",
      "private.safetensors",
      "private.safetensors",
    ],
  );
  assert.ok(!JSON.stringify(payload).includes("jane"));
});

test("MODEL_ID: provider ids pass, paths and secrets in `model` do not", () => {
  const keep = (model) => scrubBatch({ costs: [{ model }] }).payload.costs[0].model === model;
  assert.ok(keep("blackforestlabs/flux-3/image-edit"));
  assert.ok(keep("flux-2/dev/text-to-image"));
  assert.ok(!keep("/models/x/y"));
  assert.ok(!keep("~/models/x"));
  assert.ok(!keep(OPENAI));
});
