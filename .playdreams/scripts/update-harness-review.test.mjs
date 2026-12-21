// The updater's final summary tells the truth about what is on disk AFTER --resolve: a sidecar the
// resolver removed (a KEEP_LOCAL drop of model-router.mjs.harness-new) is not listed for review; a
// file held back with its dependency is named as a group; and a stale .git/index.lock is reported
// up front.
import assert from "node:assert/strict";
import { test } from "node:test";
import { signFakeSource } from "./lib/update-release-testkit.mjs";
import { runUpdate } from "./update-harness.mjs";

const ROUTER = ".playdreams/scripts/model-router.mjs";
const SEED = ".claude/settings.json";

function fakeProject() {
  const files = {
    "proj/.playdreams/template-manifest.json": JSON.stringify({
      templateVersion: "1.40",
      managed: { files: [], directories: [] },
    }),
    "proj/.playdreams/config.json": JSON.stringify({ engine: "godot" }),
    "proj/.playdreams/harness-version.json": JSON.stringify({
      version: "1.40",
      commit: "oldcommit",
      source: "SRC",
    }),
    "proj/.mcp.json": '{"mcpServers":{"x":1}}',
    [`proj/${ROUTER}`]: "export const TIERS = { mine: 1 };\n",
    [`SRC/${ROUTER}`]: "export const TIERS = { stock: 1 };\n",
    "SRC/.playdreams/template-manifest.json": JSON.stringify({
      templateVersion: "1.49",
      managed: { files: [], directories: [] },
    }),
  };
  signFakeSource(files);
  const norm = (p) => p.replaceAll("\\", "/").replace(/^\.\//, "");
  const fsLike = {
    _f: files,
    readFileSync: (p) => {
      const k = norm(p);
      if (k in files) return files[k];
      throw new Error(`ENOENT ${k}`);
    },
    existsSync: (p) => norm(p) in files,
    mkdirSync: () => {},
    writeFileSync: (p, c) => {
      files[norm(p)] = c;
    },
    readdirSync: () => [],
  };
  const gitRunner = (args) => (args[0] === "rev-parse" ? "newcommit" : "");
  return { fsLike, gitRunner };
}

const report = (extra = {}) => ({
  copied: [],
  unchanged: [],
  skipped: [],
  refreshed: [],
  current: [],
  customized: [SEED],
  declined: [],
  declinedIgnored: [],
  staleRootSeeds: [],
  excluded: 0,
  gitignoreMerged: false,
  removed: [],
  ...extra,
});

async function update({ resolver, installReport = report(), indexLockLinesFn } = {}) {
  const { fsLike, gitRunner } = fakeProject();
  const logs = [];
  const res = await runUpdate({
    cwd: "proj",
    fsLike,
    gitRunner,
    sourceFlag: "SRC",
    resolve: Boolean(resolver),
    log: (m) => logs.push(m),
    indexLockLinesFn,
    importFn: async (url) => {
      if (url.includes("mcp-build.mjs"))
        return { buildMcpConfig: () => ({ mcpServers: { x: 1 } }) };
      if (url.includes("resolve-sidecars.mjs"))
        return { runResolveSidecars: (o) => resolver(fsLike, o) };
      if (url.includes("smoke-import.mjs")) throw new Error("no smoke gate in this fake");
      return {
        install: () => {
          fsLike._f[`proj/${SEED}.harness-new`] = "{}";
          for (const h of installReport.heldWithDependency ?? [])
            fsLike._f[`proj/${h.file}.harness-new`] = "new";
          return installReport;
        },
        pruneObsoleteTemplates: () => ({ pruned: [] }),
      };
    },
  });
  return { res, logs: logs.join("\n"), fsLike };
}

test("REVIEW is computed after resolution: a sidecar the resolver removed is not listed", async () => {
  const { res, logs } = await update({
    resolver: (fsLike) => {
      // KEEP_LOCAL on model-router: the sidecar goes, nothing is "applied" to the file.
      delete fsLike._f[`proj/${ROUTER}.harness-new`];
      return { appliedFiles: [], plan: { residue: [SEED] } };
    },
  });
  const review = logs.split("\n").find((l) => l.includes("REVIEW — your customized files"));
  assert.ok(review, logs);
  assert.ok(review.includes(`${SEED}.harness-new`), "the sidecar still on disk is listed");
  assert.ok(!review.includes("model-router.mjs.harness-new"), review);
  assert.ok(!res.sidecars.includes(`${ROUTER}.harness-new`));
});

test("without --resolve the model-router sidecar on disk is still listed", async () => {
  const { logs } = await update();
  assert.match(logs, /REVIEW — your customized files.*model-router\.mjs\.harness-new/);
});

test("a file held back with its dependency is named as a group in REVIEW", async () => {
  const held = {
    file: ".playdreams/scripts/sprite-studio-assets/gallery.js",
    dependsOn: [".playdreams/scripts/sprite-studio-assets/project-assets.js"],
    missing: ["mountProjectAssets (.playdreams/scripts/sprite-studio-assets/project-assets.js)"],
  };
  const { logs, fsLike } = await update({ installReport: report({ heldWithDependency: [held] }) });
  assert.match(logs, /REVIEW — HELD BACK with its dependency: .*gallery\.js.*project-assets\.js/);
  const saved = JSON.parse(fsLike._f["proj/.playdreams/var/state/update-report.json"]);
  assert.deepEqual(saved.heldWithDependency, [held], "recorded for the resolver");
});

test("a stale .git/index.lock is reported before anything else runs", async () => {
  const { logs } = await update({
    indexLockLinesFn: () => ["[update] WARNING: stale git lock: proj/.git/index.lock — x"],
  });
  const lines = logs.split("\n");
  assert.ok(lines[0].includes("stale git lock"), lines.slice(0, 3).join("\n"));
});

test("each auto-resolved path is named after the resolved-count line, apart from REVIEW", async () => {
  const { logs } = await update({
    resolver: (fsLike) => {
      delete fsLike._f[`proj/${SEED}.harness-new`];
      return {
        appliedFiles: [
          { file: SEED, verdict: "MERGED" },
          { file: "docs/b.md", verdict: "ADOPT" },
        ],
        plan: { residue: [] },
      };
    },
  });
  const lines = logs.split("\n");
  const at = lines.findIndex((l) => l.includes("resolved 2 sidecar(s) automatically"));
  assert.ok(at >= 0, logs);
  assert.match(lines[at + 1], /auto-resolved for you \(2\)/);
  assert.equal(lines[at + 2], `  ${SEED}  (merged)`);
  assert.equal(lines[at + 3], "  docs/b.md  (adopted)");
  const review = lines.findIndex((l) => l.includes("REVIEW"));
  assert.ok(review === -1 || review > at + 3, "REVIEW stays its own block");
});
