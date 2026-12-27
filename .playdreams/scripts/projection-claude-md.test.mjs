import assert from "node:assert/strict";
import nodeFs from "node:fs";
import nodePath from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { renderRoutingTable, routerHasFloorApi, syncClaudeMdBlocks } from "./claude-md-blocks.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { TIERS } from "./model-router.mjs";

const HERE = nodePath.dirname(fileURLToPath(import.meta.url));

// Load a COPY of claude-md-blocks.mjs next to a synthetic model-router.mjs. This is the
// mixed-version case: a project that edited model-router.mjs keeps its file, so an update can drop a
// refreshed stock claude-md-blocks.mjs beside a project's OLD/customized router.
async function loadBlocksAgainstRouter(routerSource) {
  const dir = makeTempDir("pd-router-mix-");
  nodeFs.writeFileSync(nodePath.join(dir, "model-router.mjs"), routerSource);
  // An installed project ships lib/ beside the router: copy every module the stock router imports
  // statically from ./lib/ (script-run stamp, CLI arg parser, ...).
  nodeFs.mkdirSync(nodePath.join(dir, "lib"));
  const stockRouter = nodeFs.readFileSync(nodePath.join(HERE, "model-router.mjs"), "utf8");
  for (const [, file] of stockRouter.matchAll(/^import [^;]*?["']\.\/lib\/([\w.-]+\.mjs)["']/gm))
    nodeFs.copyFileSync(nodePath.join(HERE, "lib", file), nodePath.join(dir, "lib", file));
  nodeFs.copyFileSync(
    nodePath.join(HERE, "claude-md-blocks.mjs"),
    nodePath.join(dir, "claude-md-blocks.mjs"),
  );
  try {
    return await import(pathToFileURL(nodePath.join(dir, "claude-md-blocks.mjs")).href);
  } finally {
    nodeFs.rmSync(dir, { recursive: true, force: true });
  }
}

// The pre-floor router, verbatim in shape: TIERS only, `review` on sonnet, no floor API.
const LEGACY_ROUTER = `export const TIERS = {
  brief: "opus", gdd: "opus", architecture: "opus", "art-direction": "opus",
  reconcile: "opus", plan: "opus", implement: "opus",
  review: "sonnet", research: "sonnet", validation: "sonnet", "doc-update": "sonnet",
  "screenshot-review": "sonnet", "json-check": "haiku", "file-audit": "haiku",
};
export function modelFor(taskType, opts = {}) {
  if (opts.escalate) return "opus";
  return TIERS[taskType] ?? "sonnet";
}
`;

test("renderRoutingTable lists every task type from TIERS", () => {
  const table = renderRoutingTable();
  for (const task of Object.keys(TIERS)) assert.ok(table.includes(`\`${task}\``), task);
  assert.ok(
    table.includes("**opus**") && table.includes("**sonnet**") && table.includes("**haiku**"),
  );
});

test("renderRoutingTable states the reviewer floor and never routes review to sonnet", () => {
  const table = renderRoutingTable();
  assert.match(table, /Reviewer floor \(binding\)/);
  assert.match(table, /codex exec/);
  assert.match(table, /codex-review\.mjs` is the RECOMMENDED review path/);
  assert.match(table, /Direct Codex CLI use .* is allowed for any purpose/);
  assert.match(table, /Codex is a review path, not a router tier/);
  assert.ok(
    table.includes(
      "`node .playdreams/scripts/codex-review.mjs models show` lists the accepted model per role",
    ),
  );
  const sonnetRow = table.split("\n").find((l) => l.includes("**sonnet**")) ?? "";
  assert.ok(!sonnetRow.includes("`review`"), "review must not be listed on the sonnet row");
  const opusRow = table.split("\n").find((l) => l.includes("**opus**")) ?? "";
  assert.ok(opusRow.includes("`review`"), "review defaults to the opus row");
});

test("syncClaudeMdBlocks replaces only the marked region", () => {
  const doc = [
    "# Doc",
    "<!-- GENERATED:model-routing (from model-router.mjs) -->",
    "stale table",
    "<!-- /GENERATED:model-routing -->",
    "after",
  ].join("\n");
  const out = syncClaudeMdBlocks(doc);
  assert.ok(!out.includes("stale table"));
  assert.ok(out.includes(renderRoutingTable()));
  assert.ok(out.startsWith("# Doc\n") && out.endsWith("after"));
});

test("syncClaudeMdBlocks is idempotent and EOL-preserving", () => {
  const docCrlf =
    "x\r\n<!-- GENERATED:model-routing -->\r\nold\r\n<!-- /GENERATED:model-routing -->\r\n";
  const once = syncClaudeMdBlocks(docCrlf);
  assert.equal(syncClaudeMdBlocks(once), once);
  assert.ok(once.includes("\r\n| Task type | Model |\r\n"));
});

test("content without markers passes through unchanged", () => {
  const doc = "# No markers here\n";
  assert.equal(syncClaudeMdBlocks(doc), doc);
});

// --- M1: mixed-version tolerance (stock module vs PROJECT-OWNED model-router.mjs) ---------------
// A named import of an export the project's router does not have is a SyntaxError at LOAD time.
// projection-build.mjs imports this module, so that crash takes the projection down — and the
// turn-end projection-drift-gate hook fails OPEN on a crash. Silent loss of a gate.

test("a router WITHOUT the floor API does not crash claude-md-blocks (mixed-version update)", async () => {
  const blocks = await loadBlocksAgainstRouter(LEGACY_ROUTER);
  const table = blocks.renderRoutingTable();
  assert.match(table, /\| Task type \| Model \|/);
  assert.ok(table.includes("`implement`") && table.includes("`review`"));
  // ...and the doc must describe THAT router: no floor exports → no floor claim.
  assert.equal(blocks.routerHasFloorApi(), false);
  assert.ok(
    !table.includes("Reviewer floor"),
    "the generated doc must not promise a guarantee the project's router cannot enforce",
  );
  // syncClaudeMdBlocks still works end-to-end against the legacy router
  const doc = "<!-- GENERATED:model-routing -->\nold\n<!-- /GENERATED:model-routing -->";
  assert.ok(!blocks.syncClaudeMdBlocks(doc).includes("old"));
});

test("a router that DOES export the floor API renders the footnote", async () => {
  const routerSrc = nodeFs.readFileSync(nodePath.join(HERE, "model-router.mjs"), "utf8");
  const blocks = await loadBlocksAgainstRouter(routerSrc);
  assert.equal(blocks.routerHasFloorApi(), true);
  assert.match(blocks.renderRoutingTable(), /Reviewer floor \(binding\)/);
  // and in-tree (the real import graph) it is on
  assert.equal(routerHasFloorApi(), true);
  assert.match(renderRoutingTable(), /Reviewer floor \(binding\)/);
});

test("a router exporting NOTHING useful still degrades instead of throwing", async () => {
  const blocks = await loadBlocksAgainstRouter("export const nothing = 1;\n");
  assert.equal(blocks.routerHasFloorApi(), false);
  const table = blocks.renderRoutingTable();
  assert.match(table, /\| Task type \| Model \|/); // header renders even with no tiers
  assert.ok(!table.includes("Reviewer floor"));
  // an explicit tier map still renders normally
  assert.ok(blocks.renderRoutingTable({ implement: "opus" }).includes("`implement`"));
});
