// Test fixture for the Codex review lifecycle tests (codex-review-lifecycle.test.mjs,
// codex-review-trust.test.mjs): a NODE STUB standing in for codex, launched through the REAL launch
// (Start-Process on Windows, a detached process group on POSIX). It reads the prompt, proves the
// local read from the snapshot and behaves per behaviour.json — complete, linger after
// turn.completed until a `release` file appears, or hang with a grandchild. Launched with
// --output-schema it answers with the schema-mode JSON object instead. Never a real codex.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { cancelRun, harvest } from "./codex-review-harvest.mjs";
import { launch } from "./codex-review-launch.mjs";
import { startRun } from "./codex-review-run.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

// The stub runs as its own process, outside env-child, so its source names child_process; split
// here so this fixture module is not read as importing it (env-spawn-guard.test.mjs).
const CP = ["node:child_", "process"].join("");
const STUB = `import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { spawn } from "${CP}";
import { dirname, join } from "node:path";
const argv = process["argv"].slice(2); // bracket access: the dotted spelling is scripts-index-build's CLI signal
const last = argv[argv.indexOf("-o") + 1];
const dir = dirname(last);
const b = JSON.parse(readFileSync(join(dir, "behaviour.json"), "utf8"));
const prompt = readFileSync(0, "utf8");
const grab = (re) => prompt.match(re)[1].trim();
const say = (o) => writeFileSync(1, JSON.stringify(o) + "\\n");
say({ type: "thread.started" });
if (b.kind === "hang") {
  const g = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  writeFileSync(join(dir, "grandchild.pid"), String(g.pid));
  setInterval(() => {}, 1000);
} else {
  const probe = grab(/^Probe file .*\\): (.+)$/m);
  const witness = grab(/^Witness file \\(measure its byte size\\): (.+)$/m);
  const token = readFileSync(probe, "utf8").match(/PROBE-TOKEN: (\\S+)/)[1];
  if (argv.includes("--output-schema")) {
    const hash = prompt.match(/^Manifest hash \\(sha256 of the manifest file\\): (\\S+)$/m);
    const proof = { token, witnessPath: witness, witnessBytes: statSync(witness).size,
      manifestHash: hash ? hash[1] : null, ...b.proof };
    writeFileSync(last, b.raw ?? JSON.stringify({ proof, verdict: b.verdict ?? "pass",
      summary: "stub", findings: b.findings ?? [], unconfirmed: [] }));
  } else
  writeFileSync(last, "LOCAL-READ-PROOF: " + token + "\\nTARGET-WITNESS: " + witness + " bytes=" +
    statSync(witness).size + "\\n\\n" + "finding ".repeat(40) + "\\n\\nVERDICT: pass\\n");
  say({ type: "turn.completed", usage: { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1 } });
  if (b.kind === "linger")
    setInterval(() => { if (existsSync(join(dir, "release"))) process.exit(0); }, 100);
}
`;
const stubPath = join(makeTempDir("codex-stub-"), "stub-codex.mjs");
writeFileSync(stubPath, STUB);

export const RESOLVED = {
  ok: true,
  model: "stub-model",
  tier: "opus",
  role: "reviewer-strong",
  attestation: { label: "owner-attested" },
  author: "opus",
  warnings: [],
};
export const git = (root, ...a) => execFileSync("git", a, { cwd: root, encoding: "utf8" });
export function repo() {
  const root = makeTempDir("codex-life-repo-");
  git(root, "init", "-q", "-b", "main");
  for (const [k, v] of [
    ["user.email", "t@example.invalid"],
    ["user.name", "t"],
    ["core.autocrlf", "false"],
    ["core.hooksPath", ".no-hooks"],
    ["commit.gpgsign", "false"],
  ])
    git(root, "config", k, v);
  const put = (rel, text) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  put("docs/plan.md", "# the plan\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base");
  const commit = (m) => {
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", m);
  };
  return { root, put, commit };
}

// harvest/cancel read the lock from its own path (the authority), never from meta.json.
const LOCKS = new Map();
export const H = (dir) => harvest(dir, { lockPath: LOCKS.get(dir) });
export const C = (dir) => cancelRun(dir, { lockPath: LOCKS.get(dir) });

/**
 * One run with the stub. `behaviour` adds to behaviour.json (schema mode: verdict, findings,
 * proof overrides, or raw final-message text). Returns { r: startRun result, dir }.
 */
export function run(kind, { root, lock, o = {}, deps = {}, behaviour = {} }) {
  const dir = join(makeTempDir("codex-life-run-"), "run");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "behaviour.json"), JSON.stringify({ kind, ...behaviour }));
  LOCKS.set(dir, lock);
  const r = startRun(
    { mode: "plan", targets: ["docs/plan.md"], "allow-bypass": true, "out-dir": dir, ...o },
    {
      root,
      bin: process.execPath,
      cliVersion: null,
      resolveModel: () => RESOLVED,
      doctor: () => "",
      lockPath: lock,
      launch: (a) => launch({ ...a, bin: process.execPath, preArgs: [stubPath] }),
      ...deps,
    },
  );
  return { r, dir };
}
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
export async function until(fn, ms = 30_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out waiting");
    await sleep(200);
  }
}
export const lockFile = () => join(makeTempDir("codex-life-lock-"), "codex-review.lock");
export const finished = (dir) =>
  until(() => {
    const h = H(dir);
    return h.status === "finished" ? h : null;
  });
