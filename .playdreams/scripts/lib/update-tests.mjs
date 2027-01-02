// The harness's own tests inside a project, during an update's trial on the copy (lib/update-trial.mjs).
// The user should never see a harness test fail that says nothing about their game. So a test the project
// changed is run once: when it no longer fits, it is kept under another name that no test run picks up.
// Beside a module that holds the project's own changes the new release's test is put. And with a preview
// that carries answers, the tests of the asked files run, so the user decides on something that was tried.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { spawn } from "./env-child.mjs";
import { hashManaged } from "./managed-hash.mjs";
import { killTree } from "./mcp-probe-client.mjs";
import { harnessTests } from "./stale-tests.mjs";

const PARALLEL = 3;
const FILE_MS = 60_000;
const TOTAL_MS = 150_000;
const CODE = /^\.playdreams\/(?:scripts|hooks)\/.+\.mjs$/;
const TEST = /\.test\.mjs$/;

const at = (root, rel) => nodePath.join(root, rel);
const has = (root, rel) => nodeFs.existsSync(at(root, rel));
const names = (list, max = 8) =>
  `${list.slice(0, max).join(", ")}${list.length > max ? ` and ${list.length - max} more` : ""}`;
const hashOf = (root, rel) =>
  has(root, rel) ? hashManaged(rel, nodeFs.readFileSync(at(root, rel))) : null;

/** One test file -> { ok, pass, fail, failed: [names], late } */
function runOne(dir, rel, ms) {
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  return new Promise((done) => {
    let out = "";
    let late = false;
    const child = spawn(process.execPath, ["--test-reporter=tap", rel], {
      cwd: dir,
      env: { ...env, HARNESS_PROJECT_DIR: dir, HARNESS_TELEMETRY_AUTOSEND: "false" },
      stdio: ["ignore", "pipe", "ignore"],
      detached: process.platform !== "win32",
    });
    const finish = (code) => {
      clearTimeout(timer);
      const count = (k) => Number(new RegExp(`^# ${k} (\\d+)`, "m").exec(out)?.[1] ?? 0);
      const failed = [...out.matchAll(/^not ok \d+ - (.*)$/gm)].map((m) => m[1].trim());
      const ok = code === 0 && !late;
      done({ ok, pass: count("pass"), fail: ok ? 0 : Math.max(1, count("fail")), failed, late });
    };
    const timer = setTimeout(() => {
      late = true;
      killTree(child);
      finish(null);
    }, ms);
    child.stdout.on("data", (d) => {
      out += d;
    });
    child.on("error", () => finish(null));
    child.on("close", finish);
  });
}

/** Runs test files of `dir`. -> Map(rel -> result); one the total time did not reach is not in it. */
export async function runTests(dir, rels, { fileMs = FILE_MS, totalMs = TOTAL_MS } = {}) {
  if (!rels.length) return new Map();
  const end = Date.now() + totalMs;
  const out = new Map();
  const queue = [...rels];
  const worker = async () => {
    for (let rel = queue.shift(); rel; rel = queue.shift()) {
      const left = end - Date.now();
      if (left < 1000) return;
      out.set(rel, await runOne(dir, rel, Math.min(fileMs, left)));
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  return out;
}

/** Runs `use` while `files` of the copy hold the new release's version, and puts them back. */
async function withNewVersion({ dir, stage, files }, use) {
  const saved = files.map((rel) => [rel, nodeFs.readFileSync(at(dir, rel))]);
  try {
    for (const rel of files) nodeFs.copyFileSync(at(stage, rel), at(dir, rel));
    return await use();
  } finally {
    for (const [rel, data] of saved) nodeFs.writeFileSync(at(dir, rel), data);
  }
}

/**
 * The tree with the new release's tests. The checked stage has none, as tests are never installed, so
 * they come from the fetched checkout. Not once a publisher key is pinned (`signed`): nothing outside the
 * checked stage may run then, and the update goes without them.
 */
export function releaseWithTests({ stage, fetched, signed }) {
  const text = (root) => hashOf(root, ".playdreams/template-manifest.json");
  if (signed || !fetched || harnessTests(stage).length || text(fetched) !== text(stage))
    return stage;
  return fetched;
}

/** The harness modules of the copy that hold changes of the project, and of these the ones that moved now. */
export function ownModules({ root, dir, stage, managed }) {
  const own = managed.filter((rel) => {
    if (!CODE.test(rel) || TEST.test(rel) || !has(dir, rel) || !has(stage, rel)) return false;
    return hashOf(dir, rel) !== hashOf(stage, rel);
  });
  return { own, merged: own.filter((rel) => hashOf(root, rel) !== hashOf(dir, rel)) };
}

const testOf = (rel) => rel.replace(/\.mjs$/, ".test.mjs");
function freeName(dir, rel) {
  for (let n = 1; ; n++) {
    const to = `${rel}.old${n > 1 ? n : ""}`;
    if (!has(dir, to)) return to;
  }
}

/**
 * Settles the tests in the copy. `stale` = removeStaleTests' result, which has already removed the
 * unchanged old ones. -> { lines, installed: { rel: hash } }
 */
export async function settleTests({ root, dir, stage, managed, stale, run = runTests }) {
  const lines = [];
  const list = new Set(managed);
  const { own, merged } = ownModules({ root, dir, stage, managed });
  const ran = await run(dir, stale.kept);
  const aside = [];
  for (const rel of stale.kept) {
    if (ran.get(rel)?.ok !== false) continue;
    const to = freeName(dir, rel);
    nodeFs.renameSync(at(dir, rel), at(dir, to));
    aside.push(rel);
  }
  const had = new Set([...stale.removed, ...aside]);
  const wanted = own
    .filter((rel) => merged.includes(rel) || had.has(testOf(rel)))
    .map(testOf)
    .filter((rel) => list.has(rel) && has(stage, rel) && !has(dir, rel));
  for (const rel of wanted) nodeFs.copyFileSync(at(stage, rel), at(dir, rel));
  const now = await run(dir, wanted);
  const failing = wanted.filter((rel) => now.get(rel)?.ok !== true);
  // Failing with the new release's module too: then it can't run in a project, and says nothing.
  const again = failing.length
    ? await withNewVersion({ dir, stage, files: own }, () => run(dir, failing))
    : new Map();
  const useless = failing.filter((rel) => again.get(rel)?.ok !== true);
  for (const rel of useless) nodeFs.rmSync(at(dir, rel));
  const installed = wanted.filter((rel) => !useless.includes(rel));
  const differ = failing.filter((rel) => !useless.includes(rel));

  const gone = stale.removed.filter((rel) => !installed.includes(rel));
  if (gone.length)
    lines.push(
      `[update] removed ${gone.length} old harness test file(s), unchanged by the project: ${names(gone)}`,
    );
  if (aside.length)
    lines.push(
      `[update] ${aside.length} old harness test file(s) with changes of the project no longer fit the new version. Each is kept beside its module with the ending .old, so no test run uses it: ${names(aside)}`,
    );
  if (installed.length)
    lines.push(
      `[update] ${installed.length} harness file(s) hold changes of the project; the new version's test now lies beside each: ${names(installed)}`,
    );
  if (differ.length)
    lines.push(
      `[update] Of these, ${differ.length} fail only because of the project's own changes: ${names(differ.map((r) => `${nodePath.basename(r)} (${now.get(r).fail} of ${now.get(r).fail + now.get(r).pass})`))}`,
    );
  return { lines, installed: Object.fromEntries(installed.map((r) => [r, hashOf(dir, r)])) };
}

/** The new release's tests that belong to `files`: a.test.mjs and a-more.test.mjs for a.mjs. */
export function testsOf(files, managed) {
  const modules = managed.filter((rel) => CODE.test(rel) && !TEST.test(rel));
  const stem = (rel) => rel.replace(/(?:\.test)?\.mjs$/, "");
  const owner = (test) =>
    modules
      .filter((m) => stem(test) === stem(m) || stem(test).startsWith(`${stem(m)}-`))
      .sort((a, b) => b.length - a.length)[0];
  return managed.filter((rel) => TEST.test(rel) && files.includes(owner(rel)));
}

/** The tests of the asked files, run on the copy with the answers in place. -> lines. Leaves no trace. */
export async function tryAnswers({ dir, stage, managed, files, run = runTests }) {
  const tests = testsOf(files, managed).filter((rel) => has(stage, rel));
  if (!tests.length)
    return ["[update] The new version brings no tests for the files in the question."];
  const before = new Map(
    tests.map((rel) => [rel, has(dir, rel) ? nodeFs.readFileSync(at(dir, rel)) : null]),
  );
  try {
    for (const rel of tests) nodeFs.copyFileSync(at(stage, rel), at(dir, rel));
    const ran = await run(dir, tests);
    const bad = tests.filter((rel) => ran.get(rel)?.ok === false);
    const changed = files.filter(
      (rel) => CODE.test(rel) && has(stage, rel) && hashOf(dir, rel) !== hashOf(stage, rel),
    );
    const base =
      bad.length && changed.length
        ? await withNewVersion({ dir, stage, files: changed }, () => run(dir, bad))
        : ran;
    const sum = (k) => [...ran.values()].reduce((n, r) => n + r[k], 0);
    const lines = [
      `[update] Tests of the files in the question, with these answers: ${sum("pass")} pass, ${sum("fail")} fail.`,
    ];
    let both = 0;
    for (const rel of bad) {
      const r = ran.get(rel);
      const known = new Set(base.get(rel)?.failed ?? []);
      const own = r.failed.filter((n) => !known.has(n));
      both += r.failed.length - own.length;
      if (r.late) lines.push(`  ${rel}: stopped, it took too long`);
      else if (own.length)
        lines.push(`  ${rel}, fails with these answers only: ${own.slice(0, 6).join("; ")}`);
      else if (!r.failed.length && base.get(rel)?.ok)
        lines.push(`  ${rel}: does not run with these answers`);
    }
    if (both)
      lines.push(
        `  ${both} fail in this project with the new version too, so they say nothing about the answers.`,
      );
    const missed = tests.length - ran.size;
    if (missed) lines.push(`  ${missed} test file(s) were not run: the time limit was reached.`);
    if (bad.length) lines.push("  Tell the user with the question. It stays their choice.");
    return lines;
  } finally {
    for (const [rel, data] of before)
      if (data === null) nodeFs.rmSync(at(dir, rel), { force: true });
      else nodeFs.writeFileSync(at(dir, rel), data);
  }
}
