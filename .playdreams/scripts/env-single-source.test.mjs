// @policy-test
// ONE config loader (requirement 1), as a check rather than a sentence (doctrine #8).
// Rule 1 — no second loader: outside ALLOWED, no module references a legacy loader
// (loadEnvLocalWins / loadEnvFile / readRawEnvValue) or reads a `.env` / `.env.local` file by a
// literal name. Rule 2 (below) — no unresolved read of a registered config key.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { KEY_LISTS } from "./lib/env-keys.mjs";
import { repoRoot } from "./paths.mjs";

const ROOT = repoRoot(import.meta.url);
const ROOTS = [".playdreams/scripts", ".playdreams/hooks", ".playdreams/engines"];
const SKIP_DIRS = new Set(["node_modules", "dist", "var", "templates", "code-templates"]);

export const ALLOWED = {
  ".playdreams/scripts/lib/env-layers.mjs": "the resolver itself",
  ".playdreams/scripts/jen-config.mjs":
    "deprecated delegates kept for installed projects' own tools",
  ".playdreams/scripts/env-sync.mjs": "reads .env for key NAMES only, never values",
  ".playdreams/scripts/lib/env-client-guard.mjs":
    "reads the PROTOTYPE's Vite .env files for client exposure — never harness config",
};

export function allModules() {
  const out = [];
  const walk = (dir, rel) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (SKIP_DIRS.has(e.name)) continue;
      const r = `${rel}/${e.name}`;
      if (e.isDirectory()) walk(join(dir, e.name), r);
      else if (e.name.endsWith(".mjs") && !e.name.endsWith(".test.mjs"))
        out.push({ path: r, src: readFileSync(join(dir, e.name), "utf8") });
    }
  };
  for (const r of ROOTS) walk(join(ROOT, r), r);
  return out;
}

const LOADER = /\b(loadEnvLocalWins|readRawEnvValue|loadEnvFile)\b/;
const READ_CALL = /\b(readFileSync|readFile|createReadStream|existsSync)\s*\(/g;
const ENV_LITERAL = /["'`][^"'`]*\.env(?:\.local)?["'`]/;
function argRegion(s, i) {
  let depth = 1;
  let j = i;
  for (; j < s.length && depth > 0; j++) {
    if (s[j] === "(") depth++;
    else if (s[j] === ")") depth--;
  }
  return s.slice(i, j);
}
export function loaderViolation(src) {
  if (LOADER.test(src)) return "references a legacy loader";
  for (const m of src.matchAll(READ_CALL))
    if (ENV_LITERAL.test(argRegion(src, m.index + m[0].length)))
      return `${m[1]}s a .env file by literal name`;
  return null;
}

const modules = allModules();

test("discovery is non-vacuous", () => {
  assert.ok(modules.length >= 300, `scanned only ${modules.length} modules`);
});

test("the rule fires on a second loader and passes a names-only read", () => {
  assert.ok(loaderViolation('import { loadEnvFile } from "./jen-config.mjs";'));
  assert.ok(loaderViolation('readFileSync(join(root, ".env.local"), "utf8")'));
  assert.equal(loaderViolation('readFileSync(join(root, ".env.example"), "utf8")'), null);
});

test("RULE 1: no second loader outside ALLOWED", () => {
  const bad = modules
    .filter((m) => !(m.path in ALLOWED))
    .map((m) => [m.path, loaderViolation(m.src)])
    .filter(([, why]) => why);
  assert.deepEqual(
    bad,
    [],
    "route config through lib/env-layers.mjs (resolveEnv / loadEnvInto / loadEnvOrExit)",
  );
});

test("ALLOWED entries exist", () => {
  for (const p of Object.keys(ALLOWED))
    assert.ok(existsSync(join(ROOT, p)), `${p} no longer exists`);
});

// Rule 2 — no unresolved config read. A module that reads a registered key directly
// (process.env.K, env.K, env["K"]) must either CALL the resolver itself, or be a library whose
// every listed entrypoint calls it (LIB_FED_BY_CALLER), or be an OS-level pre-check that a
// resolving child repeats (OS_PRECHECK). HONEST CEILING: this proves a resolver call exists in
// the file, not that it runs before every read; a library imported by an unlisted CLI still reads
// whatever that CLI loaded.
const RUNTIME_FLAG =
  /^(PLAYDREAMS_REFERENCE_|PLAYDREAMS_ACTOR$|PLAYDREAMS_LEAKAGE_CANARY_CONFIG$|PD_TEST_TMP_PREFIX$|HARNESS_ENGINE_AUTORECONCILE$|PLAYDREAMS_NO_HMR$|MCPWRAP_)/;
const CONFIG_KEYS = Object.values(KEY_LISTS)
  .flat()
  .filter((k) => !RUNTIME_FLAG.test(k) && k !== "PUBLISHER_ENV_FILE");
const RESOLVER_CALL = /\b(loadEnvOrExit|loadEnvInto|resolveEnv|presenceOf|loadJenConfig)\s*\(/;

const LIB_FED_BY_CALLER = {
  ".playdreams/scripts/android-toolchain.mjs": [
    "android-doctor",
    "bundletool",
    "export-android",
    "local-launch-smoke",
    "preflight",
    "device-perf",
  ],
  ".playdreams/scripts/companion-dns.mjs": ["companion-serve"],
  ".playdreams/scripts/lib/android-template-swap.mjs": ["android-template-replace"],
  ".playdreams/scripts/lib/capacitor-checks.mjs": ["capacitor-doctor"],
  ".playdreams/scripts/lib/companion-publish-async.mjs": ["companion-publish", "companion-serve"],
  ".playdreams/scripts/lib/build-verify-run.mjs": ["build-verify", "export-android", "export-ios"],
  ".playdreams/scripts/lib/feature-burst.mjs": ["feature-checks", "feature-reference"],
  ".playdreams/scripts/companion-registry.mjs": [
    "companion-publish",
    "companion-router",
    "companion-serve",
    "render-companion-site",
  ],
  ".playdreams/scripts/jen-generate.mjs": ["jen-generate-cli", "sprite-studio-image"],
  ".playdreams/scripts/lib/metrics-admob.mjs": ["metrics-pull"],
  ".playdreams/scripts/lib/metrics-ga4.mjs": ["metrics-pull"],
  ".playdreams/scripts/lib/metrics-play.mjs": ["metrics-pull"],
  ".playdreams/scripts/lib/preflight-ios-core.mjs": ["preflight-ios"],
  ".playdreams/scripts/lib/release-args.mjs": ["store-deploy"],
  ".playdreams/scripts/lib/release-commands.mjs": ["store-deploy"],
  ".playdreams/scripts/lib/release-plan.mjs": ["store-deploy"],
  ".playdreams/scripts/lib/release-upload.mjs": ["store-deploy"],
  ".playdreams/scripts/store-notes-only.mjs": ["store-deploy"],
  ".playdreams/scripts/sprite-studio-budget.mjs": [
    "sprite-studio-image",
    "sprite-studio-reconcile",
    "sprite-studio-scenario",
  ],
};
const OS_PRECHECK = {
  ".playdreams/scripts/lib/codex-doctor.mjs":
    "reports only whether OPENAI_API_KEY is set in the OS environment the codex child inherits (CODEX_KEEP keeps it from process.env, never from .env); the value is never read",
  ".playdreams/hooks/telemetry-flush.mjs":
    "a SessionStart fast path: OS-level HARNESS_TELEMETRY off/none with both share switches off skips spawning telemetry-sync, which resolves the full config itself",
};

export function readsConfigKey(src) {
  return CONFIG_KEYS.some((k) =>
    new RegExp(`\\b(?:process\\.)?env(?:\\.${k}\\b|\\[["']${k}["']\\])`).test(src),
  );
}

test("RULE 2: every direct config read is resolved (itself, by listed callers, or as an OS pre-check)", () => {
  const bad = modules
    .filter((m) => readsConfigKey(m.src))
    .filter(
      (m) =>
        !RESOLVER_CALL.test(m.src) && !(m.path in LIB_FED_BY_CALLER) && !(m.path in OS_PRECHECK),
    )
    .map((m) => m.path);
  assert.deepEqual(bad, []);
});

test("RULE 2: every LIB_FED_BY_CALLER entrypoint calls the resolver", () => {
  for (const [lib, callers] of Object.entries(LIB_FED_BY_CALLER))
    for (const c of callers) {
      const m = modules.find((x) => x.path === `.playdreams/scripts/${c}.mjs`);
      assert.ok(m, `${lib}: caller ${c} is not on disk`);
      assert.match(m.src, RESOLVER_CALL, `${lib}: caller ${c} does not call the resolver`);
    }
});
