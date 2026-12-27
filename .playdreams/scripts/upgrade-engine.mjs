// Backs /upgrade-engine [version] [--report] [--downgrade] [--fix-record] [--project <dir>]: VERIFY a Godot version in this project, then promote
// it. It refuses a version below the floor, one the active binary (.env GODOT_BIN) is not, and one
// below any per-project pin unless --downgrade is given. It runs import → boot smoke → GUT FIRST and
// only on a full pass reconciles the per-project pins (all-or-none; lowering them only with
// --downgrade) and records .playdreams/var/state/engine-verified.json, which clears the "untested"
// label for THIS project. A failed check writes nothing. It never edits a harness file. The manual
// checklist (binary, templates, restart) stays: a script cannot install those.
// --fix-record is the one path without checks: the game's file and the binary already agree, only the
// harness's record is wrong (lib/engine-record.mjs). --accept-failing <test> (repeatable): failing tests
// the user accepted by name; the names are recorded with the verification (lib/gut-accept.mjs).
// --report only reads files and says what to look at before the move (lib/upgrade-report.mjs).
import "./lib/script-run.mjs";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { checkTargetTemplates, reconcileVersionStores } from "./engine-reconcile.mjs";
import { binProblem, parseGodotVersion, resolveEngineVersion } from "./engine-version.mjs";
import { fixRecord as correctRecord, wrongRecord } from "./lib/engine-record.mjs";
import { classifyVersion, invalidVersionMessage, recordVerified } from "./lib/engine-version.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import { resolveGameRoot } from "./lib/game-dir-config.mjs";
import { failureReport, judgeSuite } from "./lib/gut-accept.mjs";
import { PLAYER_CHECKLIST } from "./lib/upgrade-checklist.mjs";
import { upgradeReport } from "./lib/upgrade-report.mjs";
import { upgradeRoot } from "./lib/upgrade-root.mjs";

// A user-supplied version is a bare "4.7" or "4.7.1" — no status suffix. Default it to the ".stable" release (the export-templates dir name). Fall back to the full parser for a
// fully-qualified string ("4.6.2.stable").
export function coerceVersion(version) {
  const bare = String(version ?? "")
    .trim()
    .match(/^(\d+)\.(\d+)(?:\.(\d+))?$/);
  if (bare) {
    const majorMinor = `${bare[1]}.${bare[2]}`;
    const patch = Number(bare[3]) ? bare[3] : null; // Godot calls 4.7.0 just "4.7"
    const full = `${majorMinor}${patch ? `.${patch}` : ""}.stable`;
    return { majorMinor, patch, status: "stable", full };
  }
  return parseGodotVersion(version);
}

// The checks a version must pass in this project, in order. `needsSuite` runs only with a GUT suite.
export const GODOT_CHECKS = Object.freeze([
  { id: "import", args: [".playdreams/scripts/godot-import.mjs"] },
  { id: "smoke", args: [".playdreams/scripts/run-smoke.mjs"] },
  { id: "gut", args: [".playdreams/scripts/run-smoke.mjs", "--record-tests"], needsSuite: true },
]);
const NO_SUITE = "no GUT suite (tests/ + addons/gut/)";

// A check's JSON verdict as lines a person can read: why, the engine errors, the end of the output.
function readable({ status, note, reason, errors, output, tail }) {
  const end = String(output ?? tail ?? "")
    .trimEnd()
    .split(/\r?\n/)
    .slice(-8);
  const why = [status && `status: ${status}`, note ?? reason, ...(errors ?? []).slice(0, 8)];
  return [...why, ...end].filter(Boolean).join("\n");
}

// A suite's output can be many MB (the 1 MB default would kill the check): it comes back whole in
// `result` (the check's one JSON line), and only a short tail is ever printed.
export function defaultRunCheck(root, args) {
  const env = { ...process.env, CLAUDE_PROJECT_DIR: root };
  const o = { cwd: root, env, encoding: "utf8", maxBuffer: 512 * 1024 * 1024 };
  const r = spawnSync(process.execPath, args, o);
  let result = null;
  try {
    result = JSON.parse(r.stdout);
  } catch {
    /* no JSON verdict: the tail says what happened */
  }
  const said = result ? readable(result) : (r.stdout ?? "");
  const out = `${r.stderr ?? ""}${said}${r.error ? `\n${r.error.message}` : ""}`;
  const tail = out.trimEnd().split(/\r?\n/).slice(-20).join("\n").slice(-4000);
  return { ok: r.status === 0, tail, result };
}

// A time limit is not a failure of the game: the check, or the import before it, was cut off.
const cutOff = (result) => result?.status === "timeout" || result?.import?.status === "timeout";
/** What a passed check still warned about, shortened. */
const warned = (result) =>
  Array.isArray(result?.warnings) ? result.warnings.slice(0, 4).join("; ").slice(0, 800) : "";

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
  out.push(
    `  4. Play the game and check it on ${majorMinor}: the checks above do not see everything.`,
  );
  return out.join("\n");
}

const FLAGS =
  "--project <dir>, --report, --downgrade, --fix-record, --accept-failing <test>, --accept-errors";
// argv → { version, downgrade, and fixRecord / acceptFailing / acceptErrors when given }.
export function parseArgs(argv) {
  const out = { version: undefined, downgrade: false };
  const bad = (m) => new Error(`[upgrade-engine] ${m}`);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--downgrade") out.downgrade = true;
    else if (a === "--fix-record") out.fixRecord = true;
    else if (a === "--accept-errors") out.acceptErrors = true;
    else if (a === "--report") out.report = true;
    else if (a === "--project") {
      out.project = argv[++i];
      if (!out.project || out.project.startsWith("--")) throw bad("--project needs a folder");
    } else if (a === "--accept-failing") {
      const name = argv[++i];
      if (!name || name.startsWith("--")) throw bad("--accept-failing needs a test name");
      out.acceptFailing = [...(out.acceptFailing ?? []), name];
    } else if (a.startsWith("--")) throw bad(`unknown flag "${a}" (known: ${FLAGS})`);
    else out.version ??= a;
  }
  if (out.fixRecord && out.version)
    throw bad("--fix-record takes no version: it uses the one the game's files are on");
  if (out.report && !out.version)
    throw bad("--report needs a version: /upgrade-engine 4.8 --report");
  return out;
}

export function runUpgrade({
  root = ".",
  version,
  downgrade = false,
  fixRecord = false,
  acceptFailing = [],
  acceptErrors = false,
  active = () => resolveEngineVersion({ root }),
  problem = () => binProblem({ root }),
  runCheck = defaultRunCheck,
  now,
} = {}) {
  const stop = (m) => ({ ok: false, verified: [], message: `[upgrade-engine] ${m}` });
  if (fixRecord) {
    const installed = active()?.majorMinor;
    if (!installed) return stop(problem() ?? "no Godot program found");
    const r = correctRecord({ root, installed });
    return { ok: r.ok, verified: [], message: `[upgrade-engine] ${r.message}` };
  }
  let bin = version ? undefined : active();
  const target = version ? coerceVersion(version) : bin;
  if (!target)
    return stop(
      `could not resolve a target version — pass the version you will use (/upgrade-engine <version>) or set GODOT_BIN in .env. ${(version ? null : problem()) ?? ""}`.trim(),
    );
  const { majorMinor } = target;
  const cls = classifyVersion("godot", majorMinor, { root });
  if (cls === "invalid" || cls === "below-floor")
    return stop(invalidVersionMessage("godot", majorMinor));
  if (bin === undefined) bin = active();
  if (!bin) return stop(`the Godot program was not found: ${problem() ?? "check GODOT_BIN"}`);
  const patchOff = version && target.patch && target.patch !== bin.patch;
  if (bin.majorMinor !== majorMinor || patchOff) {
    const is = patchOff ? bin.full.replace(/\.stable$/, "") : bin.majorMinor;
    return stop(
      `the active Godot binary is ${is} — point .env GODOT_BIN at a ${patchOff ? version : majorMinor} build first, then rerun /upgrade-engine ${patchOff ? version : majorMinor}.`,
    );
  }
  const { full } = bin; // the program's own version, patch included: that names its templates dir
  // Preflight the stores WITHOUT writing: a lower target needs the explicit --downgrade, and a store
  // that cannot be read stops here — before any check runs.
  const pre = reconcileVersionStores({ root, majorMinor, allowDowngrade: downgrade, dryRun: true });
  if (pre.refused || pre.failed) return stop(pre.refused || pre.failed);
  if (pre.older && wrongRecord({ root, installed: majorMinor }))
    return stop(
      `the game's files are on ${majorMinor} already; only the harness's record says ${pre.older.project}. Correct the record without any checks: /upgrade-engine --fix-record.`,
    );
  if (pre.older)
    return stop(
      `${majorMinor} is older than the project (${pre.older.project}) — a downgrade is deliberate: rerun /upgrade-engine ${majorMinor} --downgrade.`,
    );
  const t = checkTargetTemplates({ full });
  const suite = hasSuite(root);
  const verification = [];
  const verified = [];
  let failed = null;
  let accepted = null;
  const command = `/upgrade-engine ${majorMinor}${downgrade ? " --downgrade" : ""}`;
  for (const c of GODOT_CHECKS) {
    if (failed) verification.push({ id: c.id, status: "not run", note: "" });
    else if (c.needsSuite && !suite)
      verification.push({ id: c.id, status: "skipped", note: NO_SUITE });
    else {
      const r = runCheck(root, [...c.args, ...(bin.bin ? ["--godot-bin", bin.bin] : [])]);
      const j =
        c.id === "gut" && !r.ok && !cutOff(r.result)
          ? judgeSuite(r.result, { accept: acceptFailing, acceptErrors })
          : null;
      if (j?.ok) {
        accepted = { tests: j.tests.map((t) => t.id), errors: j.errors };
        const n = accepted.tests.length;
        verified.push(c.id);
        verification.push({
          id: c.id,
          status: `pass, with ${n} failure${n > 1 ? "s" : ""} the user accepted`,
          note: accepted.tests.join(", "),
        });
      } else if (r.ok) {
        verified.push(c.id);
        verification.push({ id: c.id, status: "pass", note: warned(r.result) });
      } else {
        const total = r.result?.collected?.tests;
        const how = cutOff(r.result) ? "did not finish" : "failed";
        failed = { id: c.id, how, tail: j ? failureReport(j, { total, command }) : (r.tail ?? "") };
        verification.push({ id: c.id, status: how === "failed" ? "fail" : how, note: "" });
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
  const extra = accepted ? { accepted } : {};
  if (!failed) recordVerified(root, "godot", majorMinor, verified, { extra, ...(now && { now }) });
  const plan = planUpgrade({
    majorMinor,
    full,
    reconciled: failed ? null : rec.changed,
    templatesOk: t.ok,
    templatesDir: t.dir,
    verification,
  });
  const recordOnly = failed && wrongRecord({ root, installed: majorMinor });
  const hint = recordOnly
    ? `\nThe game's files are on ${majorMinor} already, only the record says ${recordOnly.record}: /upgrade-engine --fix-record corrects it without checks.`
    : "";
  const head = failed
    ? `[upgrade-engine] ${majorMinor} stays untested: the ${failed.id} check ${failed.how}.\n${failed.tail}${hint}`
    : `[upgrade-engine] ${majorMinor} verified in this project (${verified.join(", ")}) — recorded in engine-verified.json.`;
  const message = `${head}\n${plan}${failed ? "" : `\n\n${PLAYER_CHECKLIST}`}`;
  return { ok: !failed, verified: failed ? [] : verified, message };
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
  const { project, ...rest } = args;
  const at = upgradeRoot({ cwd: process.cwd(), session: process.env.CLAUDE_PROJECT_DIR, project });
  if (at.stop) {
    console.log(`[upgrade-engine] ${at.stop}`);
    process.exit(2);
  }
  const { root } = at;
  process.chdir(root); // a relative GODOT_BIN means the same here and in the checks
  const game = resolveGameRoot(root);
  console.log(`[upgrade-engine] project: ${root}\n  game folder: ${game}`);
  if (rest.report) {
    const r = upgradeReport({ root, game, version: rest.version });
    console.log(r.message);
    process.exit(r.ok ? 0 : 2);
  }
  const godot = resolveEngineVersion({ root });
  console.log(`  Godot: ${godot ? `${godot.full} (${godot.bin})` : "not found"}`);
  const r = runUpgrade({ root, active: () => godot, ...rest });
  console.log(r.message);
  process.exit(r.ok ? 0 : 2);
}
