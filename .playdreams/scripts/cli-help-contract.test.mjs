// @policy-test skip: ^(a write into|a CLI that writes|CONTRACT:)
// The CLI `--help` contract (insights A01): every agent-invocable entrypoint in the generated
// scripts index answers `--help` AND `-h` with usage on stdout, exit 0, and writes NOTHING. Field
// reports had `--help` start a real Android export, regenerate a validated capability matrix and
// overwrite a project's docs/economy. The inventory is READ from scripts-index.json, so a new CLI
// is covered the moment it is indexed.
//
// Each child runs from a private COPY of the repo's tracked files (A20: never the live checkout,
// where concurrent test files write), with cwd and `--root` (when the script names that flag) set
// to its own temp root, HOME/USERPROFILE/HARNESS_PROJECT_DIR inside it, and a preload that turns any
// spawn or network connect into a thrown error. Writes are caught by snapshots of the temp root and
// of every file and directory in the copy (an empty `.export/` too), before and after the batch.
// The documented RELATIVE call (from the project root, either slash style) is covered separately,
// and every entrypoint must open with the stamp or the help gate as its first import.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { repoRoot } from "./paths.mjs";
import { LIST_REL } from "./scripts-index-build.mjs";

const ROOT = repoRoot(import.meta.url);
const SCRIPTS = join(ROOT, ".playdreams/scripts");
const LIST = JSON.parse(readFileSync(join(ROOT, LIST_REL), "utf8"));
const TIMEOUT_MS = 30_000;
const FLAGS = ["--help", "-h"];

// Indexed entrypoints deliberately outside the contract, each with its reason.
export const EXCLUDED = {
  // Spawned only by the web build guard with a scrubbed environment and a JSON request on argv;
  // never invoked by an agent, so it has no usage to print.
  "lib/vite-resolve-child.mjs": "internal child of the web build guard, not agent-invoked",
  // A library imported by mcp-build.mjs, not a CLI: the index lists it only because CODEX_LAUNCHER,
  // the `node -e` source Codex runs to start the server, contains `process.argv`. No entry block.
  "lib/codex-mcp-config.mjs":
    "library, not a CLI; `process.argv` is inside the Codex launcher string",
  // Argv drivers split out of run-smoke.mjs / run-capture.mjs for the line cap. Run directly they
  // do nothing (no entry guard of their own); their `--help` is served through the runner entry,
  // which this contract covers.
  "run-smoke-cli.mjs": "driver of run-smoke.mjs; a direct run is a no-op",
  "run-capture-cli.mjs": "driver of run-capture.mjs; a direct run is a no-op",
  // The `--shot` runner run-capture-cli.mjs imports; indexed only for its `main(argv = process.argv
  // ...)` default. `run-capture.mjs --shot <id> --help` serves its usage through the runner entry.
  "run-capture-shot.mjs": "driver of run-capture.mjs --shot; a direct run is a no-op",
};

// Entrypoints whose FIRST import may be neither the stamp nor the help gate, with the reason.
export const NO_GATE_IMPORT = {
  // In the stamp's own import graph; answers --help/-h itself in its CLI block, after side-effect
  // free imports (the stamp exemption in script-run-inventory.test.mjs).
  "telemetry.mjs": "answers --help/-h itself; in the stamp's own import graph",
};

// Dependency dirs: junctioned into the copy from the live checkout, so never walked.
const LINKED = ["node_modules", ".playdreams/mcp-servers/node_modules"];

// Turns a spawn or a network connect into a thrown error inside the child.
const PRELOAD = `data:text/javascript,${encodeURIComponent(`
import cp from "node:child_process"; import net from "node:net"; import tls from "node:tls";
import { syncBuiltinESMExports } from "node:module";
const deny = (w) => () => { throw new Error("[cli-help-contract] " + w + " during --help"); };
for (const k of ["spawn","spawnSync","exec","execSync","execFile","execFileSync","fork"]) cp[k] = deny("child_process." + k);
net.connect = net.createConnection = deny("net.connect"); tls.connect = deny("tls.connect");
globalThis.fetch = deny("fetch");
syncBuiltinESMExports();
`)}`;

function walk(abs, rel, out) {
  let entries;
  try {
    entries = readdirSync(abs, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name === "node_modules") continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (!e.isDirectory()) out.set(r, fingerprint(join(abs, e.name)));
    else {
      out.set(`${r}/`, "dir");
      walk(join(abs, e.name), r, out);
    }
  }
  return out;
}

function fingerprint(abs) {
  try {
    const s = statSync(abs);
    return `${s.size}:${s.mtimeMs}`;
  } catch {
    return "missing";
  }
}

// The harness the CLIs run from: every tracked file of the live checkout (its working copy), with
// the dependency dirs junctioned in. Only CLIs this test spawns ever touch it.
export function harnessCopy() {
  const root = makeTempDir("cli-help-harness-");
  const files = execFileSync("git", ["ls-files", "-z"], {
    windowsHide: true,
    cwd: ROOT,
    encoding: "utf8",
  });
  for (const rel of [...files.split("\0"), ...LINKED]) {
    if (!rel || !existsSync(join(ROOT, rel))) continue;
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    if (LINKED.includes(rel)) symlinkSync(join(ROOT, rel), join(root, rel), "junction");
    else copyFileSync(join(ROOT, rel), join(root, rel));
  }
  return root;
}

export function diffSnapshots(before, after) {
  const changed = [];
  for (const [k, v] of after) if (before.get(k) !== v) changed.push(before.has(k) ? k : `+${k}`);
  for (const k of before.keys()) if (!after.has(k)) changed.push(`-${k}`);
  return changed.sort();
}

// `sep` set = the documented relative call from the project root (cwd = the harness, no --root);
// otherwise an absolute path from the child's own temp root.
function runCli(harness, name, flag, sep = null) {
  const tmp = makeTempDir("cli-help-");
  const home = join(tmp, "home");
  mkdirSync(home);
  const before = walk(tmp, "", new Map());
  const src = readFileSync(join(harness, ".playdreams/scripts", name), "utf8");
  const script = sep
    ? [".playdreams", "scripts", ...name.split("/")].join(sep)
    : join(harness, ".playdreams/scripts", name);
  const args = sep ? [flag] : [flag, ...(src.includes("--root") ? ["--root", tmp] : [])];
  const env = {
    ...spawnEnvForTests(),
    HOME: home,
    USERPROFILE: home,
    HARNESS_PROJECT_DIR: tmp,
    HARNESS_TELEMETRY: "off",
  };
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, ["--import", PRELOAD, script, ...args], {
      cwd: sep ? harness : tmp,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += d;
    });
    child.stderr.on("data", (d) => {
      stderr += d;
    });
    const timer = setTimeout(() => child.kill(), TIMEOUT_MS);
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      const written = diffSnapshots(before, walk(tmp, "", new Map()));
      const label = `${sep ? script : name} ${flag}`;
      resolve({ name: label, code, signal, stdout, stderr, written, ms: Date.now() - started });
    });
  });
}

export function verdictOf(r) {
  const problems = [];
  if (r.signal) problems.push(`killed (${r.signal}) after ${r.ms}ms`);
  else if (r.code !== 0) problems.push(`exit ${r.code}`);
  if (!/usage/i.test(r.stdout)) problems.push("no usage on stdout");
  if (r.written.length) problems.push(`wrote ${r.written.slice(0, 5).join(", ")}`);
  return problems;
}

async function pool(items, limit, fn) {
  const results = [];
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function report(results, repoWrites) {
  const failing = results
    .map((r) => ({ name: r.name, problems: verdictOf(r) }))
    .filter((r) => r.problems.length);
  const lines = failing.map((f) => `  ${f.name}: ${f.problems.join("; ")}`).join("\n");
  const repo = repoWrites.length
    ? `\nthe batch wrote into the repo: ${repoWrites.slice(0, 20).join(", ")}`
    : "";
  return { failing, message: `--help/-h contract failures:\n${lines}${repo}` };
}

const LIMIT = Math.max(2, Math.min(8, Math.floor(availableParallelism() / 2)));

let shared = null;
const sharedHarness = () => {
  if (!shared) shared = harnessCopy();
  return shared;
};
// One harness copy per file; `repoWrites` = what the batch changed in the harness it ran from.
export async function runBatch(runs, harness = sharedHarness()) {
  const before = walk(harness, "", new Map());
  const results = await pool(runs, LIMIT, ([n, f, s]) => runCli(harness, n, f, s));
  return { results, repoWrites: diffSnapshots(before, walk(harness, "", new Map())) };
}

test("a write into the live checkout during the batch is not the batch's write (A20)", async () => {
  const probe = join(ROOT, `cli-help-live-probe-${process.pid}`);
  try {
    const batch = runBatch([["economy-review.mjs", "--help"]]);
    mkdirSync(join(probe, "tiles"), { recursive: true });
    const { results, repoWrites } = await batch;
    assert.deepEqual(verdictOf(results[0]), []);
    assert.deepEqual(repoWrites, []);
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
});

test("a CLI that writes into the harness it runs from still fails the contract", async () => {
  const harness = sharedHarness();
  const fake = "zz-help-writes-root.mjs";
  writeFileSync(
    join(harness, ".playdreams/scripts", fake),
    'import { mkdirSync } from "node:fs";\n' +
      'mkdirSync(new URL("../../art/tiles/", import.meta.url), { recursive: true });\n' +
      'console.log("usage: zz");\n',
  );
  try {
    const { results, repoWrites } = await runBatch([
      [fake, "--help"],
      [fake, "-h", "/"],
    ]);
    assert.deepEqual(results.map(verdictOf), [[], []]);
    assert.deepEqual(repoWrites, ["+art/", "+art/tiles/"]);
  } finally {
    rmSync(join(harness, ".playdreams/scripts", fake), { force: true });
    rmSync(join(harness, "art"), { recursive: true, force: true });
  }
});

test("EXCLUDED and NO_GATE_IMPORT name only indexed entrypoints", () => {
  for (const name of [...Object.keys(EXCLUDED), ...Object.keys(NO_GATE_IMPORT)])
    assert.ok(LIST.entrypoints.includes(name), `${name}: exemption for a script no longer indexed`);
});

test("CONTRACT: every indexed CLI answers --help and -h with usage, exit 0, and no writes", {
  timeout: 15 * 60_000,
}, async () => {
  const names = LIST.entrypoints.filter((n) => !(n in EXCLUDED));
  const runs = names.flatMap((n) => FLAGS.map((f) => [n, f]));
  const started = Date.now();
  const { results, repoWrites } = await runBatch(runs);
  const { failing, message } = report(results, repoWrites);
  console.log(
    `[cli-help-contract] ${names.length} CLIs x ${FLAGS.length} flags = ${runs.length} runs, ` +
      `${failing.length} failing, ${Object.keys(EXCLUDED).length} excluded, ` +
      `${Date.now() - started}ms at concurrency ${LIMIT}`,
  );
  assert.ok(failing.length === 0 && repoWrites.length === 0, message);
});

// The documented call is RELATIVE, from the project root. The stamp once matched only an absolute
// argv[1], so `node .playdreams/scripts/economy-review.mjs --help` ran the real review.
const RELATIVE = ["economy-review.mjs", "capability-matrix.mjs", "export-android.mjs"];

test("CONTRACT: the relative call from the project root, both slash styles, --help and -h", {
  timeout: 5 * 60_000,
}, async () => {
  const seps = process.platform === "win32" ? ["/", "\\"] : ["/"];
  const runs = RELATIVE.flatMap((n) => seps.flatMap((s) => FLAGS.map((f) => [n, f, s])));
  const { results, repoWrites } = await runBatch(runs);
  const { failing, message } = report(results, repoWrites);
  assert.ok(failing.length === 0 && repoWrites.length === 0, message);
});

// Structural: the gate must run before any side-effecting import, so it is the FIRST import —
// the script-run stamp, or lib/help-gate.mjs in the pipeline-wrapped CLIs that carry no stamp.
const FIRST_IMPORT_OK = /^import "(?:\.\.?\/)+(?:lib\/)?(?:script-run|help-gate)\.mjs";$/;

test("every indexed CLI opens with the stamp or the help gate as its first import", () => {
  const bad = [];
  for (const name of LIST.entrypoints) {
    if (name in EXCLUDED || name in NO_GATE_IMPORT) continue;
    const lines = readFileSync(join(SCRIPTS, name), "utf8").split(/\r?\n/);
    const first = lines.find((l) => /^import[\s"{]/.test(l.trim()));
    if (!FIRST_IMPORT_OK.test(String(first).trim())) bad.push(`${name}: ${first}`);
  }
  assert.deepEqual(bad, [], 'first import must be "./lib/script-run.mjs" or "./lib/help-gate.mjs"');
});
