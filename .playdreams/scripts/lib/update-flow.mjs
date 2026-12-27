// The update from one command: try it on a copy of the project, ask the user about real conflicts, then
// write everything at once. Started by lib/update-bridge.mjs from the NEW release's verified copy, so the
// updater that is installed in the project only fetches and checks the release.
//   node <verified copy>/.playdreams/scripts/lib/update-flow.mjs --stage <verified copy> [updater flags]
import "./script-run.mjs";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { recover, resultLines, sweep } from "../../hooks/update-recover.mjs";
import { isEntrypoint } from "../entrypoint.mjs";
import { reconcileEnv } from "../env-sync.mjs";
import { hashContent } from "../install-into.mjs";
import { execFileSync } from "./env-child.mjs";
import { externalBeforeCopy, migrationLines } from "./mcp-external-install.mjs";
import { compareCandidate, makeCandidate, stateOf, withoutTraces } from "./update-candidate.mjs";
import { evaluateCleanTree } from "./update-clean-tree.mjs";
import { UPDATE_LOCK } from "./update-lock.mjs";
import { publish } from "./update-publish.mjs";
import { answersByFile, parseAnswers, questionLines, saveQuestions } from "./update-questions.mjs";
import { stepNotices } from "./update-step-exit.mjs";
import { envKeyLine, readNotices } from "./update-summary.mjs";
import { runTests } from "./update-tests.mjs";
import { runTrial } from "./update-trial.mjs";

export const EXIT = Object.freeze({
  done: 0,
  questions: 10,
  refused: 11,
  failed: 12,
  restored: 13,
});
const VERSION_FILE = ".playdreams/harness-version.json";
const TOTAL = 5;
// The installer's own report speaks of files left beside yours, commands to run and a restart: none of
// that is true any more when the update lands as a whole.
const NOISE =
  /REVIEW|hand-resolved file|left for review|Source:|harness-new|Restart Claude|resolve-sidecars|reversible|Git cannot restore|→/;

export function quietLines(lines) {
  const out = [];
  let dropping = false;
  for (const l of lines) {
    if (/^\s/.test(l) && dropping) continue;
    dropping = NOISE.test(l) || !l.trim();
    if (!dropping) out.push(l);
  }
  return out;
}

function gitStatus(root) {
  const git = (...args) =>
    execFileSync("git", ["-c", "core.quotepath=off", ...args], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  try {
    git("rev-parse", "--is-inside-work-tree");
  } catch {
    return null; // no Git project
  }
  return git("status", "--porcelain");
}

function openFiles(root, porcelain, writes) {
  if (porcelain === null) return [];
  const planWrites = () => writes;
  return evaluateCleanTree({ porcelain, root, hash: hashContent, planWrites }).blocking;
}

const refusal = (blocking) => [
  `[update] STOPPED: nothing was changed. ${blocking.length} file(s) have changes that are not committed:`,
  ...blocking.slice(0, 40).map((b) => `    ${b.path} (${b.reason})`),
  "NEXT, Claude: tell the user which files these are and ask whether to commit them. After the commit, run the same command again.",
];

/** Reads the project's old key record and the new example, so that only names decide what is new. */
function envView(root, dir, oldVersion) {
  const at = (p) => nodePath.relative(root, String(p)).replaceAll("\\", "/");
  const readFileSync = (p, ...o) => {
    if (at(p) === VERSION_FILE && oldVersion !== null) return oldVersion;
    if (at(p) === ".env.example") return nodeFs.readFileSync(nodePath.join(dir, at(p)), ...o);
    return nodeFs.readFileSync(p, ...o);
  };
  return { ...nodeFs, readFileSync };
}

function readOr(root, rel, fallback) {
  try {
    return nodeFs.readFileSync(nodePath.join(root, rel), "utf8");
  } catch {
    return fallback;
  }
}

/** Every text the update wrote that names the copy's folder names the project's instead. */
function repoint(dir, root, changes) {
  const spell = (p) => [p, p.replaceAll("\\", "/"), JSON.stringify(p).slice(1, -1)];
  const from = spell(dir);
  const to = spell(root);
  for (const c of changes) {
    if (c.after === null) continue;
    const p = nodePath.join(dir, c.path);
    const data = nodeFs.readFileSync(p);
    if (!from.some((f) => data.includes(f))) continue;
    let text = data.toString("utf8");
    for (const k of [2, 1, 0]) text = text.replaceAll(from[k], () => to[k]);
    nodeFs.writeFileSync(p, text);
    c.after = stateOf(dir, c.path);
  }
}

function afterwards({ root, stage, env, log }) {
  try {
    const { appended } = reconcileEnv({ root, version: env.version, fsLike: env.fsLike });
    const line = envKeyLine(appended, readNotices({ sourceRoot: stage }).envKeys);
    if (line) log(line);
  } catch {
    log("[update] The new keys could not be added to .env. Compare it with .env.example.");
  }
  const external = externalBeforeCopy({ sourceRoot: stage, targetRoot: root });
  for (const l of migrationLines(external)) if (!NOISE.test(l)) log(l);
  try {
    const script = nodePath.join(root, ".playdreams/scripts/post-update.mjs");
    const args = [script, "--root", root, "--network-only", "--force"];
    const out = execFileSync(process.execPath, args, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      harnessChild: true,
    });
    for (const l of stepNotices(out)) log(l);
  } catch {
    log("[update] A step that needs the network did not finish. It runs again at the next start.");
  }
}

/** -> one of EXIT. */
export async function runFlow({ root, stage, argv = [], log = console.log, opts = {} }) {
  const dryRun = argv.includes("--dry-run");
  const flag = (k) => argv.find((a) => a.startsWith(`${k}=`))?.slice(k.length + 1) ?? after(k);
  const after = (k) => (argv.includes(k) ? (argv[argv.indexOf(k) + 1] ?? null) : null);
  const say = (lines) => {
    for (const l of lines) log(l);
  };
  let n = 0;
  const step = (text) => log(`[update] ${++n}/${TOTAL} ${text} ...`);

  say(resultLines(recover(root), "The last update was cut off, so it was taken back first"));
  sweep(root);
  const porcelain = gitStatus(root);
  if (porcelain === null)
    log(
      "[update] This project is not in Git: nobody can check for changes that are not saved elsewhere.",
    );
  const early = openFiles(root, porcelain, []);
  if (early.length && !dryRun) return say(refusal(early)), EXIT.refused;
  let answers;
  try {
    answers = answersByFile(root, parseAnswers(flag("--answers")));
  } catch (e) {
    return log(`[update] STOPPED: ${e.message}. Nothing was changed.`), EXIT.refused;
  }

  step("copying the project, to try the update there first");
  const copy = makeCandidate(root);
  try {
    const source = { sourceFlag: flag("--source"), ref: flag("--ref") };
    const allowUnsigned = argv.includes("--allow-unsigned");
    const t = await runTrial({
      root,
      dir: copy.dir,
      files: new Set(copy.files.keys()),
      stage,
      answers,
      opts: { ...opts, ...source, allowUnsigned },
      step,
      preview: dryRun,
      runTests: (dir, rels) =>
        rels.length ? withoutTraces(copy, root, () => runTests(dir, rels)) : new Map(),
    });
    if (!t.ok) {
      say(t.lines.slice(-20));
      return log("[update] STOPPED: nothing in the project was changed."), EXIT.failed;
    }
    if (t.upToDate) return say(t.lines), EXIT.done;

    // The key names: which are new, and the record of them, which goes with the update.
    const env = {
      version: t.version,
      fsLike: envView(root, copy.dir, readOr(root, VERSION_FILE, null)),
    };
    const keys = reconcileEnv({ root, ...env, dryRun: true });
    const record = JSON.parse(readOr(copy.dir, VERSION_FILE, "{}"));
    const text = `${JSON.stringify({ ...record, envKeysSeen: keys.seen, installedTests: t.tests }, null, 2)}\n`;
    nodeFs.writeFileSync(nodePath.join(copy.dir, VERSION_FILE), text);

    const changes = compareCandidate(copy).filter(
      (c) => !c.path.endsWith(".harness-new") || c.before,
    );
    repoint(copy.dir, root, changes);
    const blocking = openFiles(
      root,
      porcelain,
      changes.map((c) => c.path),
    );
    say([...quietLines(t.lines), ...t.told]);
    say(t.warnings.map((w) => `[update] WARNING: ${w}`));
    if (dryRun) {
      if (blocking.length)
        say(["[update] The real update would stop first:", ...refusal(blocking)]);
      if (t.groups.length)
        say(
          questionLines(
            t.groups.map((items, k) => ({ n: k + 1, items })),
            { preview: true },
          ),
        );
      if (keys.appended.length)
        log(
          `[update] ${keys.appended.length} new key(s) would be added to .env: ${keys.appended.join(", ")}`,
        );
      const v = `v${t.fromVersion ?? "?"} -> v${t.version}`;
      return (
        log(
          `[update] Preview of ${v}: ${changes.length} file(s) would change. Nothing was written.`,
        ),
        EXIT.done
      );
    }
    if (blocking.length) return say(refusal(blocking)), EXIT.refused;
    if (t.groups.length)
      return say(questionLines(saveQuestions(root, copy.dir, t.groups))), EXIT.questions;

    step(`writing ${changes.length} changed file(s) into the project`);
    const done = publish({ root, dir: copy.dir, changes, from: t.fromVersion, to: t.version });
    if (done.moved) {
      const moved = done.moved.map((path) => ({ path, reason: "changed while the update ran" }));
      return say(refusal(moved)), EXIT.refused;
    }
    if (!done.ok) {
      say([
        `[update] Writing failed: ${done.error}`,
        ...resultLines(done.restored, "The update was taken back"),
      ]);
      return EXIT.restored;
    }
    saveQuestions(root, copy.dir, []);
    afterwards({ root, stage, env, log });
    say([
      `[update] DONE: v${t.fromVersion ?? "?"} -> v${t.version}, ${changes.length} file(s) changed.`,
      "[update] To undo it, the user can say: undo the harness update (node .playdreams/hooks/update-recover.mjs --undo).",
      "[update] Restart Claude Code to load the new version.",
    ]);
    return EXIT.done;
  } finally {
    copy.remove();
  }
}

/** The old updater holds the lock for its own process and waits: this process takes it over. */
export function takeLock(root, from) {
  const p = nodePath.join(root, UPDATE_LOCK);
  try {
    const holder = JSON.parse(nodeFs.readFileSync(p, "utf8"));
    if (holder.pid !== from) return () => {};
    nodeFs.writeFileSync(p, JSON.stringify({ ...holder, pid: process.pid }));
    return () => nodeFs.rmSync(p, { force: true });
  } catch {
    return () => {};
  }
}

if (isEntrypoint(import.meta.url)) {
  const argv = process.argv.slice(2);
  const root = process.cwd();
  const release = takeLock(root, process.ppid);
  let code = EXIT.failed;
  try {
    code = await runFlow({ root, stage: argv[argv.indexOf("--stage") + 1], argv });
  } catch (e) {
    console.log(
      `[update] STOPPED: ${e.stack ?? e.message}\n[update] Nothing in the project was changed.`,
    );
  } finally {
    release();
  }
  process.exit(code);
}
