// Runs a whole update on the copy of the project (lib/update-candidate.mjs): install, merges, the user's
// answers, the local after-steps, the projection and the import check. Says what is still a question for
// the user. The project itself is only read.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { hashContent } from "../install-into.mjs";
import { planSidecars } from "../resolve-sidecars.mjs";
import { isManagedModule, readManifest, smokeImport } from "../smoke-import.mjs";
import { runUpdate } from "../update-harness.mjs";
import { execFileSync, spawnSync } from "./env-child.mjs";
import { harnessTests, removeStaleTests } from "./stale-tests.mjs";
import { moveClash } from "./update-clash.mjs";
import { settleMcp } from "./update-mcp.mjs";
import { applyAnswer, draftProblem, groupItems, questionItems } from "./update-questions.mjs";
import { relatedItems } from "./update-related.mjs";
import { signingEnabled } from "./update-release.mjs";
import { stepNotices, TRIAL_ENV } from "./update-step-exit.mjs";
import { releaseWithTests, settleTests, tryAnswers } from "./update-tests.mjs";

const SIDE = ".harness-new";
const REPORT = ".playdreams/var/state/update-report.json";
const SETTINGS = ".claude/settings.json";
const readJson = (root, rel) => {
  try {
    return JSON.parse(nodeFs.readFileSync(nodePath.join(root, rel), "utf8"));
  } catch {
    return null;
  }
};
const gitText = (args, cwd) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });

function openEntries(dir, more) {
  const recorded = readJson(dir, ".playdreams/harness-version.json");
  const plan = planSidecars({
    root: dir,
    gitRunner: gitText,
    report: readJson(dir, REPORT),
    stockHashes: readJson(dir, ".playdreams/stock-hashes.json"),
    gameDir: more.gameDir ?? ".",
    currentVersion: recorded?.version ?? null,
    previousVersion: more.fromVersion,
    previousCommit: more.previousCommit,
    upstreamDir: more.fetchedRoot,
  });
  return plan.entries;
}

/** -> { failed: the end of the output, or null, notices: what the steps tell the user } */
function postSteps(dir) {
  const script = nodePath.join(dir, ".playdreams/scripts/post-update.mjs");
  const r = spawnSync(process.execPath, [script, "--root", dir, "--force"], {
    cwd: dir,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    harnessChild: true,
    env: { ...process.env, [TRIAL_ENV]: "1", CLAUDE_PROJECT_DIR: dir },
  });
  const text = `${r.stdout ?? ""}\n${r.stderr ?? ""}`.trim() || String(r.error?.message ?? "");
  const failed = r.status === 0 ? null : text.split("\n").slice(-12).join("\n");
  return { failed, notices: stepNotices(text) };
}

/** Installs the user's answer for all files of one question, or for none. -> what is still open. */
function settleGroup(dir, group, answers) {
  const given = group.map((i) => answers.get(i.file));
  if (!given.every((a, k) => a?.id === group[k].id && a.choice === given[0].choice)) return group;
  if (given[0].choice === "draft") {
    const checked = group.map((i, k) => ({
      ...i,
      draft: given[k].draft ?? i.draft,
      problem: draftProblem(i.file, given[k].draft, dir),
    }));
    if (checked.some((i) => i.problem)) return checked;
  }
  for (const [k, i] of group.entries()) applyAnswer(dir, i, given[k]);
  return [];
}

/**
 * -> { ok: false, lines } when the update can't go on, else
 *    { ok: true, upToDate?, groups, lines, told, warnings, version, fromVersion, tests? }
 * `answers`: Map(file -> { choice, id, draft }). `step(text)` tells the user what is running. `runTests`
 * runs test files of the copy; `preview`: nothing will be written, so the answers are only tried.
 */
export async function runTrial(job) {
  const { root, dir, files, stage, answers = new Map(), opts = {}, step, runTests, preview } = job;
  const lines = [];
  const warnings = [];
  const version = readJson(stage, ".playdreams/template-manifest.json")?.templateVersion ?? null;
  step("installing the new version on the copy and merging your changes");
  // The installer reports through console.log: into the same list, so that the user sees one summary.
  const print = console.log;
  const log = (s) => lines.push(...String(s).split("\n"));
  console.log = log;
  let res;
  try {
    res = await runUpdate({
      ...opts,
      cwd: dir,
      resolve: true,
      reconcileEnvFn: null,
      prepared: { sourceRoot: stage, version },
      log,
    });
  } finally {
    console.log = print;
  }
  if (!res.ok || res.upToDate) return { ok: res.ok, upToDate: res.upToDate, lines };
  const manifest = readManifest(dir);
  const installed = readJson(root, ".playdreams/harness-version.json")?.installedTests;
  const isShipped = (rel) => isManagedModule(rel, manifest);
  const stale = removeStaleTests(dir, { isShipped, installed });
  // Settled server by server below, not as a file.
  nodeFs.rmSync(nodePath.join(dir, `.mcp.json${SIDE}`), { force: true });

  const stock = readJson(dir, ".playdreams/stock-hashes.json") ?? {};
  const open = [];
  const conflicts = [];
  for (const e of openEntries(dir, res.more)) {
    const item = questionItems({ dir, entries: [e], stock })[0];
    const moved = e.clash ? moveClash({ dir, files, file: e.file, stock }) : null;
    if (e.file === SETTINGS && readJson(dir, SETTINGS) === null) {
      // Comments, for example. No conflict: the installer has listed the entries that are missing.
      applyAnswer(dir, { ...item, held: true }, { choice: "mine" });
      warnings.push(
        `${SETTINGS} can't be read as plain JSON (it may have comments), so this update does NOT change it. Tell the user: the hook entries listed above must be added to it by hand`,
      );
    } else if (moved) {
      applyAnswer(dir, item, { choice: "new" });
      lines.push(
        `[update] your own ${e.file} is now ${moved}: the new version brings a file of that name, and nothing in the project named yours`,
      );
    } else if (e.auto || (e.neverAuto && ["ADOPT", "MERGED"].includes(e.verdict))) {
      const text = e.verdict === "MERGED" ? e.merged : null;
      const choice = { ADOPT: "new", MERGED: "draft" }[e.verdict] ?? "mine";
      applyAnswer(dir, item, { choice, draft: text });
    } else conflicts.push(item);
  }
  const held = readJson(dir, REPORT)?.heldWithDependency ?? [];
  const managed = manifest?.managed?.files ?? [];
  const { items, links } = relatedItems({ dir, stage, conflicts, managed, stock });
  for (const group of groupItems([...conflicts, ...items], { dir, held, links }))
    open.push(...settleGroup(dir, group, answers));
  open.push(...(await settleMcp({ root, dir, lines, answers })));

  step("running the local after-steps and rebuilding .claude");
  const { failed, notices } = postSteps(dir);
  if (failed) return { ok: false, lines: ["[update] A local step of the update failed:", failed] };

  const told = notices; // said as it is, not filtered like the installer's lines

  step("checking that every module loads, and the harness tests the project has");
  const failures = smokeImport(dir).failures;
  const before = failures.length
    ? smokeImport(root, { targets: failures.map((f) => f.path) }).failures.map((f) => f.path)
    : [];
  for (const { path: file, message } of failures) {
    const why = String(message).replaceAll(dir, "").slice(0, 300);
    const waiting = open.find((i) => i.file === file);
    const from = nodePath.join(stage, file);
    const text = (p) => hashContent(nodeFs.readFileSync(p, "utf8"));
    const changed = nodeFs.existsSync(from) && text(from) !== text(nodePath.join(dir, file));
    if (waiting) waiting.breaks = why;
    else if (before.includes(file) || !changed) warnings.push(`${file} does not load: ${why}`);
    else {
      nodeFs.copyFileSync(from, nodePath.join(dir, file + SIDE));
      const entry = { file, sidecar: file + SIDE, evidence: why };
      const item = { ...questionItems({ dir, entries: [entry], stock })[0], kind: "import" };
      const answer = answers.get(file);
      if (answer?.choice === "draft") item.problem = why;
      if (answer?.choice === "mine") {
        nodeFs.rmSync(nodePath.join(dir, file + SIDE));
        warnings.push(`${file} stays as you decided, but does not load: ${why}`);
      } else if (answer?.choice === "new" && answer.id === item.id) applyAnswer(dir, item, answer);
      else open.push(item);
    }
  }
  const groups = groupItems(open, { dir, held, links });
  const done = {
    ok: true,
    groups,
    lines,
    told,
    warnings,
    version,
    fromVersion: res.more.fromVersion,
  };
  if (open.length) return done; // the tests are settled when it is known which files stay
  const signed = signingEnabled(root);
  const release = releaseWithTests({ stage, fetched: res.more.fetchedRoot, signed });
  // The manifest a project gets doesn't name them either.
  const known = [...new Set([...managed, ...harnessTests(release)])];
  const tests = await settleTests({
    root,
    dir,
    stage: release,
    managed: known,
    stale,
    run: runTests,
  });
  told.push(...tests.lines);
  const asked = [...answers.keys()].filter((f) => managed.includes(f));
  if (preview && asked.length)
    told.push(
      ...(await tryAnswers({ dir, stage: release, managed: known, files: asked, run: runTests })),
    );
  return { ...done, tests: tests.installed };
}
