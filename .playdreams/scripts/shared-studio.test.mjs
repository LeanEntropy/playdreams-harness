// One studio per repository (plan 2026-11-18 Task 15, SHARED_STUDIO on), on a REAL git repository
// with real worktrees (main, A outside it, B nested in it): launches from all three meet one host,
// one session token, one store and one budget ledger, all in the primary tree; a caller in B attached
// to the host main launched writes only into B, through MCP and through a page tab targeting B;
// spend from B lands in the one ledger. No provider is called: generation runs a mock CLI.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { localStudioDeps } from "./art-gen-host.mjs";
import { loadIndex } from "./art-registry.mjs";
import { recordArt } from "./art-registry-record.mjs";
import { resolveWriteTarget } from "./art-write-root.mjs";
import { JEN, mockCli, scenePng } from "./lib/art-gen-job-testkit.mjs";
import { gitWorktrees, snapshotTree } from "./lib/art-write-testkit.mjs";
import { CFG } from "./lib/sprite-studio-api-image-testkit.mjs";
import { createLocalInvoker, localDeps } from "./playdreams-mcp/local-actions.mjs";
import { startServer } from "./playdreams-mcp/server.mjs";
import { inProcessWorkerFactory } from "./playdreams-mcp/studio-app.mjs";
import { studioPaths } from "./playdreams-mcp/studio-paths.mjs";
import { httpRequest, pageHeaders, rpcPipes, waitFor } from "./playdreams-mcp/studio-testkit.mjs";
import { encodePng } from "./png-codec.mjs";
import { paths, SHARED_STUDIO, storeRoot } from "./sprite-studio-paths.mjs";

const GEN = { subject: "hero", prompt: "a hero", model: "gpt-image-2.5-flare", quality: "low" };
const records = (root) => [...loadIndex(root).records.values()].map((r) => r.file?.path);
// Studio-run state (host dir, token, store, ledger); a checkout's own art registry is not it.
const studioState = (root) =>
  ["state", "jen"].some((d) => existsSync(join(root, ".playdreams", "var", d)));

/** A 4-frame sprite sheet in main's art (registered there); → its artId. */
function sheetSource(main) {
  const w = 12;
  const data = Buffer.alloc(w * 3 * 4);
  for (let y = 0; y < 3; y++)
    for (let x = 0; x < w; x++) data.set([Math.floor(x / 3) * 40, 0, 0, 255], (y * w + x) * 4);
  writeFileSync(join(main, "art", "run.png"), encodePng({ width: w, height: 3, data }));
  const meta = { columns: 4, rows: 1, cellWidth: 3, cellHeight: 3, frameCount: 4, fps: 10 };
  writeFileSync(join(main, "art", "run.sheet.json"), JSON.stringify(meta));
  return recordArt(main, { files: [join(main, "art", "run.png")], origin: "hand-authored" }).artId;
}

async function serve(root) {
  const pipes = rpcPipes();
  const srv = await startServer({
    root,
    input: pipes.input,
    output: pipes.output,
    errorOutput: pipes.errorOutput,
    watch: false,
    studio: { spawnWorker: inProcessWorkerFactory(), intervalMs: 20 },
  });
  await pipes.init();
  const status = async () => (await pipes.tool("pd_status")).structuredContent;
  const stop = async () => {
    pipes.input.end();
    await srv.done;
  };
  return { srv, pipes, status, stop };
}

test("SHARED_STUDIO is on: one studio per repository", () => {
  assert.equal(SHARED_STUDIO, true);
});

test("launches from main, A and B: one host, one token, one store, one ledger; B writes only into B", async () => {
  const L = gitWorktrees("shared-studio-");
  const sheetId = sheetSource(L.main);
  const runs = [];
  try {
    runs.push(await serve(L.main));
    await waitFor(async () => (await runs[0].status()).role === "host", 15000, "main hosts");
    for (const root of [L.a, L.b]) runs.push(await serve(root));
    await waitFor(
      async () =>
        (await Promise.all(runs.slice(1).map((r) => r.status()))).every(
          (s) => s.role === "attached",
        ),
      15000,
      "A and B attach",
    );
    const st = await Promise.all(runs.map((r) => r.status()));
    assert.equal(new Set(st.map((s) => s.port)).size, 1, "one host port");
    assert.equal(new Set(st.map((s) => s.generation)).size, 1, "one host instance (nonce)");
    // One token, one store, one ledger, all derived from any checkout to the primary tree.
    const tokens = [L.main, L.a, L.b].map((r) => studioPaths(r).linkToken);
    assert.equal(new Set(tokens).size, 1);
    assert.ok(tokens[0].startsWith(L.main));
    assert.equal(new Set([L.main, L.a, L.b].map((r) => storeRoot(r))).size, 1);
    assert.equal(new Set([L.main, L.a, L.b].map((r) => paths(storeRoot(r)).ledgerEvents)).size, 1);
    for (const wt of [L.a, L.b]) assert.equal(studioState(wt), false, `${wt} got studio state`);

    // A caller in B, through MCP: its write runs in the host main launched and lands in B only.
    const mainBefore = snapshotTree(L.main, [".playdreams", ".claude"]);
    const aBefore = snapshotTree(L.a);
    writeFileSync(join(L.b, "art", "b.png"), scenePng(4, 4));
    const r = await runs[2].pipes.tool("art_register", { path: "art/b.png", workdir: L.b });
    assert.ok(!r.isError, JSON.stringify(r));
    assert.ok(records(L.b).includes("art/b.png"), "B's registry records B's file");
    assert.equal(records(L.main).includes("art/b.png"), false);
    assert.equal(records(L.a).includes("art/b.png"), false);

    // A page tab targeting B on that same host saves a sheet edit of a source only main has: the
    // tab's edit target decides where it lands, nothing else.
    const app = runs[0].srv.studio.worker().app;
    const s = { port: app.port, ctx: app.ctx };
    const bId = resolveWriteTarget(L.main, { workdir: L.b }).checkoutId;
    const page = await httpRequest(s.port, {
      method: "POST",
      path: "/api/art-studio/open/sheet/save",
      headers: pageHeaders(s, { "x-pd-edit-target": bId }),
      body: { id: sheetId, keep: [3, 1] },
    });
    assert.equal(page.status, 200, page.text);
    assert.ok(existsSync(join(L.b, "art", "run-edit-1.png")), "the save landed in B");
    assert.ok(records(L.b).includes("art/run-edit-1.png"), "recorded in B's registry");
    assert.equal(existsSync(join(L.main, "art", "run-edit-1.png")), false);
    assert.equal(existsSync(join(L.a, "art", "run-edit-1.png")), false);
    assert.deepEqual(snapshotTree(L.main, [".playdreams", ".claude"]), mainBefore, "main's art");
    assert.deepEqual(snapshotTree(L.a), aBefore, "A untouched");
    for (const wt of [L.a, L.b]) assert.equal(studioState(wt), false, `${wt} got studio state`);
  } finally {
    for (const r of runs.reverse()) await r.stop();
  }
});

test("a headless art-gen mount from B uses the one store and never rewrites the host's token", async () => {
  const L = gitWorktrees("shared-token-");
  const tokenFile = studioPaths(L.main).linkToken;
  mkdirSync(dirname(tokenFile), { recursive: true });
  writeFileSync(tokenFile, `${"ab".repeat(32)}\n`); // as the lock holder minted it
  const { studio } = await localStudioDeps(L.b);
  assert.equal(studio.repoRoot, L.main);
  assert.equal(studio.root, storeRoot(L.main));
  assert.equal(readFileSync(tokenFile, "utf8"), `${"ab".repeat(32)}\n`, "the token is untouched");
  assert.equal(studioState(L.b), false);
});

test("spend from B lands in the one ledger in the primary tree; the output lands in B", async () => {
  const L = gitWorktrees("shared-spend-");
  // A session rooted in B with no host: write tools run in process on B's mount, which is the home.
  const depsFor = (root, env) => {
    const d = localDeps(root, env);
    return { studio: { ...d.studio, cfg: CFG, runCli: mockCli(d.studio.root).runCli } };
  };
  const local = createLocalInvoker(L.b, { depsFor, env: { ...process.env, ...JEN } });
  const r = await local("art_generate_image", { ...GEN, out: "art/spent.png", workdir: L.b });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(existsSync(join(L.b, "art", "spent.png")), "the output landed in B");
  assert.equal(existsSync(join(L.main, "art", "spent.png")), false);
  const ledger = paths(storeRoot(L.main)).ledgerEvents;
  assert.ok(ledger.startsWith(L.main), "the ledger is the primary tree's");
  const events = readFileSync(ledger, "utf8").trim().split("\n").filter(Boolean);
  assert.ok(events.length > 0, "the spend is recorded in the one ledger");
  assert.equal(studioState(L.b), false, "no store, token or ledger in B");
});
