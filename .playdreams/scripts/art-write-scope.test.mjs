// Scoped writes end to end (plan 2026-11-18 Task 10), on a REAL git repository with real worktrees:
// a primary tree (main), a linked worktree outside it (A) and one nested in it (B). Every Jen write
// — an MCP write tool run with no Studio host, art-gen and art-studio from a worktree cwd — lands in
// the checkout it names and nowhere else; a missing, unknown, foreign or pruned target is refused
// and leaves the primary tree byte-identical; a path owned by another checkout is refused.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { run as artGen, EXIT } from "./art-gen.mjs";
import { readHarvest } from "./art-provenance-harvest.mjs";
import { loadIndex } from "./art-registry.mjs";
import { main as artStudio } from "./art-studio.mjs";
import { cliWritePath, resolveWriteTarget } from "./art-write-root.mjs";
import { JEN, mockCli, scenePng } from "./lib/art-gen-job-testkit.mjs";
import { projectIdentity } from "./lib/art-project.mjs";
import { gitWorktrees, snapshotTree } from "./lib/art-write-testkit.mjs";
import { CFG } from "./lib/sprite-studio-api-image-testkit.mjs";
import { STORE_DEPS } from "./lib/sprite-studio-take-fixture.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { invoke, toolsFor } from "./playdreams-mcp/action-registry.mjs";
import { createLocalInvoker } from "./playdreams-mcp/local-actions.mjs";
import { STORE_REL } from "./sprite-studio-paths.mjs";
import { initStore } from "./sprite-studio-store-core.mjs";

const GEN = { subject: "hero", prompt: "a hero", model: "gpt-image-2.5-flare", quality: "low" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const offline = async () => {
  throw Object.assign(new Error("no studio host"), { code: "NO_HOST" });
};
const records = (root) => [...loadIndex(root).records.values()].map((r) => r.file?.path);

/** The studio store mounted in main (as a session rooted there has it), with a mock generator. */
function studioIn(L, { delay } = {}) {
  const store = join(L.main, STORE_REL);
  mkdirSync(store, { recursive: true });
  initStore(store, STORE_DEPS);
  const cli = mockCli(store);
  const runCli = delay
    ? async (x) => {
        await sleep(delay(x));
        return cli.runCli(x);
      }
    : cli.runCli;
  return {
    root: store,
    repoRoot: L.main,
    cfg: CFG,
    runStartedAt: "2026-09-09T00:00:00.000Z",
    runCli,
  };
}

/** The playdreams server's tools with NO studio host: write tools run in process (local). */
function headlessTools(L, studio) {
  const local = createLocalInvoker(L.main, { depsFor: () => ({ studio }) });
  return new Map(toolsFor({ forward: offline, local }).map((t) => [t.name, t]));
}

test("headless-write: MCP write tools with workdir = A write into A only, with no Studio host", async () => {
  const L = gitWorktrees();
  const studio = studioIn(L);
  const tools = headlessTools(L, studio);
  const mainBefore = snapshotTree(L.main, [".playdreams", ".claude"]);
  const bBefore = snapshotTree(L.b);
  const r = await tools
    .get("art_generate_image")
    .handler({ ...GEN, out: "art/hero.png", workdir: L.a });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.target, "Working copy", "the result names its target by label, never a folder");
  assert.ok(existsSync(join(L.a, "art", "hero.png")), "the --out landed in A");
  assert.ok(records(L.a).includes("art/hero.png"), "A's registry records the delivered file");
  assert.equal(existsSync(join(L.main, "art", "hero.png")), false);
  assert.equal(existsSync(join(L.b, "art", "hero.png")), false);
  writeFileSync(join(L.a, "art", "drawn.png"), scenePng(4, 4));
  const reg = await tools.get("art_register").handler({ path: "art/drawn.png", workdir: L.a });
  assert.ok(reg.artId, JSON.stringify(reg));
  assert.ok(records(L.a).includes("art/drawn.png"));
  assert.deepEqual(
    snapshotTree(L.main, [".playdreams", ".claude"]),
    mainBefore,
    "main's art untouched",
  );
  assert.deepEqual(snapshotTree(L.b), bBefore, "B untouched, registry included");
  assert.equal(records(L.main).includes("art/hero.png"), false, "no record of A's file in main");
  // Provenance (§9.5): a record lives in the checkout that holds the file. Main's registry holds
  // only the studio store's own images (the store lives in the home); A's delivered file is
  // recorded in A and carried to the home's harvest, for adoption when it reaches main.
  for (const p of records(L.main)) assert.ok(p.startsWith(`${STORE_REL}/`), p);
  const harvested = readHarvest(L.main).filter((e) => e.kind === "event");
  for (const rel of ["art/hero.png", "art/drawn.png"])
    assert.ok(
      harvested.some(
        (e) => e.checkout === projectIdentity(L.a).launchCheckoutId && e.event.file.path === rel,
      ),
      `${rel} harvested from A`,
    );
  // No host was started and no host state written anywhere: no session token, no host lock file.
  for (const root of [L.main, L.a, L.b])
    assert.equal(existsSync(join(root, ".playdreams", "var", "state", "studio")), false, root);
});

test("two concurrent writes from A and B with interleaved delays land in their own checkouts", async () => {
  const L = gitWorktrees();
  // A's generator call is slow and B's fast, so B finishes first although A started first.
  const studio = studioIn(L, { delay: (x) => (x.argv.join(" ").includes("slow") ? 120 : 5) });
  const tools = headlessTools(L, studio);
  const gen = tools.get("art_generate_image").handler;
  const [ra, rb] = await Promise.all([
    gen({ ...GEN, prompt: "slow one", out: "art/x.png", workdir: L.a }),
    gen({ ...GEN, prompt: "fast one", out: "art/x.png", workdir: L.b }),
  ]);
  assert.equal(ra.ok && rb.ok, true, JSON.stringify([ra, rb]));
  assert.ok(existsSync(join(L.a, "art", "x.png")) && existsSync(join(L.b, "art", "x.png")));
  assert.equal(existsSync(join(L.main, "art", "x.png")), false);
  assert.ok(records(L.a).includes("art/x.png") && records(L.b).includes("art/x.png"));
});

test("missing, unknown, foreign and pruned workdir are refused; main is byte-identical", async () => {
  const L = gitWorktrees();
  const studio = studioIn(L);
  L.git(L.main, "worktree", "add", "-q", "-b", "wc", join(L.base, "wt-c"));
  rmSync(join(L.base, "wt-c"), { recursive: true, force: true }); // pruned: folder gone
  writeFileSync(join(L.main, "art", "m.png"), scenePng(4, 4));
  const before = snapshotTree(L.main, [".claude"]);
  const call = (workdir, name = "art_register", args = { path: "art/m.png" }) =>
    invoke(
      name,
      { ...args, ...(workdir === undefined ? {} : { workdir }) },
      { via: "mcp" },
      {
        deps: { studio },
      },
    );
  const codeOf = (c) => (e) => e.code === c;
  await assert.rejects(call(undefined), codeOf("WORKDIR_REQUIRED"));
  await assert.rejects(call(L.base), codeOf("WORKDIR_UNKNOWN"));
  await assert.rejects(call(L.foreign), codeOf("WORKDIR_FOREIGN"));
  await assert.rejects(call(join(L.base, "wt-c")), codeOf("WORKDIR_UNKNOWN"));
  await assert.rejects(call("relative/dir"), codeOf("WORKDIR_UNKNOWN"));
  await assert.rejects(
    call(undefined, "art_generate_image", { ...GEN, out: "art/z.png" }),
    codeOf("WORKDIR_REQUIRED"),
  );
  assert.deepEqual(snapshotTree(L.main, [".claude"]), before, "main's art and registry unchanged");
});

test("nested-checkout: a path owned by another checkout is refused through every writer", async () => {
  const L = gitWorktrees();
  const studio = studioIn(L);
  const mainT = resolveWriteTarget(L.main, { workdir: L.main });
  const bBefore = snapshotTree(L.b);
  const gen = (workdir, out) =>
    invoke("art_generate_image", { ...GEN, out, workdir }, { via: "mcp" }, { deps: { studio } });
  const other = (e) => e.code === "PATH_OTHER_CHECKOUT";
  // Generation: Main target into the nested worktree B; a parent into a child repository folder,
  // scanner-excluded (.worktrees/) or not.
  await assert.rejects(gen(L.main, ".claude/worktrees/b/art/hero.png"), other);
  L.git(L.a, "init", "-q", "vendor/lib");
  await assert.rejects(gen(L.a, "vendor/lib/art/x.png"), other);
  L.git(L.main, "init", "-q", ".worktrees/kid");
  await assert.rejects(gen(L.main, ".worktrees/kid/x.png"), other);
  // Sheet save names its file beside the source: a source in B, saved from Main, is refused.
  const { editTarget } = await import("./sprite-studio-open-sheet.mjs");
  assert.throws(() => editTarget(mainT, ".claude/worktrees/b/art/hero.png"), other);
  // Export: the adapters place through the same check (resolveWriteAbs) against the target.
  const { resolveWriteAbs } = await import("./art-write-root.mjs");
  assert.throws(() => resolveWriteAbs(mainT, join(L.main, ".worktrees", "kid", "sprites")), other);
  // A console CLI from the primary tree.
  assert.throws(
    () => cliWritePath(".claude/worktrees/b/x.png", { cwd: L.main, home: L.main }),
    other,
  );
  assert.deepEqual(snapshotTree(L.b), bBefore);
});

test("CLIs: art-gen and art-studio from a worktree cwd write there; outside any checkout refused", async () => {
  const L = gitWorktrees();
  const studio = studioIn(L);
  const io = { env: JEN, root: L.main, connect: async () => null, localDeps: () => ({ studio }) };
  const argv = ["generate", "--prompt", "a cli hero", "--model", GEN.model, "--quality", "low"];
  const ok = await artGen([...argv, "--out", "art/cli.png"], { ...io, cwd: L.a });
  assert.equal(ok.code, EXIT.OK, JSON.stringify(ok.out));
  assert.ok(existsSync(join(L.a, "art", "cli.png")));
  assert.equal(existsSync(join(L.main, "art", "cli.png")), false);
  const out = await artGen([...argv, "--out", "art/no.png"], { ...io, cwd: L.base });
  assert.equal(out.out.code, "WORKDIR_UNKNOWN");
  assert.equal(existsSync(join(L.base, "art", "no.png")), false);
  writeFileSync(join(L.b, "art", "r.png"), scenePng(4, 4));
  let err = "";
  const code = artStudio(["register", "--file", "art/r.png", "--origin", "hand-authored"], {
    cwd: L.b,
    home: L.main,
    env: {},
    stdout: () => {},
    stderr: (s) => {
      err += s;
    },
  });
  assert.equal(code, 0, err);
  assert.ok(records(L.b).includes("art/r.png"));
  assert.equal(records(L.main).includes("art/r.png"), false);
  assert.match(err, /recorded in: /);
  assert.equal(readFileSync(join(L.main, "art", "keep.txt"), "utf8"), "main art\n");
});

test("a Jen console CLI run outside every checkout of its project is refused and writes nothing", () => {
  const cwd = makeTempDir("jen-cli-outside-");
  writeFileSync(join(cwd, "in.png"), scenePng(4, 4));
  const cli = fileURLToPath(new URL("./jen-remove-bg.mjs", import.meta.url));
  const r = spawnSync(process.execPath, [cli, "in.png", "out.png"], {
    windowsHide: true,
    cwd,
    env: spawnEnvForTests(),
    encoding: "utf8",
  });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /WORKDIR_(UNKNOWN|FOREIGN)/);
  assert.equal(existsSync(join(cwd, "out.png")), false);
});
