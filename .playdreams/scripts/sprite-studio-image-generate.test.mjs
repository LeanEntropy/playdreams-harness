// The generation path: actual requests and their outcomes, including a partial-batch failure and
// how far --preset/--background/--seed reach into the composed request. The CLI's surface (list,
// estimate, status, usage guard) lives in sprite-studio-image.test.mjs.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { test } from "node:test";
import { loadIndex } from "./art-registry.mjs";
import { toRepoRel } from "./art-registry-media.mjs";
import { recordArt } from "./art-registry-record.mjs";
import { setLimits } from "./lib/art-gen-job-testkit.mjs";
import { CFG, IGNORED, NOW, okCli, repo } from "./lib/sprite-studio-image-cli-fixtures.mjs";
import { costReport } from "./sprite-studio-budget.mjs";
import { listImages, readImage } from "./sprite-studio-collection.mjs";
import { runImageCli } from "./sprite-studio-image.mjs";
import { spawnGenerateCli } from "./sprite-studio-image-run.mjs";
import { paths, STORE_REL } from "./sprite-studio-paths.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";

test("the headless image CLI carries no approval: a batch above requireApprovalAboveUsd is refused before any spend", async () => {
  const root = repo("ss-imgcli-approval-");
  let spawned = 0;
  // The threshold is the project config's (spend-limits.mjs), never the env-derived jen config.
  setLimits(root, { requireApprovalAboveUsd: 0.05 });
  const out = await runImageCli(
    ["--id", "goblin", "--prompt", "a goblin", "--model", "gpt-image-2.5-flare", "--count", "2"],
    {
      repoRoot: root,
      cfg: CFG,
      store: IGNORED,
      runCli: (a) => {
        spawned++;
        return okCli(a);
      },
      now: NOW,
      idempotencyKey: "sk_a",
      operationId: "op_1",
    },
  );
  assert.equal(out.ok, false);
  assert.equal(out.code, "APPROVAL_REQUIRED", JSON.stringify(out));
  assert.equal(spawned, 0, "no generator spawned");
  assert.equal(costReport(join(root, STORE_REL)).events.length, 0, "nothing reserved");
});

test("a generation stores an image, binds it, and reports the image ids", async () => {
  const root = repo("ss-imgcli-gen-");
  const out = await runImageCli(
    [
      "--id",
      "goblin",
      "--prompt",
      "a goblin",
      "--label",
      "front, neutral",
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
  assert.equal(out.ok, true);
  assert.deepEqual(out.imageIds, ["i-001"]);
  assert.equal(readCharacter(join(root, STORE_REL), "goblin").identity.references.length, 1);
  assert.equal(readImage(join(root, STORE_REL), "i-001").source, "generated");
});

// FAIL-CLOSED until Task 40. --from would be silently ignored on the collection model
// (generateImage consumes `fromImageId`), so accepting it would spend money AND drop the
// reference the caller paid for. The CLI refuses before any reservation instead. Task 40 flips
// this test back to asserting the --ref and derivedFrom of a genuinely chained generate.
test("--from is refused fail-closed until Task 40: no backend call, no image, no spend", async () => {
  const root = repo("ss-imgcli-from-");
  let called = false;
  const out = await runImageCli(
    [
      "--id",
      "goblin",
      "--prompt",
      "same character, 3/4 view",
      "--from",
      "r-001",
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
      now: NOW,
      idempotencyKey: "sk_b",
      operationId: "op_2",
      runCli: async (a) => {
        called = true;
        return okCli(a);
      },
    },
  );
  assert.equal(out.ok, false);
  assert.equal(out.code, "USAGE");
  assert.equal(out.exitCode, 2);
  assert.match(out.error, /--from/);
  assert.match(out.error, /Task 40/);
  // The refusal predates the reservation: no provider call, no stored image, an empty ledger.
  assert.equal(called, false, "the backend is never called");
  assert.equal(listImages(join(root, STORE_REL)).images.length, 0);
  assert.deepEqual(costReport(join(root, STORE_REL)).events, []);
});

test("a partial batch failure reports exit 1 and keeps the money invariant", async () => {
  const root = repo("ss-imgcli-partial-");
  let call = 0;
  const out = await runImageCli(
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
      "--count",
      "2",
    ],
    {
      repoRoot: root,
      cfg: CFG,
      store: IGNORED,
      now: NOW,
      idempotencyKey: "sk_partial",
      operationId: "op_partial",
      runCli: async (a) => {
        call++;
        if (call === 1)
          return { code: 1, results: [{ ok: false, error: "provider refused: content policy" }] };
        return okCli(a);
      },
    },
  );
  assert.equal(out.exitCode, 1);
  assert.equal(out.ok, false);
  const [first, second] = out.results;
  assert.equal(first.ok, false);
  assert.equal(second.ok, true);
  // Money invariant: the failed item's billing fields are surfaced, not swallowed or reshaped.
  assert.equal(first.error, "provider refused: content policy");
  assert.ok("billingStatus" in first);
  assert.ok("actualUsd" in first);
  assert.ok(out.reservedUsd > 0);
  // The succeeded item still landed in the store despite the earlier failure.
  assert.equal(readCharacter(join(root, STORE_REL), "goblin").identity.references.length, 1);
});

test("--preset, --background and --seed reach the composed request", async () => {
  const root = repo("ss-imgcli-flags-");
  let seenArgv = null;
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
      "--preset",
      "item",
      "--background",
      "opaque",
      "--seed",
      "42",
    ],
    {
      repoRoot: root,
      cfg: CFG,
      store: IGNORED,
      now: NOW,
      idempotencyKey: "sk_flags",
      operationId: "op_flags",
      runCli: async (a) => {
        seenArgv = a.argv;
        return okCli(a);
      },
    },
  );
  assert.equal(seenArgv[seenArgv.indexOf("--asset-type") + 1], "item");
  assert.equal(seenArgv[seenArgv.indexOf("--background") + 1], "opaque");
  assert.equal(seenArgv[seenArgv.indexOf("--seed") + 1], "42");
});

// Provenance: the studio image is registered at its STORE path, once, whether or not the CLI's
// result carried an artId (the CLI records the tmp file; commit relinks or records afresh).
const GEN_ARGS = ["--id", "goblin", "--prompt", "a goblin", "--model", "gpt-image-2.5-flare"];
const genOnce = (root, runCli) =>
  runImageCli([...GEN_ARGS, "--size", "1024x1024", "--quality", "high"], {
    repoRoot: root,
    cfg: CFG,
    store: IGNORED,
    now: NOW,
    idempotencyKey: "sk_prov",
    operationId: "op_prov",
    runCli,
  });
const storedRel = (root) => {
  const s = join(root, STORE_REL);
  return toRepoRel(root, paths(s).imageFile("i-001", readImage(s, "i-001").slug));
};

test("a studio image whose CLI result carries an artId is relinked to its store path", async () => {
  const root = repo("ss-imgcli-prov-");
  const out = await genOnce(root, async (a) => {
    const r = await okCli(a);
    const res = r.results[0];
    res.artId = recordArt(root, { files: [res.outPath], origin: "generated" }).artId;
    return r;
  });
  assert.equal(out.ok, true);
  const recs = [...loadIndex(root).records.values()];
  assert.equal(recs.length, 1);
  assert.equal(recs[0].file.path, storedRel(root), "the store image, not the tmp path");
});

test("a studio image whose CLI result has no artId is still registered once", async () => {
  const root = repo("ss-imgcli-prov2-");
  assert.equal((await genOnce(root, okCli)).ok, true);
  const recs = [...loadIndex(root).records.values()];
  assert.equal(recs.length, 1);
  assert.equal(recs[0].file.path, storedRel(root));
  assert.equal(recs[0].generator.model, "gpt-image-2.5-flare");
  assert.equal(recs[0].actor.name, "studio-ui");
});

test("spawnGenerateCli hands the child PD_ART_ACTOR=human:studio-ui over the server's own", async () => {
  const prev = process.env.PD_ART_ACTOR;
  process.env.PD_ART_ACTOR = "agent:jen";
  let seen = null;
  const spawnFn = (_cmd, _args, opts) => {
    seen = opts;
    const c = new EventEmitter();
    c.stdout = new EventEmitter();
    c.stderr = new EventEmitter();
    queueMicrotask(() => {
      c.stdout.emit("data", "[]");
      c.emit("close", 0);
    });
    return c;
  };
  try {
    await spawnGenerateCli({ argv: [], cwd: ".", spawnFn });
  } finally {
    if (prev === undefined) delete process.env.PD_ART_ACTOR;
    else process.env.PD_ART_ACTOR = prev;
  }
  assert.equal(seen.env.PD_ART_ACTOR, "human:studio-ui");
  assert.equal(seen.harnessChild, true);
});
