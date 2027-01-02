// The CLI's surface: what it reports about backends and jobs, and the guard rails around a
// spend (usage errors, no viable backend). The generation path itself — actual requests and
// their outcomes, including partial-batch failure — lives in sprite-studio-image-generate.test.mjs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildConfig, resolveConfig } from "./jen-config.mjs";
import { CFG, IGNORED, NOW, okCli, repo } from "./lib/sprite-studio-image-cli-fixtures.mjs";
import { costReport } from "./sprite-studio-budget.mjs";
import { runImageCli } from "./sprite-studio-image.mjs";
import { storeRoot } from "./sprite-studio-paths.mjs";

test("--list-backends reports every backend with its key state", async () => {
  const out = await runImageCli(["--list-backends"], {
    repoRoot: repo("ss-imgcli-list-"),
    cfg: CFG,
    store: IGNORED,
  });
  assert.equal(out.ok, true);
  assert.equal(out.backends.find((b) => b.backend === "openai").keyPresent, true);
  assert.equal(
    out.backends.find((b) => b.backend === "google").disabledReason,
    "no token for google: set GEMINI_API_KEY in the project .env",
  );
});

test("--estimate prices a batch and makes no backend call", async () => {
  let called = false;
  const out = await runImageCli(
    [
      "--estimate",
      "--backend",
      "openai",
      "--model",
      "gpt-image-2.5-flare",
      "--size",
      "1024x1024",
      "--quality",
      "high",
      "--count",
      "2",
    ],
    {
      repoRoot: repo("ss-imgcli-est-"),
      cfg: CFG,
      store: IGNORED,
      runCli: async () => {
        called = true;
        return { code: 0, results: [] };
      },
    },
  );
  assert.equal(out.ok, true);
  assert.ok(out.upperBoundUsd > 0);
  assert.equal(out.count, 2);
  assert.equal(called, false);
});

test("--status reads one request record back", async () => {
  const root = repo("ss-imgcli-status-");
  await runImageCli(
    [
      "--id",
      "goblin",
      "--prompt",
      "a goblin",
      "--label",
      "front",
      "--model",
      "gpt-image-2.5-flare",
      "--size",
      "1024x1024",
      "--quality",
      "high",
    ],
    {
      repoRoot: root,
      cfg: CFG,
      store: IGNORED,
      runCli: okCli,
      now: NOW,
      idempotencyKey: "sk_a",
      operationId: "op_1",
    },
  );
  const out = await runImageCli(["--status", "--image", "i-001"], {
    repoRoot: root,
    cfg: CFG,
    store: IGNORED,
  });
  assert.equal(out.job.jobState, "succeeded");
  assert.equal(out.job.billingStatus, "charged");
});

test("with no key at all the CLI reports code 3 rather than attempting a spend", async () => {
  const empty = resolveConfig(buildConfig({}), {});
  const out = await runImageCli(
    [
      "--id",
      "goblin",
      "--prompt",
      "a goblin",
      "--label",
      "x",
      "--size",
      "1024x1024",
      "--quality",
      "high",
    ],
    { repoRoot: repo("ss-imgcli-nokey-"), cfg: empty, store: IGNORED },
  );
  assert.equal(out.ok, false);
  assert.equal(out.code, "NO_BACKEND");
  assert.equal(out.exitCode, 3);
});

test("--from is rejected fail-closed until Task 40, and spends nothing", async () => {
  // The collection-model migration (Task 40) has not landed on the CLI path: generateImage reads
  // `fromImageId`, so an accepted `--from` would be silently ignored and a PAID generate would run
  // unchained. The CLI must refuse before any reservation rather than drop a paid-for reference.
  const repoRoot = repo("ss-imgcli-from-");
  let called = false;
  const out = await runImageCli(
    ["--id", "goblin", "--prompt", "a goblin", "--from", "i-001", "--size", "1024x1024"],
    {
      repoRoot,
      cfg: CFG,
      store: IGNORED,
      runCli: async () => {
        called = true;
        return { code: 0, results: [] };
      },
    },
  );
  assert.equal(out.ok, false);
  assert.equal(out.code, "USAGE");
  assert.equal(out.exitCode, 2);
  assert.match(out.error, /--from/);
  assert.match(out.error, /Task 40/);
  // Fail-closed BEFORE the reservation: the backend was never called and the ledger stays empty.
  assert.equal(called, false);
  assert.deepEqual(costReport(storeRoot(repoRoot)).events, []);
});

test("usage errors are code 2, not a stack trace", async () => {
  const out = await runImageCli(["--id", "goblin"], {
    repoRoot: repo("ss-imgcli-usage-"),
    cfg: CFG,
    store: IGNORED,
  });
  assert.equal(out.code, "USAGE");
  assert.equal(out.exitCode, 2);
});
