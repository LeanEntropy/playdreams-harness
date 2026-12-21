// tool-apply-npm — the `npm-mcp` and project-local `npm-cli` classes of the offered update (§2.6).
//   stage     copy the ACTIVE tree's package.json (+ lock) into mcp-external/trees/<txn>/
//   install   npm install <pkg>@<exact> --save-exact --ignore-scripts there (never npx); the lock
//             integrity must equal the plan's BEFORE `npm rebuild` runs any lifecycle script
//   check     the MCP probe (npm-mcp) or the CLI surface (npm-cli) passes
//   activate  write active.json atomically to point at the new tree
//   verify    the resolver now resolves the planned version from the new tree
// Running servers keep the old tree, which is never modified; new launches use the new tree.
// npm-mcp ends `pending-restart` until a launcher records a start from the new tree (settle → kept);
// a local CLI is resolved per call, so its checked activation is `kept`. Rollback repoints to the
// previous tree, kept on disk (last two trees): no download, no npm ci, no running file touched.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { toolById } from "../tool-registry.mjs";
import { EXTERNAL_DIR, resolveExternal } from "./local-pkg.mjs";
import { readJson, readLaunch, runNpm } from "./mcp-external.mjs";
import { installSpecs } from "./tool-release.mjs";
import {
  activate,
  activePath,
  base,
  capabilityFailure,
  checkPinned,
  cliSurface,
  discard,
  inside,
  installExact,
  installVerified,
  pruneTrees,
  stageTree,
  treeRel,
} from "./tool-tree.mjs";
import { conclude, enter, save } from "./tool-txn.mjs";

export {
  activate,
  capabilityFailure,
  checkPinned,
  cliSurface,
  installExact,
  pruneTrees,
  stageTree,
  treeRel,
};

/** The manual steps a failed rollback prints. */
export function manualSteps(_root, j) {
  const prev = j.prevRel && j.prevRel !== "." ? `${EXTERNAL_DIR}/${j.prevRel}` : EXTERNAL_DIR;
  return [
    `Edit ${EXTERNAL_DIR}/active.json to: {"schema": 1, "tree": "${j.prevRel ?? "."}"}`,
    `In ${prev}/ run: npm install ${j.pkg}@${j.from} --save-exact --no-audit --no-fund`,
    "Restart Claude Code so the MCP servers relaunch from that tree.",
  ];
}

/** Repoint to the previous tree and confirm the previous version resolves. */
export function rollback(root, j, { fs = nodeFs } = {}) {
  enter(root, j, "rolling-back", {}, { fs });
  const tool = toolById(j.tool);
  try {
    activate(root, j.prevRel ?? ".", {}, { fs });
  } catch (e) {
    return conclude(
      root,
      j,
      "rollback-failed",
      { reason: `active.json: ${e.message}`, manual: manualSteps(root, j) },
      { fs },
    );
  }
  const hit = resolveExternal(j.pkg, tool?.bin ?? null, { root, fs });
  if (!hit || hit.version !== j.from || !fs.existsSync(hit.entry ?? ""))
    return conclude(
      root,
      j,
      "rollback-failed",
      {
        reason: `the previous tree does not resolve ${j.pkg}@${j.from} (${hit ? hit.version : "absent"})`,
        manual: manualSteps(root, j),
      },
      { fs },
    );
  return conclude(root, j, "rolled-back", {}, { fs });
}

/** After activation: the resolver must give the planned version from the new tree. */
function verifyActive(root, j, { fs, postActivate }) {
  enter(root, j, "verifying", {}, { fs });
  const tool = toolById(j.tool);
  const hit = resolveExternal(j.pkg, tool?.bin ?? null, { root, fs });
  const tree = nodePath.join(base(root), treeRel(j.id));
  let r =
    hit?.version === j.to && inside(tree, hit.dir)
      ? { ok: true }
      : { ok: false, reason: `the active tree resolves ${hit?.version ?? "nothing"}` };
  if (r.ok && postActivate) r = postActivate(root, j);
  if (!r.ok) {
    j.failedCheck = r.failedCheck ?? "activate";
    j.reason = r.reason;
    return rollback(root, j, { fs });
  }
  j.pruned = pruneTrees(root, [treeRel(j.id), j.prevRel], { fs });
  const outcome = j.class === "npm-mcp" ? "pending-restart" : "kept";
  return conclude(root, j, outcome, { activatedAt: j.activatedAt }, { fs });
}

/** apply for npm-mcp / local npm-cli. `plan` is the saved plan; `j` the fresh journal. */
export async function applyNpm(root, plan, j, opts = {}) {
  const { fs = nodeFs, npm = runNpm, specFor, probe, postActivate, cliRun } = opts;
  const tool = toolById(plan.tool);
  enter(root, j, "staging", {}, { fs });
  const staged = stageTree(root, j.id, { fs });
  Object.assign(j, { prevRel: staged.prevRel, tree: treeRel(j.id) });
  enter(root, j, "installing", {}, { fs });
  const fail = (failedCheck, reason) => {
    discard(fs, staged.tree);
    return conclude(root, j, "failed", { failedCheck, reason }, { fs });
  };
  const spec = specFor?.(plan) ?? installSpecs(tool, plan.version);
  const pin = installVerified(staged.tree, spec, plan.pkg, plan.bin, plan, { npm, fs });
  if (!pin.ok) return fail(pin.failedCheck, pin.reason);
  enter(root, j, "checking", {}, { fs });
  const check =
    tool.class === "npm-mcp"
      ? await (probe ?? defaultProbe)(root, plan.tool, staged.tree)
      : cliSurface(pin.hit.entry, tool, plan.version, cliRun ? { run: cliRun } : {});
  if (check.status !== "pass" && !check.ok) {
    if (check.failedCheck)
      capabilityFailure(root, {
        tool: plan.tool,
        version: plan.version,
        capability: check.failedCheck,
      });
    return fail(check.failedCheck ?? "probe", check.reason ?? `probe ${check.status}`);
  }
  j.checks = check.checks ? Object.keys(check.checks) : ["cli:version", "cli:surface"];
  enter(root, j, "activating", {}, { fs });
  activate(root, treeRel(j.id), { previous: staged.prevRel, txn: j.id }, { fs });
  j.activatedAt = new Date().toISOString();
  save(root, j, { fs });
  return verifyActive(root, j, { fs, postActivate });
}

async function defaultProbe(root, id, tree) {
  const { probeTool } = await import("../mcp-probe.mjs");
  return probeTool(root, id, { tree });
}

/** pending-restart → kept once a launcher start from this transaction's tree is recorded. */
export function settleNpm(root, j, { fs = nodeFs } = {}) {
  if (j.outcome !== "pending-restart") return j;
  const a = readJson(fs, activePath(root));
  if (a?.txn !== j.id) return save(root, Object.assign(j, { superseded: true }), { fs });
  const rec = readLaunch(root, j.pkg, { fs });
  const tree = nodePath.join(base(root), treeRel(j.id));
  if (
    rec?.from === "mcp-external" &&
    rec.version === j.to &&
    typeof rec.tree === "string" &&
    inside(tree, rec.tree) &&
    Date.parse(rec.at) >= Date.parse(j.activatedAt)
  )
    return conclude(root, j, "kept", { runningSince: rec.at }, { fs });
  return j;
}

/** recover: before activation → discard (failed); mid-activation → finish or discard; after → verify. */
export function recoverNpm(root, j, opts = {}) {
  const { fs = nodeFs } = opts;
  const tree = nodePath.join(base(root), treeRel(j.id));
  if (j.state === "rolling-back") return rollback(root, j, { fs });
  const swapped = readJson(fs, activePath(root))?.txn === j.id;
  if (j.state === "verifying" || (j.state === "activating" && swapped)) {
    j.activatedAt ??= new Date().toISOString();
    return verifyActive(root, j, { fs, postActivate: opts.postActivate });
  }
  discard(fs, tree);
  return conclude(
    root,
    j,
    "failed",
    {
      failedCheck: "interrupted",
      reason: `interrupted while ${j.state}: nothing active changed; run apply again with a fresh plan`,
    },
    { fs },
  );
}
