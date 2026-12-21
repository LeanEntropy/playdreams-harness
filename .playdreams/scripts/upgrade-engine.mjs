// Backs /upgrade-engine [version] [--downgrade]: VERIFY a Godot version in this project, then promote
// it. It refuses a version below the floor, one the active binary (.env GODOT_BIN) is not, and one
// below any per-project pin unless --downgrade is given. It runs import → boot smoke → GUT FIRST and
// only on a full pass reconciles the per-project pins (all-or-none; lowering them only with
// --downgrade) and records .playdreams/var/state/engine-verified.json, which clears the "untested"
// label for THIS project. A failed check writes nothing. It never edits a harness file. The manual
// checklist (binary, templates, restart) stays: a script cannot install those.
import "./lib/script-run.mjs";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { checkTargetTemplates, reconcileVersionStores } from "./engine-reconcile.mjs";
import { parseGodotVersion, resolveEngineVersion } from "./engine-version.mjs";
import { classifyVersion, invalidVersionMessage, recordVerified } from "./lib/engine-version.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import { resolveGameRoot } from "./lib/game-dir-config.mjs";

// A user-supplied version is a bare "major.minor" ("4.7") — no status suffix. Default it to the
// initial ".stable" release (the export-templates dir name). Fall back to the full parser for a
// fully-qualified string ("4.6.2.stable").
export function coerceVersion(version) {
  const bare = String(version ?? "")
    .trim()
    .match(/^(\d+)\.(\d+)$/);
  if (bare)
    return {
      majorMinor: `${bare[1]}.${bare[2]}`,
      patch: null,
      status: "stable",
      full: `${bare[1]}.${bare[2]}.stable`,
    };
  return parseGodotVersion(version);
}

// The checks a version must pass in this project, in order. `needsSuite` runs only with a GUT suite.
export const GODOT_CHECKS = Object.freeze([
  { id: "import", args: [".playdreams/scripts/godot-import.mjs"] },
  { id: "smoke", args: [".playdreams/scripts/run-smoke.mjs"] },
  { id: "gut", args: [".playdreams/scripts/run-smoke.mjs", "--record-tests"], needsSuite: true },
]);
const NO_SUITE = "no GUT suite (tests/ + addons/gut/)";

function defaultRunCheck(root, args) {
  const r = spawnSync(process.execPath, args, { cwd: root, encoding: "utf8" });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? `\n${r.error.message}` : ""}`;
  return { ok: r.status === 0, tail: out.trimEnd().split(/\r?\n/).slice(-20).join("\n") };
}

const hasSuite = (root) => {
  const game = resolveGameRoot(root);
  return existsSync(join(game, "tests")) && existsSync(join(game, "addons", "gut"));
};

export function planUpgrade({
  majorMinor,
  full,
  reconciled,
  templatesOk,
  templatesDir,
  verification = [],
}) {
  const out = [`[upgrade-engine] target ${majorMinor} (templates dir: ${full})`];
  out.push(
    reconciled === null
      ? "  per-project pins left unchanged (verification did not pass)"
      : reconciled.length
        ? `  reconciled: ${reconciled.join(", ")}`
        : "  per-project pins already aligned",
  );
  if (verification.length) {
    out.push("  verification:");
    for (const v of verification)
      out.push(`    ${v.id}: ${v.status}${v.note ? ` — ${v.note}` : ""}`);
  }
  out.push("", "Manual steps the harness cannot do for you:");
  out.push(
    `  1. Install the Godot ${majorMinor} binary and point .env GODOT_BIN at it (and \`setx GODOT_BIN\` so the MCP sees it).`,
  );
  out.push(
    `  2. Install the ${full} export templates${templatesOk ? " — FOUND [V]" : ` — MISSING (expected under ${templatesDir ?? "(unresolved)"}/${full}).`}`,
  );
  out.push("  3. Restart Claude Code (the bundled MCP reloads GODOT_BIN only on restart).");
  return out.join("\n");
}

// argv → { version, downgrade }. A version is the one positional; --downgrade is the only flag.
export function parseArgs(argv) {
  const out = { version: undefined, downgrade: false };
  for (const a of argv) {
    if (a === "--downgrade") out.downgrade = true;
    else if (a.startsWith("--"))
      throw new Error(`[upgrade-engine] unknown flag "${a}" (only --downgrade)`);
    else out.version ??= a;
  }
  return out;
}

export function runUpgrade({
  root = ".",
  version,
  downgrade = false,
  active = () => resolveEngineVersion({ root }),
  runCheck = defaultRunCheck,
  now,
} = {}) {
  let bin = version ? undefined : active();
  const target = version ? coerceVersion(version) : bin;
  if (!target)
    return {
      ok: false,
      verified: [],
      message:
        "[upgrade-engine] could not resolve a target version — pass the version you will use (/upgrade-engine <version>) or set GODOT_BIN in .env.",
    };
  const { majorMinor, full } = target;
  const cls = classifyVersion("godot", majorMinor, { root });
  if (cls === "invalid" || cls === "below-floor")
    return {
      ok: false,
      verified: [],
      message: `[upgrade-engine] ${invalidVersionMessage("godot", majorMinor)}`,
    };
  if (bin === undefined) bin = active();
  if (bin?.majorMinor !== majorMinor)
    return {
      ok: false,
      verified: [],
      message: `[upgrade-engine] the active Godot binary is ${bin?.majorMinor ?? "not found"} — point .env GODOT_BIN at a ${majorMinor} build first, then rerun /upgrade-engine ${majorMinor}.`,
    };
  // Preflight the stores WITHOUT writing: a lower target needs the explicit --downgrade, and a store
  // that cannot be read stops here — before any check runs.
  const pre = reconcileVersionStores({ root, majorMinor, allowDowngrade: downgrade, dryRun: true });
  const stop = (m) => ({ ok: false, verified: [], message: `[upgrade-engine] ${m}` });
  if (pre.refused || pre.failed) return stop(pre.refused || pre.failed);
  if (pre.older)
    return stop(
      `${majorMinor} is older than the project (${pre.older.project}) — a downgrade is deliberate: rerun /upgrade-engine ${majorMinor} --downgrade.`,
    );
  const t = checkTargetTemplates({ full });
  const suite = hasSuite(root);
  const verification = [];
  const verified = [];
  let failed = null;
  for (const c of GODOT_CHECKS) {
    if (failed) verification.push({ id: c.id, status: "not run", note: "" });
    else if (c.needsSuite && !suite)
      verification.push({ id: c.id, status: "skipped", note: NO_SUITE });
    else {
      const r = runCheck(root, c.args);
      if (r.ok) {
        verified.push(c.id);
        verification.push({ id: c.id, status: "pass", note: "" });
      } else {
        failed = { id: c.id, tail: r.tail ?? "" };
        verification.push({ id: c.id, status: "fail", note: "" });
      }
    }
  }
  // Verify first, write after: the stores move only once every check has passed.
  const rec = failed
    ? { changed: [] }
    : reconcileVersionStores({ root, majorMinor, allowDowngrade: downgrade });
  if (rec.refused || rec.failed || rec.older)
    return stop(
      `checks passed but the stores were not written: ${rec.refused || rec.failed || "a store moved ahead meanwhile"}`,
    );
  if (!failed) recordVerified(root, "godot", majorMinor, verified, now ? { now } : {});
  const plan = planUpgrade({
    majorMinor,
    full,
    reconciled: failed ? null : rec.changed,
    templatesOk: t.ok,
    templatesDir: t.dir,
    verification,
  });
  const head = failed
    ? `[upgrade-engine] ${majorMinor} stays untested: the ${failed.id} check failed.\n${failed.tail}`
    : `[upgrade-engine] ${majorMinor} verified in this project (${verified.join(", ")}) — recorded in engine-verified.json.`;
  return { ok: !failed, verified: failed ? [] : verified, message: `${head}\n${plan}` };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
  const r = runUpgrade({ root: process.env.CLAUDE_PROJECT_DIR || process.cwd(), ...args });
  console.log(r.message);
  process.exit(r.ok ? 0 : 2);
}
