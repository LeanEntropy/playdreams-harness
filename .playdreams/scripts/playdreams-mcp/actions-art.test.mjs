// The art group's generate, export and destructive actions (Task 2.4). Every generation here runs
// against the stub CLI (okCli) or a spy: no backend, $0.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { loadIndex } from "../art-registry.mjs";
import { ctxFor as imageCtx } from "../lib/sprite-studio-api-image-testkit.mjs";
import { cutout, NOW } from "../lib/sprite-studio-image-fixtures.mjs";
import { makeTempDir } from "../lib/test-tmp.mjs";
import { parseEstimateBody } from "../sprite-studio-api-image-body.mjs";
import { estimateBatchUsd } from "../sprite-studio-backends.mjs";
import { costReport } from "../sprite-studio-budget.mjs";
import { allocateImageIds, putImage } from "../sprite-studio-collection.mjs";
import { readImageJob } from "../sprite-studio-images.mjs";
import { paths } from "../sprite-studio-paths.mjs";
import { ACTIONS, invoke, toolsFor } from "./action-registry.mjs";
import { createApprovals } from "./approvals.mjs";
import { actorFor, actorLabel, loginFromKeyFile } from "./art-actor.mjs";

const PAGE_KEY = "p".repeat(64);
const reservations = (root) => costReport(root).events.filter((e) => e.kind === "reserved").length;
const run = (name, args, meta, deps, approvals) =>
  invoke(name, args, meta, {
    deps,
    approvals: approvals ?? createApprovals({ pageKey: PAGE_KEY }),
  });

test("the art group's Phase 2 tools are all registry entries", () => {
  const names = ACTIONS.map((a) => a.name);
  for (const n of [
    "art_list",
    "art_show",
    "art_lineage",
    "art_register",
    "art_quote",
    "art_generate_image",
    "art_generate_take",
    "art_retake",
    "art_reclean",
    "art_approve_take",
    "art_cancel",
    "art_export",
  ])
    assert.ok(names.includes(n), n);
  const tool = toolsFor({ forward: async () => ({}) }).find((t) => t.name === "art_cancel");
  assert.ok(tool.inputSchema.properties.approval_request, "a destructive tool can retry");
  assert.ok(tool.inputSchema.properties.pd_actor, "the hook's stamp is a declared field");
});

test("art_quote returns the estimateBatchUsd figure and model, and touches no ledger", async () => {
  const studio = imageCtx("art-quote-");
  const args = { model: "gpt-image-2.5-flare", count: 2 };
  const q = await run("art_quote", args, { via: "mcp" }, { studio });
  const want = estimateBatchUsd({ ...parseEstimateBody(args), cfg: studio.cfg });
  assert.equal(q.usd, want.upperBoundUsd);
  assert.equal(q.model, "gpt-image-2.5-flare");
  assert.equal(q.count, 2);
  assert.equal(costReport(studio.root).events.length, 0);
});

test("art_quote on a model whose provider key is missing is a clear NO_BACKEND naming the env var", async () => {
  const base = imageCtx("art-quote-nokey-");
  const studio = { ...base, cfg: { ...base.cfg, secretsPresent: { openai: true } } };
  await assert.rejects(
    run(
      "art_quote",
      { backend: "google", model: "gemini-nano-banana-2.1" },
      { via: "mcp" },
      { studio },
    ),
    (e) => e.code === "NO_BACKEND" && /set GEMINI_API_KEY in the project \.env/.test(e.message),
  );
});

test("art_generate_image with a valid approval reserves exactly once, keyed by requestId; a retry returns the same job", async () => {
  const base = imageCtx("art-gen-");
  const seen = [];
  // A temp (non-git) project home: "." would resolve the write target against the real repo.
  const repoRoot = resolve(base.root, "../../../..");
  const studio = { ...base, repoRoot, runCli: (a) => seen.push(a.actorEnv) && base.runCli(a) };
  const approvals = createApprovals({ pageKey: PAGE_KEY });
  const args = {
    characterId: "goblin",
    prompt: "a squat green goblin",
    model: "gpt-image-2.5-flare",
  };
  const meta = { via: "mcp" };
  args.pd_actor = "agent:jen";
  const first = await run("art_generate_image", args, meta, { studio }, approvals);
  assert.equal(first.status, "needs_confirmation", JSON.stringify(first));
  assert.equal(reservations(studio.root), 0);
  approvals.decide(first.requestId, { decision: "approve" });
  const retry = { ...args, approval_request: first.requestId };
  const done = await run("art_generate_image", retry, meta, { studio }, approvals);
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.equal(reservations(studio.root), 1);
  assert.equal(readImageJob(studio.root, done.imageIds[0]).idempotencyKey, first.requestId);
  assert.deepEqual(
    seen,
    [{ PD_ART_ACTOR: "agent:jen", PD_ART_VIA: "mcp" }],
    "the CLI child's actor",
  );
  const again = await run("art_generate_image", retry, meta, { studio }, approvals);
  assert.deepEqual(again.imageIds, done.imageIds);
  assert.equal(again.replayed, true);
  assert.equal(reservations(studio.root), 1, "the retry reserves nothing more");
});

/** A studio whose repo root is its own temp project, with one stored image i-001 to chain from. */
function chainedStudio(prefix) {
  const base = imageCtx(prefix);
  const repoRoot = resolve(base.root, "../../../..");
  const argvs = [];
  const studio = { ...base, repoRoot, runCli: (a) => argvs.push(a.argv) && base.runCli(a) };
  allocateImageIds(studio.root, 1, { now: NOW });
  const src = cutout();
  putImage(studio.root, {
    imageId: "i-001",
    pngBytes: src,
    slug: "goblin-scout",
    displayName: "Goblin Scout",
    source: "generated",
    billing: { status: "charged", usd: 0.04, basis: "measured" },
    w: 32,
    h: 32,
    now: NOW,
  });
  const file = paths(studio.root).imageFile("i-001", "goblin-scout");
  return { studio, argvs, file, src };
}
const CHAIN = {
  subject: "goblin",
  prompt: "turn around",
  model: "gpt-image-2.5-flare",
  fromImageId: "i-001",
};

test("art_generate_image: a ref whose bytes change between the quote and the approved retry is PLAN_CHANGED", async () => {
  const { studio, file, src } = chainedStudio("art-gen-drift-");
  const approvals = createApprovals({ pageKey: PAGE_KEY });
  const q = await run("art_generate_image", CHAIN, { via: "mcp" }, { studio }, approvals);
  assert.equal(q.status, "needs_confirmation", JSON.stringify(q));
  approvals.decide(q.requestId, { decision: "approve" });
  const edited = Buffer.from(src);
  edited[edited.length - 20] ^= 0xff;
  writeFileSync(file, edited);
  const retry = { ...CHAIN, approval_request: q.requestId };
  const r = await run("art_generate_image", retry, { via: "mcp" }, { studio }, approvals);
  assert.equal(r.code, "PLAN_CHANGED", JSON.stringify(r));
  assert.equal(reservations(studio.root), 0, "nothing reserved on a drifted plan");
});

test("art_generate_image: the approved retry runs the stored plan, its ref read from the snapshot blob", async () => {
  const { studio, argvs, file } = chainedStudio("art-gen-plan-");
  const approvals = createApprovals({ pageKey: PAGE_KEY });
  const q = await run("art_generate_image", CHAIN, { via: "mcp" }, { studio }, approvals);
  approvals.decide(q.requestId, { decision: "approve" });
  const retry = { ...CHAIN, approval_request: q.requestId };
  const done = await run("art_generate_image", retry, { via: "mcp" }, { studio }, approvals);
  assert.equal(done.ok, true, JSON.stringify(done));
  const ref = argvs[0][argvs[0].indexOf("--ref") + 1];
  assert.ok(ref.startsWith("character:"), ref);
  const refPath = ref.slice("character:".length);
  assert.notEqual(refPath, file, "never the live file");
  assert.ok(refPath.includes(join(".playdreams", "var", "art", "registry", "blobs")), refPath);
  assert.deepEqual(readFileSync(refPath), readFileSync(file));
});

/** A repo with a game dir and one media file, for the registry and export actions. */
function repo(prefix) {
  const root = makeTempDir(prefix);
  const write = (rel, body) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  };
  write(".playdreams/config.json", JSON.stringify({ gameDir: "Game", gameDirMode: "subdir" }));
  write("Game/art/hero.png", cutout());
  return { root, studio: { root: join(root, ".playdreams/var/sprite-studio"), repoRoot: root } };
}

test("art_export dest outside the game dir is refused, before any confirm", async () => {
  const { studio } = repo("art-export-");
  for (const dest of ["../outside", "../../x", "/abs/path", "C:\\win"]) {
    const args = { characterId: "goblin", actionId: "walk", engine: "godot", dest, rev: 1 };
    await assert.rejects(
      run("art_export", args, { via: "mcp" }, { studio }),
      (e) => e.code === "DEST_OUTSIDE_GAME_DIR",
      dest,
    );
  }
});

test("a destructive action without a page-key confirm returns needs_confirmation", async () => {
  const calls = [];
  const studio = { root: "unused-root" };
  const deps = {
    studio,
    cancelTake: async (_root, ids) => {
      calls.push(ids);
      return { ok: true, providerConfirmed: false };
    },
  };
  const approvals = createApprovals({ pageKey: PAGE_KEY });
  const ids = { characterId: "goblin", actionId: "walk", takeId: "t-001" };
  const entry = ACTIONS.find((a) => a.name === "art_cancel");
  assert.equal(entry.destructive, true);
  const withProvider = { ...deps, studio: { ...studio, deps: { provider: {}, providerCtx: {} } } };
  const first = await run("art_cancel", ids, { via: "mcp" }, withProvider, approvals);
  assert.equal(first.status, "needs_confirmation", JSON.stringify(first));
  assert.equal(first.quote.usd, 0);
  assert.equal(calls.length, 0);
  // No cap can approve a destructive action.
  approvals.setCap({ linkId: "lnk_a", usd: 50 });
  assert.equal(
    (await run("art_cancel", ids, { via: "mcp", linkId: "lnk_a" }, withProvider, approvals)).status,
    "needs_confirmation",
  );
  approvals.decide(first.requestId, { decision: "approve" });
  const ok = await run(
    "art_cancel",
    { ...ids, approval_request: first.requestId },
    { via: "mcp" },
    withProvider,
    approvals,
  );
  assert.equal(ok.ok, true);
  assert.equal(calls.length, 1);
  // The artist's own click: the page key is its own confirm.
  await run("art_cancel", ids, { via: "ui", pageKey: PAGE_KEY }, withProvider, approvals);
  assert.equal(calls.length, 2);
  // Fail closed with no approvals.
  await assert.rejects(
    invoke("art_cancel", ids, { via: "mcp" }, { deps: withProvider }),
    (e) => e.code === "APPROVAL_UNAVAILABLE",
  );
});

test('the art record actor is "agent:jen via chat by <login>" with a live chat_id, human:studio-ui for a button', async () => {
  const { root, studio } = repo("art-actor-");
  const chat = { owns: (linkId, chatId) => linkId === "lnk_a" && chatId === "c-1" };
  const deps = { studio, chat, login: () => "octo" };
  const args = { path: "Game/art/hero.png", pd_actor: "agent:jen" };
  const viaChat = await run(
    "art_register",
    args,
    { via: "mcp", linkId: "lnk_a", chatId: "c-1" },
    deps,
  );
  assert.equal(viaChat.actor, "agent:jen via chat by octo");
  const rec = loadIndex(root).records.get(viaChat.artId);
  assert.deepEqual(
    { type: rec.actor.type, name: rec.actor.name, via: rec.actor.via, by: rec.actor.by },
    { type: "agent", name: "jen", via: "chat", by: "octo" },
  );
  assert.equal(actorLabel(rec.actor), "agent:jen via chat by octo");
  // A chat_id this link does not own is not live: the call is a plain tool call.
  const other = await run(
    "art_register",
    args,
    { via: "mcp", linkId: "lnk_b", chatId: "c-1" },
    deps,
  );
  assert.equal(other.actor, "agent:jen via mcp");
  // A button: the page is a human at the studio, whatever the body carries.
  const ui = await run("art_register", args, { via: "ui" }, deps).catch((e) => e);
  assert.equal(ui.code, "NO_BUTTON", "art_register is model-only");
  assert.equal(actorLabel(actorFor({ via: "ui", actor: "agent:jen" }, deps)), "human:studio-ui");
  // A forged human stamp from a tool call is never a human.
  const forged = await run("art_register", { ...args, pd_actor: "human:me" }, { via: "mcp" }, deps);
  assert.equal(forged.actor, "agent:unknown via mcp");
});

test("the login comes from the key-file identity, else unknown", () => {
  const dir = makeTempDir("art-login-");
  const path = join(dir, "pd-key.json");
  writeFileSync(path, JSON.stringify({ identity: { login: "octo-cat" } }));
  assert.equal(loginFromKeyFile({ path }), "octo-cat");
  writeFileSync(path, JSON.stringify({ identity: { login: "bad login!" } }));
  assert.equal(loginFromKeyFile({ path }), "unknown");
  assert.equal(loginFromKeyFile({ path: join(dir, "missing", "pd-key.json") }), "unknown");
});
