// tool-apply-web — the game-owned `web-dep` class of the offered update (§2.6), in a prototype or the
// game dir (web deps stay inside the game: the game needs them).
//   guard     refuse (failed, nothing changed) while a dev server or a Playwright / smoke run is
//             live for that dir
//   snapshot  package.json + package-lock.json into the journal's scratch dir
//   set aside rename node_modules to .node_modules.prev-<txn>
//   install   npm install <pkg>@<exact> --save-exact --ignore-scripts in the dir (never npx); the
//             lock integrity must equal the plan's before `npm rebuild` runs lifecycle scripts
//   check     exact version + the lock's integrity equals the plan's, then web-validate (typecheck +
//             lint) and the web smoke (run-web-smoke.mjs)
//   keep      drop the set-aside tree → kept.  Rollback: rename back, restore package.json + lock.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { spawnSync } from "./env-child.mjs";
import { resolve } from "./local-pkg.mjs";
import { runNpm } from "./mcp-external.mjs";
import { installVerified } from "./tool-tree.mjs";
import { conclude, enter, save, txnDir } from "./tool-txn.mjs";
import { escapesDir } from "./win-cmd.mjs";

const FILES = ["package.json", "package-lock.json"];
const prevName = (j) => `.node_modules.prev-${j.id}`;

/** The game/prototype dir of a web plan, contained in the project. Throws when it escapes. */
export function webDir(root, where) {
  const abs = nodePath.resolve(root, where ?? ".");
  if (escapesDir(nodePath.relative(nodePath.resolve(root), abs)))
    throw new Error(`${where} is outside the project`);
  return abs;
}

/** Is a dev server, Playwright or a web smoke/capture run live for `dir`? Returns a reason or null. */
export async function webBusy(root, dir) {
  try {
    const { keyFor, pidAlive, readRegistry } = await import("../web-dev-server.mjs");
    const reg = readRegistry(nodePath.join(root, ".playdreams/var/web/dev-servers.json"));
    const e = reg[keyFor(dir)];
    if (e && pidAlive(e.pid))
      return `the dev server for this dir is running (pid ${e.pid}); stop it first`;
  } catch {
    /* no registry */
  }
  try {
    const { listProcesses } = await import("../unity-project-lock.mjs");
    const norm = (s) => (process.platform === "win32" ? s.toLowerCase().replaceAll("/", "\\") : s);
    const d = norm(dir);
    const hit = listProcesses().find(
      (p) =>
        p.pid !== process.pid &&
        norm(p.command).includes(d) &&
        /playwright|vite|run-web-(smoke|capture)/i.test(p.command),
    );
    if (hit) return `a dev server or Playwright run uses this dir (pid ${hit.pid}); stop it first`;
  } catch {
    /* no process listing: the dev-server registry is the check */
  }
  return null;
}

/** The default post-checks: web-validate (typecheck + lint), then the web runtime smoke. */
export function webPostChecks(root, dir, { npm = runNpm } = {}) {
  for (const script of ["typecheck", "lint"]) {
    const r = npm(["run", script], { cwd: dir });
    if (!r.ok)
      return {
        ok: false,
        failedCheck: `web-validate:${script}`,
        reason: `npm run ${script} failed`,
      };
  }
  const smoke = nodePath.join(root, ".playdreams/scripts/run-web-smoke.mjs");
  const r = spawnSync(process.execPath, [smoke, "--dir", dir], {
    encoding: "utf8",
    timeout: 900_000,
    harnessChild: true,
    cwd: root,
  });
  if (r.status !== 0)
    return { ok: false, failedCheck: "web-smoke", reason: "run-web-smoke.mjs failed" };
  return { ok: true };
}

function restore(root, j, dir, fs) {
  enter(root, j, "rolling-back", {}, { fs });
  const prev = nodePath.join(dir, prevName(j));
  const nm = nodePath.join(dir, "node_modules");
  try {
    if (fs.existsSync(prev)) {
      fs.rmSync(nm, { recursive: true, force: true });
      fs.renameSync(prev, nm);
    }
    for (const f of FILES) {
      const s = nodePath.join(txnDir(root, j.id), f);
      if (fs.existsSync(s)) fs.copyFileSync(s, nodePath.join(dir, f));
      else if (j.hadFiles?.[f] === false) fs.rmSync(nodePath.join(dir, f), { force: true });
    }
  } catch (e) {
    return conclude(
      root,
      j,
      "rollback-failed",
      { reason: e.message, manual: webManual(j, dir) },
      { fs },
    );
  }
  const back = resolve(j.pkg, null, { tree: dir, fs });
  if (j.hadNodeModules && back?.version !== j.from)
    return conclude(
      root,
      j,
      "rollback-failed",
      {
        reason: `${j.pkg} resolves ${back?.version ?? "nothing"}, ${j.from} expected`,
        manual: webManual(j, dir),
      },
      { fs },
    );
  return conclude(root, j, "rolled-back", {}, { fs });
}

const webManual = (j, dir) => [
  `In ${dir}: delete node_modules and rename ${prevName(j)} back to node_modules (if it exists).`,
  `Copy package.json and package-lock.json from .playdreams/var/tool-currency/txn/${j.id}/ back into ${dir}.`,
  `Or reinstall: npm install ${j.pkg}@${j.from} --save-exact --no-audit --no-fund`,
];

/** apply for a web-dep. `busy` / `postChecks` are injectable (tests stub the browser runs). */
export async function applyWeb(root, plan, j, opts = {}) {
  const { fs = nodeFs, npm = runNpm, specFor } = opts;
  const dir = webDir(root, plan.where);
  const busy = await (opts.busy ?? webBusy)(root, dir);
  if (busy) return conclude(root, j, "failed", { failedCheck: "busy", reason: busy }, { fs });
  enter(
    root,
    j,
    "snapshot",
    { dir: nodePath.relative(root, dir).replaceAll("\\", "/") || "." },
    { fs },
  );
  fs.mkdirSync(txnDir(root, j.id), { recursive: true });
  j.hadFiles = {};
  for (const f of FILES) {
    const p = nodePath.join(dir, f);
    j.hadFiles[f] = fs.existsSync(p);
    if (j.hadFiles[f]) fs.copyFileSync(p, nodePath.join(txnDir(root, j.id), f));
  }
  const nm = nodePath.join(dir, "node_modules");
  j.hadNodeModules = fs.existsSync(nm);
  enter(root, j, "setting-aside", {}, { fs });
  if (j.hadNodeModules) fs.renameSync(nm, nodePath.join(dir, prevName(j)));
  enter(root, j, "installing", {}, { fs });
  const back = (failedCheck, reason) => {
    Object.assign(j, { failedCheck, reason });
    return restore(root, j, dir, fs);
  };
  const spec = specFor?.(plan) ?? `${plan.pkg}@${plan.version}`;
  const pin = installVerified(dir, spec, plan.pkg, null, plan, { npm, fs });
  if (!pin.ok) return back(pin.failedCheck, pin.reason);
  enter(root, j, "checking", {}, { fs });
  const pc = (opts.postChecks ?? webPostChecks)(root, dir, { npm });
  if (!pc.ok) return back(pc.failedCheck, pc.reason);
  enter(root, j, "keeping", {}, { fs });
  try {
    fs.rmSync(nodePath.join(dir, prevName(j)), { recursive: true, force: true });
  } catch {
    j.note = `${prevName(j)} could not be removed; delete it when convenient`;
    save(root, j, { fs });
  }
  return conclude(root, j, "kept", {}, { fs });
}

/** recover: before anything moved → failed; while set aside / installing / checking → roll back. */
export function recoverWeb(root, j, opts = {}) {
  const { fs = nodeFs } = opts;
  const dir = webDir(root, j.dir ?? j.where);
  if (["started", "snapshot"].includes(j.state))
    return conclude(
      root,
      j,
      "failed",
      { failedCheck: "interrupted", reason: `interrupted while ${j.state}: nothing changed` },
      { fs },
    );
  if (j.state === "keeping") return conclude(root, j, "kept", {}, { fs });
  return restore(root, j, dir, fs);
}
