// @policy-test
// THE EXECUTION BOUNDARY, AS A TEST (codex integration plan §2.5). It replaced a name-based ban
// ("no automatic surface may NAME the wrapper"), which protected a string rather than the
// boundary. What is tested now is what an automatic entrypoint can REACH:
//   1. a static import graph from every automatic entrypoint — hooks, .claude/settings.json and
//      engine settings commands, .githooks, .github/workflows, skills, contexts, package.json
//      scripts, and the scheduler's jobs — never reaches a paid launch function (startRun,
//      launch); owner commands (codex-review.mjs plan|code) do reach them;
//   2. runtime spawn spies: `models --refresh`, `compare` and `doctor` start only diagnostics
//      (`codex debug models`, `--version`, `doctor`, and the `where.exe codex` lookup on Windows).
// The evaluation runner (`compat.mjs models smoke`, plan Phase 5) does not exist yet; add it to PAID
// when it lands. Direct Codex CLI use is allowed for any purpose, outside this automatic boundary.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { repoRoot } from "./paths.mjs";

const ROOT = repoRoot(import.meta.url);
const S = ".playdreams/scripts";
// Paid launch functions, by module. "*" = every export of the module reaches a paid run.
export const PAID = {
  [`${S}/codex-review-run.mjs`]: ["startRun"],
  [`${S}/codex-review-launch.mjs`]: ["launch"],
  [`${S}/codex-review.mjs`]: ["*"],
};
const ALL = ["*"];

/** Every relative import of `src`: [{ spec, names }] — names ALL for namespace/default/dynamic. */
export function importsOf(src) {
  const out = [];
  const named = (clause) => {
    const b = /\{([^}]*)\}/.exec(clause);
    const rest = clause
      .replace(/\{[^}]*\}/, "")
      .replace(/,/g, " ")
      .trim();
    if (rest && rest !== "type") return ALL; // a default or namespace import
    return b
      ? b[1]
          .split(",")
          .map((n) =>
            n
              .trim()
              .split(/\s+as\s+/)[0]
              .trim(),
          )
          .filter(Boolean)
      : [];
  };
  for (const m of src.matchAll(
    /\b(?:import|export)\s+([\w$*\s{},]*?)\s*from\s*["'](\.[^"']+)["']/g,
  ))
    out.push({ spec: m[2], names: named(m[1]) });
  for (const m of src.matchAll(/\bimport\s*["'](\.[^"']+)["']/g))
    out.push({ spec: m[1], names: [] });
  for (const m of src.matchAll(/\b(?:import|require)\s*\(\s*["'`](\.[^"'`$]+)["'`]\s*\)/g))
    out.push({ spec: m[1], names: ALL });
  return out;
}

/** Does `file` (repo-relative) reach a PAID function through imports? Returns the path, or null. */
export function paidPath(file, { read, paid = PAID, seen = new Map() } = {}) {
  if (seen.has(file)) return seen.get(file);
  seen.set(file, null);
  if (paid[file]?.includes("*")) {
    seen.set(file, [file]);
    return [file];
  }
  const src = read(file);
  if (src == null) return null;
  for (const { spec, names } of importsOf(src)) {
    const dep = relative(ROOT, resolve(ROOT, dirname(file), spec)).replaceAll("\\", "/");
    const fns = paid[dep];
    if (fns && (names === ALL || names.some((n) => fns.includes(n)))) {
      seen.set(file, [file, `${dep}#${names === ALL ? "*" : names.join(",")}`]);
      return seen.get(file);
    }
    const via = paidPath(dep, { read, paid, seen });
    if (via) {
      seen.set(file, [file, ...via]);
      return seen.get(file);
    }
  }
  return null;
}

const readRepo = (rel) => {
  try {
    return readFileSync(join(ROOT, rel), "utf8");
  } catch {
    return null;
  }
};
const walk = (rel, keep, out = []) => {
  const abs = join(ROOT, rel);
  if (!existsSync(abs)) return out;
  if (!statSync(abs).isDirectory()) {
    if (keep(rel)) out.push(rel);
    return out;
  }
  for (const e of readdirSync(abs, { withFileTypes: true }))
    if (e.name !== "node_modules") walk(`${rel}/${e.name}`, keep, out);
  return out;
};
const SCRIPT_REF = /(?:\.playdreams|harness-dev)\/[\w./-]+\.mjs/g;
const refsIn = (rels) =>
  rels.flatMap((r) => [...(readRepo(r) ?? "").matchAll(SCRIPT_REF)].map((m) => m[0]));

/** Every automatic entrypoint module, grouped by surface. */
export function automaticEntrypoints() {
  const notTest = (p) => p.endsWith(".mjs") && !p.endsWith(".test.mjs");
  const text = (p) => /\.(?:md|json|ya?ml|mjs|sh)$/.test(p) || !p.includes(".", p.lastIndexOf("/"));
  const engineSettings = walk(".playdreams/engines", (p) => p.endsWith("/settings.json"));
  return {
    hooks: walk(".playdreams/hooks", notTest),
    settings: refsIn([".claude/settings.json", ...engineSettings]),
    // The shipped hooks plus the dev-only ones they delegate to (absent outside the dev repo).
    githooks: refsIn([...walk(".githooks", text), ...walk("harness-dev/githooks", text)]),
    workflows: refsIn(walk(".github/workflows", (p) => /\.ya?ml$/.test(p))),
    skillsAndContexts: refsIn([
      ...walk(".playdreams/skills", text),
      ...walk(".playdreams/contexts", text),
      ...walk(".playdreams/personas", text),
    ]),
    packageScripts: refsIn(["package.json"]),
    scheduler: [`${S}/refresh-scheduler.mjs`, `${S}/tool-refresh-jobs.mjs`],
  };
}

test("importsOf reads named, namespace, default, re-export and dynamic imports", () => {
  const src = [
    'import { a, b as c } from "./x.mjs";',
    'import * as ns from "./y.mjs";',
    'import def from "./z.mjs";',
    'export { launch } from "./l.mjs";',
    'import "./side.mjs";',
    'const m = await import("./dyn.mjs");',
    'import { readFileSync } from "node:fs";',
  ].join("\n");
  assert.deepEqual(importsOf(src), [
    { spec: "./x.mjs", names: ["a", "b"] },
    { spec: "./y.mjs", names: ALL },
    { spec: "./z.mjs", names: ALL },
    { spec: "./l.mjs", names: ["launch"] },
    { spec: "./side.mjs", names: [] },
    { spec: "./dyn.mjs", names: ALL },
  ]);
});

test("paidPath follows the graph: a paid name taints, a harmless name from the same module does not", () => {
  const files = {
    "a.mjs": 'import { resolveBin } from "./launch.mjs";',
    "b.mjs": 'import { helper } from "./c.mjs";',
    "c.mjs": 'import { launch } from "./launch.mjs";\nexport const helper = 1;',
    "d.mjs": 'const m = await import("./launch.mjs");',
    "launch.mjs": "export function launch() {}",
  };
  const opts = { read: (f) => files[f] ?? null, paid: { "launch.mjs": ["launch"] } };
  assert.equal(paidPath("a.mjs", opts), null);
  assert.deepEqual(paidPath("b.mjs", opts), ["b.mjs", "c.mjs", "launch.mjs#launch"]);
  assert.ok(paidPath("d.mjs", { ...opts, seen: new Map() }));
});

test("no automatic entrypoint can reach startRun, launch or the wrapper CLI", () => {
  const groups = automaticEntrypoints();
  const all = [...new Set(Object.values(groups).flat())];
  assert.ok(groups.hooks.length > 40, `scanned ${groups.hooks.length} hooks`);
  assert.ok(groups.settings.length > 0, "settings scanned");
  assert.ok(walk(".githooks", () => true).length > 0, "githooks scanned");
  assert.ok(groups.workflows.length > 0, "the CI workflow's script commands are scanned");
  const seen = new Map();
  const reached = all
    .map((f) => paidPath(f, { read: readRepo, seen }))
    .filter(Boolean)
    .map((p) => p.join(" -> "));
  assert.deepEqual(
    reached,
    [],
    `automatic entrypoints that reach a paid Codex launch:\n${reached.join("\n")}`,
  );
});

test("owner commands DO reach the paid launch (the graph is not vacuous)", () => {
  assert.ok(paidPath(`${S}/codex-review.mjs`, { read: readRepo }));
  assert.deepEqual(
    paidPath(`${S}/codex-review-run.mjs`, {
      read: readRepo,
      paid: { [`${S}/codex-review-launch.mjs`]: ["launch"] },
    }),
    [
      `${S}/codex-review-run.mjs`,
      `${S}/codex-review-launch.mjs#buildArgv,launch,readDoctor,resolveBin,sandboxPlan`,
    ],
  );
  // The models subcommands import resolveBin/readDoctor only — diagnostics, not a launch.
  assert.equal(paidPath(`${S}/codex-review-models.mjs`, { read: readRepo }), null);
  // Harvest and --cancel supervise and kill a launched run; they can never start one.
  assert.equal(paidPath(`${S}/codex-review-harvest.mjs`, { read: readRepo }), null);
});

// ── runtime spawn spies ──────────────────────────────────────────────────────
const DIAGNOSTIC = [
  /\bwhere(?:\.exe)?"?\s+"?codex"?$/i,
  /\s"?--version"?$/,
  /\sdebug"?\s+"?models"?$/,
  /\s"?doctor"?$/,
];

test("models --refresh, compare and doctor spawn only diagnostics", async () => {
  const cp = await import("node:child_process");
  const { syncBuiltinESMExports } = await import("node:module");
  const calls = [];
  // A real (empty) file, so command resolution reaches the spawn the spy records; never executed.
  const fakeBin = join(makeTempDir("codex-boundary-bin-"), "codex.exe");
  writeFileSync(fakeBin, "");
  const names = ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"];
  const saved = Object.fromEntries(names.map((n) => [n, cp.default[n]]));
  const fake = (n) => (file, args) => {
    const line = [file, ...(Array.isArray(args) ? args : [])].join(" ");
    calls.push(line);
    if (n === "spawnSync") return { status: 0, stdout: "", stderr: "" };
    if (/where/i.test(line)) return `${fakeBin}\r\n`;
    return /--version/.test(line) ? "codex-cli 0.164.0\n" : "";
  };
  for (const n of names) cp.default[n] = fake(n);
  syncBuiltinESMExports();
  const root = makeTempDir("codex-boundary-");
  const home = makeTempDir("codex-boundary-home-");
  const put = (rel, data) => {
    const p = join(root, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, JSON.stringify(data));
  };
  const prev = { home: process.env.CODEX_HOME, bin: process.env.CODEX_BIN };
  process.env.CODEX_HOME = home;
  // Windows exercises the real `where.exe codex` lookup; elsewhere resolveBin takes CODEX_BIN.
  if (process.platform === "win32") delete process.env.CODEX_BIN;
  else process.env.CODEX_BIN = fakeBin;
  try {
    put(".playdreams/tool-compat.json", { serial: 1, tools: {}, models: { codex: {} } });
    const { modelsMain } = await import("./codex-review-models.mjs");
    const print = () => {};
    const per = {};
    for (const args of [["--refresh"], ["compare", "m-a", "m-b"], ["doctor"]]) {
      const from = calls.length;
      await modelsMain(args, { root, print });
      per[args[0]] = calls.slice(from);
    }
    assert.deepEqual(per.compare, [], "compare spawns nothing");
    assert.ok(
      per["--refresh"].some((c) => /debug\s+"?models/.test(c)),
      `refresh ran debug models: ${JSON.stringify(per)}`,
    );
    assert.ok(
      per.doctor.some((c) => /doctor"?$/.test(c)),
      "doctor read codex doctor",
    );
    const bad = calls.filter((c) => !DIAGNOSTIC.some((re) => re.test(c)));
    assert.deepEqual(bad, [], "only diagnostics may be spawned");
    assert.ok(!calls.some((c) => /\b(?:exec|review|resume|fork)\b/.test(c.split(/[\\/]/).pop())));
  } finally {
    for (const n of names) cp.default[n] = saved[n];
    syncBuiltinESMExports();
    if (prev.home === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = prev.home;
    if (prev.bin === undefined) delete process.env.CODEX_BIN;
    else process.env.CODEX_BIN = prev.bin;
  }
});
