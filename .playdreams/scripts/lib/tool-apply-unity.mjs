// tool-apply-unity — the Unity plugin + paired unity-mcp-cli JOINT transaction (§2.6):
//   1 snapshot Packages/manifest.json, packages-lock.json and the CLI tree pointer; stage the CLI tree
//   2 edit the plugin dependency in manifest.json, keeping its formatting
//   3 editor open: ask it to resolve (Client.Resolve), then poll wait-for-ready + the lock until it
//     loaded the target (awaitLoaded) or the deadline passed
//   4 verify the version that actually LOADED: packages-lock resolved to it, Library/PackageCache has
//     it, and the editor reports this project
//   5 invalidate the mcp-wrap gate cache, activate the staged CLI tree, re-run the gate and
//     unity-validate (0 console errors)
//   6 any failure: restore manifest + lock + CLI pointer TOGETHER, wait for re-resolution and verify
//     the previous plugin loaded — or rollback-failed with the manual steps
//   7 editor closed: stop after 2 → pending-verify; `recover` runs 3–6 once the editor is open
// The editor itself sits behind lib/unity-editor-adapter.mjs (injectable: tests use fixtures).
import nodeFs from "node:fs";
import nodePath from "node:path";
import { projectContext } from "../tool-detect.mjs";
import { toolById } from "../tool-registry.mjs";
import { EXTERNAL_DIR } from "./local-pkg.mjs";
import { readJson, runNpm, writeJson } from "./mcp-external.mjs";
import {
  activate,
  cliSurface,
  installVerified,
  pruneTrees,
  stageTree,
  treeRel,
} from "./tool-tree.mjs";
import { conclude, enter, save, txnDir } from "./tool-txn.mjs";
import { defaultEditor } from "./unity-editor-adapter.mjs";

const FILES = ["manifest.json", "packages-lock.json"];
export const GATE_CACHE = ".playdreams/engines/unity/mcp-wrap/.tmp/gate-cache.json";
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** manifest.json text with `pkg`'s version string replaced, every other byte kept. null if absent. */
export function setManifestDep(text, pkg, version) {
  const re = new RegExp(`("${esc(pkg)}"\\s*:\\s*")([^"]*)(")`);
  return re.test(text) ? text.replace(re, (_m, a, _v, c) => `${a}${version}${c}`) : null;
}

/** Did `version` of `pkg` actually load? { ok, reason } from packages-lock + Library/PackageCache. */
export function loadedVersion(gameDir, pkg, version, { fs = nodeFs } = {}) {
  const lock = readJson(fs, nodePath.join(gameDir, "Packages", "packages-lock.json"));
  const got = lock?.dependencies?.[pkg]?.version;
  if (got !== version)
    return {
      ok: false,
      reason: `packages-lock.json resolved ${pkg} to ${got ?? "nothing"}, not ${version}`,
    };
  const cache = nodePath.join(gameDir, "Library", "PackageCache");
  let names = [];
  try {
    names = fs.readdirSync(cache).filter((n) => n.startsWith(`${pkg}@`));
  } catch {
    /* no cache */
  }
  // Unity writes <pkg>@<version>; newer editors may use <pkg>@<hash> — then its package.json decides.
  const hit = names.find(
    (n) =>
      n === `${pkg}@${version}` ||
      readJson(fs, nodePath.join(cache, n, "package.json"))?.version === version,
  );
  return hit
    ? { ok: true }
    : { ok: false, reason: `Library/PackageCache has no ${pkg}@${version}` };
}

/**
 * Ask the open editor to re-resolve, then poll (wait-for-ready + loadedVersion) until `version`
 * loaded or the deadline passed. A live editor (6000.3, 2026-12-02) never re-read an edited
 * manifest while unfocused, and wait-for-ready answers at once, so one check read the OLD lock.
 * → { ok } | { ok:false, reason, check }.
 */
export async function awaitLoaded(gameDir, editor, pkg, version, opts = {}) {
  const { fs = nodeFs, resolveTimeoutMs = 300_000, pollMs = 3_000 } = opts;
  if (editor.resolve) {
    const r = await editor.resolve(gameDir);
    if (r && r.ok === false) return { ok: false, check: "unity:resolve", reason: r.reason };
  }
  const deadline = Date.now() + resolveTimeoutMs;
  for (;;) {
    const w = await editor.waitForReady(gameDir);
    if (w && w.ok === false) {
      if (Date.now() >= deadline)
        return { ok: false, check: "unity:ready", reason: "wait-for-ready did not report ready" };
    } else {
      const l = loadedVersion(gameDir, pkg, version, { fs });
      if (l.ok || Date.now() >= deadline) return { ...l, check: "plugin:loaded" };
    }
    await new Promise((res) => setTimeout(res, pollMs));
  }
}

const gameDirOf = (root, opts) => opts.gameDir ?? projectContext(root).gameRoot;
const pk = (gameDir, f) => nodePath.join(gameDir, "Packages", f);

export function invalidateGateCache(root, { fs = nodeFs, gateCache } = {}) {
  fs.rmSync(gateCache ?? nodePath.join(root, GATE_CACHE), { force: true });
}

export const unityManual = (_root, j) => [
  `Copy manifest.json and packages-lock.json from .playdreams/var/tool-currency/txn/${j.id}/ back into ${j.gameDirRel ?? "<gameDir>"}/Packages/.`,
  `Edit ${EXTERNAL_DIR}/active.json to: ${JSON.stringify(j.prevActive ?? { schema: 1, tree: j.prevRel ?? "." })}`,
  `Delete ${GATE_CACHE}, open the project and let Package Manager resolve ${j.pkg}@${j.from}, then run unity-validate.`,
];

async function verifyPrevious(root, j, opts) {
  const { fs = nodeFs } = opts;
  const editor = opts.editor ?? defaultEditor(root);
  const gameDir = gameDirOf(root, opts);
  if (!(await editor.isOpen(gameDir)))
    return conclude(root, j, "pending-verify", { phase: "rollback" }, { fs });
  const l = await awaitLoaded(gameDir, editor, j.pkg, j.from, opts);
  if (!l.ok || !(await editor.sameProject(gameDir)))
    return conclude(
      root,
      j,
      "rollback-failed",
      {
        rollbackReason: l.reason ?? "the editor reports another project",
        manual: unityManual(root, j),
      },
      { fs },
    );
  return conclude(root, j, "rolled-back", { phase: null }, { fs });
}

/** Step 6: restore manifest + lock + CLI pointer together, then verify the previous plugin loaded. */
export async function jointRollback(root, j, opts = {}) {
  const { fs = nodeFs } = opts;
  enter(root, j, "rolling-back", {}, { fs });
  const gameDir = gameDirOf(root, opts);
  try {
    for (const f of FILES) {
      const s = nodePath.join(txnDir(root, j.id), f);
      if (fs.existsSync(s)) fs.copyFileSync(s, pk(gameDir, f));
    }
    writeJson(
      fs,
      nodePath.join(root, EXTERNAL_DIR, "active.json"),
      j.prevActive ?? { schema: 1, tree: j.prevRel ?? "." },
    );
    invalidateGateCache(root, opts);
  } catch (e) {
    return conclude(
      root,
      j,
      "rollback-failed",
      { rollbackReason: e.message, manual: unityManual(root, j) },
      { fs },
    );
  }
  return verifyPrevious(root, j, opts);
}

/** Steps 3–6 (the editor is open). */
export async function verifyJoint(root, j, opts = {}) {
  const { fs = nodeFs } = opts;
  const editor = opts.editor ?? defaultEditor(root);
  const gameDir = gameDirOf(root, opts);
  const fail = (failedCheck, reason) => {
    Object.assign(j, { failedCheck, reason });
    return jointRollback(root, j, opts);
  };
  enter(root, j, "resolving", {}, { fs });
  const l = await awaitLoaded(gameDir, editor, j.pkg, j.to, opts);
  if (!l.ok) return fail(l.check, l.reason);
  if (!(await editor.sameProject(gameDir)))
    return fail("plugin:loaded", "the editor reports another project path");
  enter(root, j, "activating-cli", {}, { fs });
  invalidateGateCache(root, opts);
  activate(root, treeRel(j.id), { previous: j.prevRel, txn: j.id }, { fs });
  enter(root, j, "gating", {}, { fs });
  const g = await editor.gate();
  if (!g.ok) return fail("mcp-wrap:gate", g.reason);
  const v = await editor.validate(gameDir);
  if (!v.ok) return fail("unity-validate", v.reason);
  j.pruned = pruneTrees(root, [treeRel(j.id), j.prevRel], { fs });
  return conclude(root, j, "kept", { phase: null }, { fs });
}

/** apply for upm (+ the paired CLI). `plan.cli` carries the CLI pin. */
export async function applyUnity(root, plan, j, opts = {}) {
  const { fs = nodeFs, npm = runNpm, specFor } = opts;
  const editor = opts.editor ?? defaultEditor(root);
  const gameDir = gameDirOf(root, opts);
  const cliTool = toolById("unity-mcp-cli");
  enter(
    root,
    j,
    "snapshot",
    { gameDirRel: nodePath.relative(root, gameDir).replaceAll("\\", "/") || ".", cli: plan.cli },
    { fs },
  );
  const manifest = pk(gameDir, "manifest.json");
  if (!fs.existsSync(manifest))
    return conclude(
      root,
      j,
      "failed",
      { failedCheck: "manifest", reason: "no Packages/manifest.json" },
      { fs },
    );
  fs.mkdirSync(txnDir(root, j.id), { recursive: true });
  for (const f of FILES)
    if (fs.existsSync(pk(gameDir, f)))
      fs.copyFileSync(pk(gameDir, f), nodePath.join(txnDir(root, j.id), f));
  const active = readJson(fs, nodePath.join(root, EXTERNAL_DIR, "active.json"));
  Object.assign(j, { prevActive: active ?? { schema: 1, tree: "." } });
  enter(root, j, "staging-cli", {}, { fs });
  const staged = stageTree(root, j.id, { fs });
  j.prevRel = staged.prevRel;
  save(root, j, { fs });
  const failed = (failedCheck, reason) => {
    fs.rmSync(staged.tree, { recursive: true, force: true });
    return conclude(root, j, "failed", { failedCheck, reason }, { fs });
  };
  const spec = specFor?.(plan.cli) ?? `${plan.cli.pkg}@${plan.cli.version}`;
  const pin = installVerified(staged.tree, spec, plan.cli.pkg, plan.cli.bin, plan.cli, { npm, fs });
  if (!pin.ok) return failed(pin.failedCheck, pin.reason);
  const s = (opts.cliCheck ?? cliSurface)(pin.hit.entry, cliTool, plan.cli.version);
  if (!s.ok) return failed(s.failedCheck, s.reason);
  enter(root, j, "editing-manifest", {}, { fs });
  const text = setManifestDep(fs.readFileSync(manifest, "utf8"), plan.pkg, plan.version);
  if (text === null) return failed("manifest", `manifest.json has no ${plan.pkg} dependency`);
  const tmp = `${manifest}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, manifest);
  if (!(await editor.isOpen(gameDir)))
    return conclude(root, j, "pending-verify", { phase: "apply" }, { fs });
  return verifyJoint(root, j, { ...opts, editor });
}

/** recover / resume a pending-verify joint transaction. */
export async function recoverUnity(root, j, opts = {}) {
  const { fs = nodeFs } = opts;
  const editor = opts.editor ?? defaultEditor(root);
  const o = { ...opts, editor };
  if (j.state === "rolling-back") return jointRollback(root, j, o);
  if (["started", "snapshot", "staging-cli"].includes(j.state)) {
    fs.rmSync(nodePath.join(root, EXTERNAL_DIR, treeRel(j.id)), { recursive: true, force: true });
    return conclude(
      root,
      j,
      "failed",
      {
        failedCheck: "interrupted",
        reason: `interrupted while ${j.state}: nothing active changed`,
      },
      { fs },
    );
  }
  if (!(await editor.isOpen(gameDirOf(root, o)))) {
    if (j.outcome === "pending-verify") return j;
    return conclude(root, j, "pending-verify", { phase: "apply" }, { fs });
  }
  if (j.outcome === "pending-verify" && j.phase === "rollback") return verifyPrevious(root, j, o);
  return verifyJoint(root, j, o);
}
