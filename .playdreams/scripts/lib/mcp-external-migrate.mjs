// mcp-external-migrate — move an existing project's external MCP packages out of the harness-owned
// .playdreams/mcp-servers/ into its own .playdreams/mcp-external/, without losing a version the
// user chose and without breaking a launch path before the user adopts the new .mcp.json.
// Runs inside install() (the FETCHED installer, so it also runs on the first update to this
// release), under the project-wide update lock, journalled in var/tool-currency/migration.json —
// every step is recorded before it runs, so an interrupted migration resumes where it stopped:
//   beforeCopy  (before any managed file is copied)
//     snapshot  installed version + declared spec of each external package in mcp-servers
//     seed      mcp-external/package.json at exactly those versions (older versions and deliberate
//               downgrades preserved; no node_modules → lock/declared). Only packages the old
//               tree had move: nothing is seeded from a shipped pin; a global CLI stays global.
//     install   resolve first (a tool a global/PATH install satisfies, or one with no recorded
//               integrity, is not carried); npm install --ignore-scripts; each carried package
//               checked against the old lock version + integrity; only then npm rebuild; validate
//               (+ `probe`, the hook point for Stage 3's MCP probe). Offline/failing → `pending`.
//   afterCopy   the legacy-deps bridge: the freshly copied mcp-servers/package.json + lock get the
//               external deps back at the snapshotted versions, so `npm ci` there keeps old paths.
//   finish      only when the active .mcp.json uses --pkg for each migrated server AND a launcher
//               start from mcp-external is recorded since the migration: drop the bridge, prune.
// Customized .mcp.json entries are never rewritten; they are reported, and a package one still
// launches from mcp-servers stays bridged (`retained`).
import nodeFs from "node:fs";
import nodePath from "node:path";
import { bridgeLock, unbridgeLock } from "./lock-merge.mjs";
import {
  classifyMcpEntries,
  EXTERNAL,
  EXTERNAL_DIR,
  LEGACY_DIR,
  readJson,
  readLaunch,
  runNpm,
  writeJson,
} from "./mcp-external.mjs";
import { legacyPackages, snapshot, validateTree } from "./mcp-external-snapshot.mjs";
import { resolveOutside } from "./pkg-installed.mjs";
import { checkPinned } from "./tool-tree.mjs";
import { acquireUpdateLock, TOOL_CURRENCY_DIR } from "./update-lock.mjs";

export { legacyPackages, snapshot, validateTree };

export const JOURNAL = `${TOOL_CURRENCY_DIR}/migration.json`;
const SAVED = `${TOOL_CURRENCY_DIR}/migration`;
const J = (root, rel) => nodePath.join(root, rel);
export const readJournal = (root, fs = nodeFs) => readJson(fs, J(root, JOURNAL));
function save(fs, root, j, step, status = "done") {
  j.steps = [...(j.steps ?? []), { step, status, at: new Date().toISOString() }].slice(-40);
  writeJson(fs, J(root, JOURNAL), j);
}

function seedPackageJson(fs, root, sourceRoot, j) {
  const p = nodePath.join(J(root, EXTERNAL_DIR), "package.json");
  const cur = readJson(fs, p);
  const shipped = sourceRoot
    ? readJson(fs, nodePath.join(J(sourceRoot, EXTERNAL_DIR), "package.json"))
    : null;
  const isShippedSeed =
    cur && shipped && JSON.stringify(cur.dependencies) === JSON.stringify(shipped.dependencies);
  if (cur && !j.seededByUs && !isShippedSeed) {
    j.keptExisting = true; // the project already owns a tree: it is the user's, never overwritten
    return;
  }
  const dependencies = Object.fromEntries(
    Object.entries(j.snapshot)
      .filter(([, s]) => s.carry !== false)
      .map(([k, s]) => [k, s.spec]),
  );
  writeJson(fs, p, {
    name: "playdreams-mcp-external",
    private: true,
    description: shipped?.description ?? "PROJECT-OWNED external MCP servers and CLIs.",
    dependencies,
  });
  j.seededByUs = true;
}

function seedAndInstall(fs, root, sourceRoot, j, { npm, probe, now }) {
  save(fs, root, Object.assign(j, { state: "seeding" }), "seed", "running");
  seedPackageJson(fs, root, sourceRoot, j);
  save(fs, root, Object.assign(j, { state: "installing" }), "install", "running");
  // Integrity first: no package script runs until every carried package matches the old lock.
  const r = npm(["install", "--ignore-scripts", "--no-audit", "--no-fund"], {
    cwd: J(root, EXTERNAL_DIR),
  });
  const pending = (reason) => {
    save(
      fs,
      root,
      Object.assign(j, { state: "pending", pendingReason: reason }),
      "install",
      "failed",
    );
    return j;
  };
  if (!r?.ok)
    return pending(
      `npm install in ${EXTERNAL_DIR} failed: ${
        String(r?.output ?? "")
          .trim()
          .split(/\r?\n/)
          .at(-1) ?? ""
      }`,
    );
  for (const [pkg, s] of Object.entries(j.snapshot)) {
    if (s.carry === false) continue;
    const bin = EXTERNAL.find((e) => e.pkg === pkg)?.bin;
    const pin = checkPinned(J(root, EXTERNAL_DIR), pkg, bin, s, { fs });
    if (!pin.ok) return pending(`${pin.reason} — no package code ran`);
  }
  const rb = npm(["rebuild", "--no-audit", "--no-fund"], { cwd: J(root, EXTERNAL_DIR) });
  if (!rb?.ok) return pending(`npm rebuild in ${EXTERNAL_DIR} failed`);
  const v = validateTree(root, j.snapshot, { fs, probe });
  if (!v.ok) return pending(`validation failed: ${v.bad.join("; ")}`);
  const active = nodePath.join(J(root, EXTERNAL_DIR), "active.json");
  if (!fs.existsSync(active)) writeJson(fs, active, { schema: 1, tree: "." });
  delete j.pendingReason;
  save(
    fs,
    root,
    Object.assign(j, { state: "validated", seededAt: new Date(now()).toISOString() }),
    "validate",
  );
  return j;
}

/**
 * Resolve first: a package a global or PATH install already satisfies is NOT carried into
 * mcp-external (it stays bridged for the old launch paths), and neither is one the old lock gives
 * no integrity for — `tool-currency.mjs install` pins that one. Each gets `carry: false` + why.
 */
function carryPlan(root, snap, { fs, env }) {
  for (const [pkg, s] of Object.entries(snap)) {
    const bin = EXTERNAL.find((e) => e.pkg === pkg)?.bin;
    const out = resolveOutside(pkg, bin, { root, env, fs }).hit;
    if (out) Object.assign(s, { carry: false, skip: `satisfied by ${out.from}` });
    else if (!s.version || !s.integrity)
      Object.assign(s, {
        carry: false,
        skip: "no recorded integrity: tool-currency.mjs install pins it",
      });
  }
  return snap;
}

function locked(root, fs, fn) {
  const l = acquireUpdateLock(root, { holder: "mcp-external-migration", fs });
  if (l.held) return { state: "locked", holder: l.holder };
  try {
    return fn();
  } finally {
    l.release();
  }
}

/** Snapshot (once), seed, install, validate; then try to finish. Before any managed file is copied. */
export function beforeCopy({
  root,
  sourceRoot,
  fs = nodeFs,
  npm = runNpm,
  probe = null,
  now = Date.now,
  env = process.env,
} = {}) {
  // Nothing to move, as in every new project: no lock, whose empty folder would stay in the game.
  if (!readJournal(root, fs) && !legacyPackages(root, fs).length) return { state: "none" };
  return locked(root, fs, () => {
    let j = readJournal(root, fs);
    if (j?.state === "finished") return { ...j, noop: true };
    if (!j) {
      if (!legacyPackages(root, fs).length) return { state: "none" };
      j = {
        schema: 1,
        id: "mcp-external",
        state: "snapshotting",
        startedAt: new Date(now()).toISOString(),
      };
      save(fs, root, j, "snapshot", "running");
      for (const f of ["package.json", "package-lock.json"]) {
        const s = nodePath.join(J(root, LEGACY_DIR), f);
        if (fs.existsSync(s)) {
          fs.mkdirSync(J(root, SAVED), { recursive: true });
          fs.copyFileSync(s, nodePath.join(J(root, SAVED), `mcp-servers.${f}`));
        }
      }
      j.snapshot = carryPlan(root, snapshot(root, sourceRoot, fs), { fs, env });
      save(fs, root, Object.assign(j, { state: "snapshotted" }), "snapshot");
    }
    if (j.state !== "validated" || !validateTree(root, j.snapshot, { fs }).ok)
      j = seedAndInstall(fs, root, sourceRoot, j, { npm, probe, now });
    if (j.state === "validated") return finishLocked({ root, fs, npm, j }).journal ?? j;
    return j;
  });
}

/** The legacy-deps bridge, after install() copied the shipped mcp-servers package.json + lock. */
export function afterCopy({ root, fs = nodeFs } = {}) {
  return locked(root, fs, () => {
    const j = readJournal(root, fs);
    if (!j?.snapshot) return { bridged: [] };
    const pkgs = j.state === "finished" ? (j.retained ?? []) : Object.keys(j.snapshot);
    const specs = Object.fromEntries(
      pkgs.filter((p) => j.snapshot[p]?.bridgeSpec).map((p) => [p, j.snapshot[p].bridgeSpec]),
    );
    if (!Object.keys(specs).length) return { bridged: [] };
    const tree = J(root, LEGACY_DIR);
    const pjPath = nodePath.join(tree, "package.json");
    const lockPath = nodePath.join(tree, "package-lock.json");
    const pj = readJson(fs, pjPath) ?? {};
    pj.dependencies = { ...(pj.dependencies ?? {}), ...specs };
    const oldLock = readJson(fs, nodePath.join(J(root, SAVED), "mcp-servers.package-lock.json"));
    const { lock, added, conflicts } = bridgeLock(readJson(fs, lockPath), oldLock, specs);
    writeJson(fs, pjPath, pj);
    if (oldLock) writeJson(fs, lockPath, lock);
    j.bridge = { pkgs: Object.keys(specs), added, conflicts, at: new Date().toISOString() };
    save(fs, root, j, "bridge");
    return { bridged: Object.keys(specs), conflicts };
  });
}

function finishLocked({ root, fs, npm, j }) {
  const cls = classifyMcpEntries(readJson(fs, J(root, ".mcp.json")));
  const waiting = [];
  const customized = [];
  const retained = [];
  for (const [server, c] of Object.entries(cls)) {
    if (c.kind === "absent") continue;
    if (c.kind === "customized") {
      customized.push(server);
      if (c.usesLegacyTree) retained.push(c.pkg);
    } else if (c.kind === "legacy")
      waiting.push(
        `${server}: the active .mcp.json still launches it from ${LEGACY_DIR} — adopt .mcp.json.harness-new`,
      );
    else {
      const rec = readLaunch(root, c.pkg, { fs });
      // Any non-legacy start counts: a tool a global install satisfies starts from there.
      if (!rec || rec.from === "legacy" || !(Date.parse(rec.at) >= Date.parse(j.seededAt)))
        waiting.push(
          `${server}: no start from ${EXTERNAL_DIR} recorded since the migration — restart Claude Code`,
        );
    }
  }
  j.customized = customized;
  if (waiting.length) {
    writeJson(fs, J(root, JOURNAL), Object.assign(j, { waiting }));
    return { ok: false, waiting, customized, journal: j };
  }
  const tree = J(root, LEGACY_DIR);
  const drop = (j.bridge?.pkgs ?? Object.keys(j.snapshot)).filter((p) => !retained.includes(p));
  save(fs, root, j, "finish", "running");
  const pjPath = nodePath.join(tree, "package.json");
  const pj = readJson(fs, pjPath);
  if (pj?.dependencies) {
    for (const p of drop) delete pj.dependencies[p];
    writeJson(fs, pjPath, pj);
  }
  const lockPath = nodePath.join(tree, "package-lock.json");
  const lock = readJson(fs, lockPath);
  if (lock) writeJson(fs, lockPath, unbridgeLock(lock, j.bridge?.added, drop, retained).lock);
  const pr = fs.existsSync(nodePath.join(tree, "node_modules"))
    ? npm(["prune", "--no-audit", "--no-fund"], { cwd: tree })
    : { ok: true };
  delete j.waiting;
  Object.assign(j, {
    state: "finished",
    finishedAt: new Date().toISOString(),
    retained,
    pruned: !!pr?.ok,
    ...(pr?.ok
      ? {}
      : {
          pruneNote: `npm prune in ${LEGACY_DIR} failed; the old copies are inert, delete them when convenient`,
        }),
  });
  save(fs, root, j, "finish");
  return { ok: true, customized, retained, journal: j };
}

/** `tool-currency.mjs migrate --finish`: finish when adoption + a launcher start are recorded. */
export function finish({ root, fs = nodeFs, npm = runNpm } = {}) {
  return locked(root, fs, () => {
    const j = readJournal(root, fs);
    if (!j) return { ok: false, reason: "no migration journal: nothing to finish" };
    if (j.state === "finished") return { ok: true, noop: true, journal: j };
    if (j.state !== "validated")
      return {
        ok: false,
        reason: `migration is ${j.state}${j.pendingReason ? `: ${j.pendingReason}` : ""}`,
      };
    return finishLocked({ root, fs, npm, j });
  });
}

/** `tool-currency.mjs migrate`: resume an unfinished migration, then try to finish. */
export const resume = (opts) => beforeCopy(opts);
