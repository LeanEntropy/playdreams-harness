// Turn-end check of changed Godot scripts (a stop-dispatch.mjs core; it only ever WARNS). The
// write-time hook sees the Write and Edit tools and the editor bridge, never a script a shell command
// wrote. So at turn end Git names the .gd files that differ from the last commit, and each is compared
// with its committed text by the write-time hook's own comparison (compareGdscript): only a finding on
// a new or changed line counts, and `# validate-allow:` marks are respected.
//
// LIMITS, by design: a file written AND committed in one turn is not seen; hand edits are reported
// too; Unity and web projects, and a project without Git, are skipped quietly. Any other Git failure
// throws, and stop-dispatch reports it like every crashed check.
//
// THE RECORD (SAID_FILE): one short hash per finding already said (file + rule + line text), so each
// is said once. It is only ever appended to, so two sessions in one project cannot lose each other's
// lines; the worst case is one finding said by both. Past SAID_MAX bytes it starts over.
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { execFileSync } from "../scripts/lib/env-child.mjs";
import { resolveProjectEngine } from "../scripts/lib/game-dir-config.mjs";
import { checkGdscript, loadGdscriptRules, readAutoloads } from "../scripts/lib/gdscript-rules.mjs";
import { HARNESS_ROOT, STATE_DIR } from "../scripts/paths.mjs";
import { compareGdscript, readTargets } from "./validate-gdscript.mjs";

export const MAX_FILES = 50;
export const MAX_SHOWN = 5;
export const SAID_FILE = `${STATE_DIR}/changed-scripts-said.txt`;
const SAID_MAX = 256 * 1024;
const GIT_TIMEOUT_MS = 10_000;

const defaultRun = (args, opts) => execFileSync("git", args, opts);
const lf = (s) => s.replaceAll("\r\n", "\n"); // a CRLF checkout of an LF commit is not a change

function gitIn(cwd, run) {
  return (args, opts = {}) =>
    run(["--no-optional-locks", ...args], {
      cwd,
      maxBuffer: 64 * 1024 * 1024,
      timeout: GIT_TIMEOUT_MS,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, LC_ALL: "C" },
      ...opts,
    });
}

/**
 * The changed .gd files as `[{ path, from }]`: repository paths, `from` = the committed path or null
 * for a new file. null without Git.
 */
function changedFiles(git) {
  let out;
  try {
    const flags = ["--porcelain", "-z", "--untracked-files=all", "--ignore-submodules=all"];
    out = String(git(["status", ...flags, "--", "*.gd", ":(exclude).playdreams"]));
  } catch (e) {
    const said = String(e?.stderr ?? "");
    if (e?.code === "ENOENT" || /not a git repository/i.test(said)) return null;
    throw new Error(
      `git status failed: ${(said || String(e?.message ?? e)).trim().split("\n")[0]}`,
    );
  }
  const parts = out.split("\0");
  const changed = [];
  const gone = new Map(); // a moved file keeps its history: file name -> the path that disappeared
  for (let i = 0; i < parts.length; i++) {
    const code = parts[i].slice(0, 2);
    const path = parts[i].slice(3);
    if (!path) continue;
    const moved = /[RC]/.test(code) ? parts[++i] : null;
    if (code.includes("D")) gone.set(basename(path), path);
    else changed.push({ path, from: moved ?? (/[?A]/.test(code) ? null : path) });
  }
  return changed.map((f) => ({ ...f, from: f.from ?? gone.get(basename(f.path)) ?? null }));
}

/** Map of repository path -> committed text; a path the last commit does not have is absent. */
function committedTexts(git, paths) {
  const texts = new Map();
  if (!paths.length) return texts;
  const input = `${paths.map((p) => `HEAD:${p}`).join("\n")}\n`;
  const out = Buffer.from(git(["cat-file", "--batch"], { input }));
  let at = 0;
  for (const p of paths) {
    const nl = out.indexOf(0x0a, at);
    if (nl < 0) break;
    const size = / blob (\d+)$/.exec(out.toString("utf8", at, nl))?.[1];
    at = nl + 1;
    if (size === undefined) continue; // "<name> missing"
    texts.set(p, out.toString("utf8", at, at + Number(size)));
    at += Number(size) + 1;
  }
  return texts;
}

const mtime = (abs) => {
  try {
    return statSync(abs).mtimeMs;
  } catch {
    return 0;
  }
};
const hash = (...parts) => createHash("sha256").update(parts.join("\0")).digest("hex").slice(0, 16);

function readSaid(file) {
  try {
    return new Set(readFileSync(file, "utf8").split("\n"));
  } catch {
    return new Set();
  }
}
function recordSaid(file, keys) {
  try {
    mkdirSync(dirname(file), { recursive: true });
    let size = 0;
    try {
      size = statSync(file).size;
    } catch {}
    (size > SAID_MAX ? writeFileSync : appendFileSync)(file, `${keys.join("\n")}\n`);
  } catch {
    /* unwritable: the finding is said again next turn, which is better than not at all */
  }
}

function findingsIn(files, { git, cwd, root, said }) {
  const rules = loadGdscriptRules(root);
  if (!rules) throw new Error("the GDScript rule file is missing or unreadable");
  const targets = readTargets({ readFileSync }, cwd);
  const names = new Map(); // folder -> autoload names
  const autoloadsFor = (abs) => {
    const dir = dirname(abs);
    if (!names.has(dir)) names.set(dir, readAutoloads(abs));
    return names.get(dir);
  };
  // One check per file first: the committed text and the comparison cost several times as much, so
  // only a file with a finding not yet said gets them.
  const suspects = [];
  for (const f of files) {
    let after;
    try {
      after = lf(readFileSync(f.abs, "utf8"));
    } catch {
      continue; // gone or locked since Git listed it
    }
    const opts = { path: f.rel, autoloads: autoloadsFor(f.abs), rules, targets };
    const lines = after.split("\n");
    const keyOf = (x) => hash(f.rel, x.ruleId, lines[x.line - 1]?.trim() ?? "");
    if (checkGdscript(after, opts).findings.some((x) => !said.has(keyOf(x))))
      suspects.push({ ...f, after, opts, keyOf });
  }
  const committed = committedTexts(git, [...new Set(suspects.map((f) => f.from).filter(Boolean))]);
  const found = [];
  for (const { rel, from, after, opts, keyOf } of suspects) {
    const old = committed.get(from);
    const before = old === undefined ? null : lf(old);
    for (const x of compareGdscript({ before, after, ...opts }).introduced)
      found.push({ ...x, rel, key: keyOf(x) });
  }
  return found;
}

/**
 * Stop core: `{ notice? }`, never a block. Call it only on a turn that will show the notice: what it
 * returns is recorded as said. `run`, `now` and `beforeRecord` are for tests.
 */
export function checkChangedScripts({
  cwd = process.cwd(),
  root = HARNESS_ROOT,
  run = defaultRun,
  now = () => new Date(),
  beforeRecord = () => {},
} = {}) {
  if (["unity", "web"].includes(resolveProjectEngine(cwd))) return {};
  const git = gitIn(cwd, run);
  const changed = changedFiles(git);
  if (!changed?.length) return {};
  // Git names paths from the repository root; the project may be a folder below it.
  const prefix = String(git(["rev-parse", "--show-prefix"])).trim();
  const files = changed.map((f) => {
    const rel = f.path.slice(prefix.length);
    return { ...f, rel, abs: join(cwd, rel) };
  });
  if (files.length > MAX_FILES) {
    const at = new Map(files.map((f) => [f, mtime(f.abs)]));
    files.sort((a, b) => at.get(b) - at.get(a)); // what was written last is checked first
  }
  const saidFile = join(cwd, SAID_FILE);
  const said = readSaid(saidFile);
  const fresh = new Map();
  for (const f of findingsIn(files.slice(0, MAX_FILES), { git, cwd, root, said }))
    if (!said.has(f.key) && !fresh.has(f.key)) fresh.set(f.key, f);
  const rank = (f) => (f.severity === "error" ? 0 : 1);
  const all = [...fresh.values()].sort((a, b) => rank(a) - rank(b));
  const shown = all.slice(0, MAX_SHOWN);
  const keys = shown.map((f) => f.key);

  const lines = shown.map((f) => `  ${f.rel}:${f.line} [${f.ruleId}] ${f.message}`);
  if (all.length > shown.length)
    lines.push(`  and ${all.length - shown.length} more, named at the end of the next turns`);
  const unchecked = files.length - MAX_FILES;
  const today = hash("unchecked", now().toISOString().slice(0, 10)); // on its own: once a day
  if (unchecked > 0 && (shown.length || !said.has(today))) {
    lines.push(`  ${unchecked} changed scripts were not checked (limit ${MAX_FILES})`);
    if (!said.has(today)) keys.push(today);
  }
  if (!lines.length) return {};
  beforeRecord();
  recordSaid(saidFile, keys);
  return {
    notice: [
      "[scripts] Changed Godot scripts, checked against the last commit (a warning, nothing is blocked):",
      ...lines,
    ].join("\n"),
  };
}
