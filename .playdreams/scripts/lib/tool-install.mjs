// tool-install — `tool-currency.mjs install`: give the project every npm-installed tool it needs
// WITHOUT holding it on old versions and without touching what the user already has.
//   1. resolve first   an existing install (local, the old mcp-servers copy, global, PATH) is used
//                      as-is: never reinstalled over, never duplicated, never updated
//   2. stage           a COPY of the active tree as it is on disk (found tools keep their exact
//                      contents and versions); tools no longer needed or satisfied elsewhere PRUNED
//   3. restore         recorded tools nothing provides: their exact recorded version + integrity,
//                      each installed alone (--ignore-scripts, check, rebuild only it; never npm ci)
//   4. new             the newest stable version past the release age, pinned to the registry
//                      integrity (offline: the tool-latest cache) — min/knownBad never filter it
//   5. probe once      a REPORT only: nothing is ever uninstalled or retried for a failed check —
//                      it prints what it saw (protocol, exit, timeout, a missing tool)
//   6. activate        once, atomically, only when the staged tree changed something; then record
//                      `.playdreams/mcp-external/resolved.json` (written only when it changes)
// Under the update lock; refused in the harness dev repo without --allow-dev-repo.
import { randomBytes } from "node:crypto";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { isDevRepo } from "../../hooks/session-repo-checks.mjs";
import { TOOLS } from "../tool-registry.mjs";
import { activeTree, pkgDir, resolve } from "./local-pkg.mjs";
import { EXTERNAL_PKGS, readJson, runNpm, writeJson } from "./mcp-external.mjs";
import { rebaseSpec } from "./mcp-external-snapshot.mjs";
import {
  candidates,
  classify,
  neededTools,
  pickNew,
  readRecord,
  unityPair,
  writeRecord,
} from "./tool-install-pick.mjs";
import { addPkg, copyActive, prunePkg } from "./tool-install-stage.mjs";
import { releaseTarball } from "./tool-release.mjs";
import { activate, base, cliSurface, discard, pruneTrees, relOf, treeRel } from "./tool-tree.mjs";
import { withLockAsync } from "./tool-txn.mjs";

export const DEV_REPO_FLAG = "--allow-dev-repo";

/** The shipped (versionless) manifest, written only when the project has no tree at all. */
function bootstrap(root, fs) {
  const p = nodePath.join(activeTree(root, { fs }), "package.json");
  if (fs.existsSync(p)) return;
  writeJson(fs, p, {
    name: "playdreams-mcp-external",
    private: true,
    description: "PROJECT-OWNED external MCP servers and CLIs.",
    dependencies: {},
  });
}

async function defaultProbe(root, id, tree) {
  const { probeTool } = await import("../mcp-probe.mjs");
  return probeTool(root, id, { tree });
}

// One-shot probe REPORT → a line. Informational only: the harness's own protocol list or surface
// knowledge never removes a tool (a newer server may speak a protocol this client does not know).
async function probeOnce(root, id, tree, version, { probe, cliRun, fs }) {
  const t = TOOLS[id];
  if (t.class === "npm-cli") {
    const entry = resolve(t.pkg, t.bin, { tree, fs })?.entry;
    const c = entry
      ? cliSurface(entry, t, version, cliRun ? { run: cliRun } : {})
      : { ok: false, failedCheck: "cli:version", reason: "no entry" };
    return { line: c.ok ? "cli surface ok" : `warning: ${c.failedCheck} — ${c.reason}` };
  }
  const v = await (probe ?? defaultProbe)(root, id, tree);
  if (v.status === "pass" || v.ok) return { line: "probe ok" };
  if (v.status === "unverifiable") return { line: `unprobed: ${v.reason}` };
  const seen = v.protocolVersion ? ` (server protocol ${v.protocolVersion})` : "";
  return { line: `warning: ${v.failedCheck ?? "probe"} — ${v.reason ?? "no answer"}${seen}` };
}

/** `tool-currency.mjs install [--offline] [--dry-run]`. Returns the exit code (0, 1, or 2). */
export async function installCommand(root, opts = {}) {
  const { args = [], print = console.log } = opts;
  if (isDevRepo(root) && !args.includes(DEV_REPO_FLAG)) {
    print(
      `[tools] install refused: this is the harness dev repo, whose .playdreams/mcp-external/ ships to every project. Pass ${DEV_REPO_FLAG} to install this checkout's own tools (they never ship).`,
    );
    return 1;
  }
  const r = await withLockAsync(root, "tool-currency-install", () => runInstall(root, opts));
  if (r?.locked) {
    print(`[tools] another tool update holds the update lock (${r.locked?.holder ?? "?"}).`);
    return 1;
  }
  return r;
}

async function runInstall(root, opts) {
  const { args = [], print = console.log, now = Date.now(), env = process.env } = opts;
  const { fs = nodeFs, npm = runNpm, fetchFn, specFor } = opts;
  const offline = args.includes("--offline");
  const npmX = offline ? (a, o) => npm([...a, "--offline"], o) : npm;
  const ids = neededTools(root, { fs });
  const b = classify(root, ids, { env, fs });
  const lines = [];
  const notInstalled = new Map(); // id → reason
  const done = new Map(); // id → { version, integrity, how }
  const neededPkgs = new Set(ids.map((id) => TOOLS[id].pkg));
  const activePj = readJson(fs, nodePath.join(activeTree(root, { fs }), "package.json")) ?? {};
  const declared = Object.keys(activePj.dependencies ?? {}).filter((p) =>
    EXTERNAL_PKGS.includes(p),
  );
  const elsewhere = new Map(
    b.found
      .filter((f) => f.from === "global" || f.from === "path") // only these replace mcp-external
      .map((f) => [TOOLS[f.id].pkg, f]),
  );
  const prune = declared
    .filter((p) => !neededPkgs.has(p) || elsewhere.has(p))
    .map((p) => ({
      pkg: p,
      why: neededPkgs.has(p) ? `satisfied by ${elsewhere.get(p).from}` : "not needed",
    }));
  const pair = unityPair(root, { fs }); // D4: an info line on a plugin/CLI major mismatch, never a cap
  for (const f of b.found) {
    lines.push(`${f.id}: found ${f.from} ${f.version ?? "(version unknown)"}`);
    const info = pair.info(f);
    if (info) lines.push(`info: ${info}`);
  }
  for (const r of b.rejected) lines.push(r);
  const dry = args.includes("--dry-run");
  // A broken or unsafe install is never used as found (lib/tool-health.mjs): it is repaired.
  for (const r of b.repair)
    lines.push(`${r.reasons.join("; ")} [${r.from}] — ${dry ? "would repair" : "repairing"}`);

  if (dry) {
    for (const r of b.restore) lines.push(`${r.id}: would restore ${r.version}`);
    for (const n of b.new)
      lines.push(`${n.id}: would install the newest version past the release age`);
    for (const p of prune) lines.push(`would prune ${p.pkg}: ${p.why}`);
    for (const l of lines) print(`[tools] ${l}`);
    return 0;
  }

  // Pins first (fetch only), so nothing is staged for a tool that cannot be pinned.
  const picks = [];
  for (const n of b.new) {
    const c = await candidates(root, n.id, { fetchFn, offline, fs });
    if (c.error) {
      notInstalled.set(
        n.id,
        c.offline
          ? "offline and nothing cached. The harness works without it; run tool-currency.mjs install when online."
          : c.error,
      );
      continue;
    }
    const p = await pickNew(root, n.id, c, { now, fs });
    if (p.error) notInstalled.set(n.id, p.error);
    else picks.push({ id: n.id, ...p });
  }
  const restore = [];
  for (const r of b.restore) {
    if (r.integrity) restore.push(r);
    else {
      const c = await candidates(root, r.id, { fetchFn, offline, fs });
      const pin = c.error
        ? null
        : await Promise.resolve(r.version)
            .then(c.pin)
            .catch(() => null);
      if (pin?.integrity) restore.push({ ...r, integrity: pin.integrity });
      else
        notInstalled.set(
          r.id,
          `${r.version}: the record is version-only and no integrity is ${c.error ? "cached (offline)" : "published"} to verify it against`,
        );
    }
  }

  if (restore.length || picks.length || prune.length) {
    bootstrap(root, fs);
    // Random suffix: a staged tree must never reuse (and so wipe) the active one.
    const id = `install-${new Date(now).toISOString().replace(/\D/g, "").slice(0, 14)}-${randomBytes(4).toString("hex")}`;
    const staged = copyActive(root, id, { fs });
    const ok = await stageAndInstall(root, staged, {
      restore,
      picks,
      prune,
      repair: b.repair,
      notInstalled,
      done,
      npmX,
      fs,
      specFor,
      opts,
    });
    if (ok && (done.size || prune.length)) {
      activate(root, treeRel(id), { previous: staged.prevRel, by: "install" }, { fs });
      pruneTrees(root, [treeRel(id), staged.prevRel], { fs });
      for (const p of prune) lines.push(`pruned ${p.pkg}: ${p.why}`);
      lines.push(
        `activated ${relOf(root, nodePath.join(base(root), treeRel(id)))} (restart Claude Code for running servers)`,
      );
    } else discard(fs, staged.tree);
  }

  const prev = readRecord(root, fs);
  const next = {};
  for (const id of ids) {
    const f = b.found.find((x) => x.id === id);
    const d = done.get(id);
    if (f)
      next[id] = {
        from: f.from,
        version: f.version ?? null,
        // No integrity readable: the record is version-only — restoring it elsewhere needs the
        // registry (or a tool-latest cache entry) to pin the integrity before anything installs.
        ...(f.integrity ? { integrity: f.integrity } : { record: "version-only" }),
      };
    else if (d) next[id] = { from: "local", version: d.version, integrity: d.integrity };
    else if (prev[id]) next[id] = prev[id];
  }
  writeRecord(root, next, fs);
  for (const [tid, d] of done) {
    lines.push(`${tid}: ${d.how} ${d.version}${d.note ? ` — ${d.note}` : ""}`);
    const info = pair.info({ id: tid, version: d.version });
    if (info) lines.push(`info: ${info}`);
  }
  for (const [tid, why] of notInstalled) lines.push(`${tid}: not installed — ${why}`);
  for (const l of lines) print(`[tools] ${l}`);
  return notInstalled.size ? 2 : 0;
}

// Prune + restore + new + probe in the staged copy (lib/tool-install-stage.mjs). Found installs are
// never touched: they were copied as they are. Each addition is installed and rebuilt on its own.
async function stageAndInstall(root, staged, ctx) {
  const { restore, picks, prune, repair, notInstalled, done, npmX, fs, specFor, opts } = ctx;
  for (const p of prune) prunePkg(staged.tree, p.pkg, { fs });
  // The staged copy drops a broken or unsafe local package before its replacement is added.
  for (const r of repair)
    if (r.from === "local") fs.rmSync(pkgDir(staged.tree, r.pkg), { recursive: true, force: true });
  const prevPj = readJson(fs, nodePath.join(staged.prev, "package.json")) ?? {};
  const prevLock = readJson(fs, nodePath.join(staged.prev, "package-lock.json"));
  const work = `${staged.tree}.work`; // addPkg's scratch dirs sit at this depth
  for (const r of restore) {
    const t = TOOLS[r.id];
    const declared = prevPj.dependencies?.[t.pkg];
    const spec = declared
      ? rebaseSpec(declared, staged.prev, work)
      : (specFor?.({ pkg: t.pkg, version: r.version }) ??
        releaseTarball(t, r.version) ??
        r.version);
    const a = addPkg(
      staged.tree,
      { pkg: t.pkg, bin: t.bin, spec, want: r, lock: prevLock, extra: t.extraDeps },
      { npm: npmX, fs },
    );
    if (a.ok) done.set(r.id, { version: r.version, integrity: r.integrity, how: "restored" });
    else notInstalled.set(r.id, a.reason);
  }
  for (const p of picks) {
    const t = TOOLS[p.id];
    const spec =
      specFor?.({ pkg: t.pkg, version: p.version }) ?? releaseTarball(t, p.version) ?? p.version;
    const want = { pkg: t.pkg, bin: t.bin, spec, want: p, extra: t.extraDeps };
    const a = addPkg(staged.tree, want, { npm: npmX, fs });
    if (!a.ok) {
      notInstalled.set(p.id, a.reason);
      continue;
    }
    done.set(p.id, {
      version: p.version,
      integrity: p.integrity,
      how: "installed",
      note: p.info.join("; ") || null,
    });
  }
  for (const [id, d] of done) {
    const r = await probeOnce(root, id, staged.tree, d.version, {
      probe: opts.probe,
      cliRun: opts.cliRun,
      fs,
    });
    d.note = [d.note, r.line].filter(Boolean).join("; ");
  }
  return true;
}
