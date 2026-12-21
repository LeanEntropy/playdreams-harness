// The web client-exposure guard (requirement 9). Three layers, in the order a build meets them:
//  1. SCRUB — every harness-spawned child (dev server, build, preview) already gets an environment
//     with the secret registry removed (lib/env-child.mjs), so vite.config's `define`, `loadEnv` or
//     `$VAR` expansion sees `undefined` for any secret. Always on, publisher file or not (OD3).
//  2. PRE-CHECK (dev server, smoke, build, deploy) — every client-prefixed key Vite would serve is
//     dotenv-EXPANDED (multi-hop, defaults) over the prototype's env files and the child env; it may
//     not reach a secret name or resolve to a value containing a secret value. vite.config is
//     resolved by the prototype's OWN Vite in a scrubbed child (lib/vite-resolve.mjs): envPrefix,
//     envDir, define and Vite's own loadEnv result are checked concretely. Without a resolvable
//     Vite the config check fails closed (lib/vite-config-check.mjs).
//  3. SCAN — the build output may not contain a resolved secret value of 8+ characters, raw or
//     JSON-escaped, base64/base64url (any byte alignment) or URI-encoded, before any harness smoke,
//     capture or deploy uses it.
// RESIDUALS (stated, not covered): a value split into fragments and concatenated (or otherwise
// transformed: XOR, reversed, hex) in the output; values shorter than 8 characters; builds run by hand outside
// the harness (use `env-run --web` or `env-bundle-scan`); Godot/Unity web exports unless someone
// runs env-bundle-scan on them. Findings carry key NAMES and relative FILES only.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { childEnv } from "./env-child.mjs";
import { classOf, isClientExposed, isSecretKey } from "./env-keys.mjs";
import { EnvConfigError, resolveEnv } from "./env-layers.mjs";
import { mainCheckoutRootFs } from "./env-worktree.mjs";
import { checkViteConfigFallback } from "./vite-config-check.mjs";
import { expandKey, loadViteFiles } from "./vite-env.mjs";
import { checkResolvedVite, resolveViteConfig } from "./vite-resolve.mjs";

export const clientChildEnv = ({ base = process.env, extra = {}, result } = {}) =>
  childEnv({ keep: [], base, extra, result });

// Only SECRET keys and names the publisher file declares (unclassified) are looked for: a non-secret
// publisher value (a URL, a `true` flag) may legitimately appear in a bundle (plan correction C16).
export const scanNames = (result) =>
  [...result.scrub].filter((n) => isSecretKey(n) || classOf(n) === "unclassified");

function secretValues(result, minLength) {
  const out = [];
  for (const name of scanNames(result)) {
    const v = result.env?.[name];
    if (typeof v === "string" && v.length >= minLength) out.push([name, v]);
  }
  return out;
}

// Every client-exposed key Vite would serve for `mode` is EXPANDED with dotenv-expand semantics over
// the mode's files and the (scrubbed) env the dev server receives, then flagged if any name it
// reaches — directly, multi-hop or through a default — is a secret, or if its resolved value contains
// a secret value. vite.config.* is inspected statically (lib/vite-config-check.mjs).
export function checkClientExposure({
  result,
  dir,
  mode = "production",
  command = "serve",
  fs = nodeFs,
  env = clientChildEnv({ result }),
  viteResolve = (d, m) => resolveViteConfig(d, m, { scrub: result.scrub, command }),
}) {
  const findings = [];
  const values = secretValues(result, 8);
  const names = new Set(scanNames(result));
  let entries = [];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    /* no dir, no config */
  }
  const configs = entries.filter((n) => /^vite\.config\.[cm]?[jt]s$/.test(n));
  // PRIMARY: the prototype's own Vite resolves the real config. FALLBACK: fail-closed text check.
  const resolved = viteResolve(dir, mode);
  const prefixes = [];
  if (resolved) {
    findings.push(...checkResolvedVite(resolved, dir, { names, values, forms: encodedForms }));
    prefixes.push(...(resolved.envPrefix ?? []).filter((p) => typeof p === "string" && p));
  } else
    for (const f of configs)
      findings.push(...checkViteConfigFallback(fs.readFileSync(nodePath.join(dir, f), "utf8"), f));
  const exposed = (k) => isClientExposed(k) || prefixes.some((p) => k.startsWith(p));
  const { parsed, fileOf } = loadViteFiles(dir, mode, fs);
  const keys = new Set([...Object.keys(parsed), ...Object.keys(env)].filter(exposed));
  for (const key of keys) {
    const { value, refs } = expandKey(key, { parsed, env });
    const file = fileOf[key] ?? "the dev-server environment";
    const ref = [...refs].find((n) => names.has(n));
    const hit = values.find(([, v]) => value.includes(v));
    if (ref) findings.push({ key, file, reason: `references ${ref}` });
    else if (hit) findings.push({ key, file, reason: `resolves to the value of ${hit[0]}` });
  }
  return findings;
}

const SCANNED = /\.(js|mjs|cjs|css|html?|json|map|txt|svg|xml|webmanifest|wasm|pck)$/i;

// base64 of `v` as it appears inside ANY base64 blob: one needle per byte alignment (0–2 bytes
// before it), keeping only the characters encoded from `v`'s bytes alone. Standard and url alphabets.
function base64Needles(v) {
  const out = [];
  const bytes = Buffer.from(v);
  for (let k = 0; k < 3; k++) {
    const enc = Buffer.concat([Buffer.alloc(k), bytes])
      .toString("base64")
      .replace(/=+$/, "");
    const needle = enc.slice(k ? 4 : 0, Math.floor((k + bytes.length) / 3) * 4);
    if (needle.length >= 8) out.push(needle, needle.replaceAll("+", "-").replaceAll("/", "_"));
  }
  return out;
}

// Every form a bundler plausibly emits a value in: raw, JSON-escaped, base64/base64url (btoa,
// Buffer), URI-encoded. NOT covered: a value split into fragments and concatenated at runtime.
export function encodedForms(v) {
  const forms = [v, JSON.stringify(v).slice(1, -1), ...base64Needles(v)];
  for (const enc of [encodeURIComponent, encodeURI])
    try {
      forms.push(enc(v));
    } catch {
      /* lone surrogate: not encodable, so not emitted that way either */
    }
  return [...new Set(forms)];
}

export function scanBuildOutput({ result, outDir, minLength = 8, fs = nodeFs }) {
  const needles = [];
  for (const [name, v] of secretValues(result, minLength))
    for (const form of encodedForms(v)) needles.push([name, form]);
  const hits = new Map();
  let filesScanned = 0;
  const walk = (dir) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = nodePath.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (SCANNED.test(e.name)) {
        filesScanned++;
        const body = fs.readFileSync(p).toString("latin1");
        const file = nodePath.relative(outDir, p).replaceAll("\\", "/");
        for (const [key, v] of needles)
          if (body.includes(v)) hits.set(`${key}\0${file}`, { key, file });
      }
    }
  };
  walk(outDir);
  return { findings: [...hits.values()], filesScanned, valuesSought: needles.length };
}

// Resolve harness config for a web project from its WORKSPACE root — never from the prototype dir,
// whose .env* files belong to Vite — then run the pre-check.
const defaultResolve = (dir) =>
  resolveEnv({ root: mainCheckoutRootFs(dir, undefined, () => {}) ?? dir, warn: () => {} });

// Every (command, mode) the caller will run is checked; a config may branch on either. Naming
// neither checks all three a web prototype runs: dev (serve/development), preview
// (serve/production) and build (build/production).
export const ALL_COMBOS = [
  { command: "serve", mode: "development" },
  { command: "serve", mode: "production" },
  { command: "build", mode: "production" },
];

export function clientGuard(dir, { mode, command, resolve = defaultResolve } = {}) {
  const combos =
    mode || command ? [{ command: command ?? "serve", mode: mode ?? "production" }] : ALL_COMBOS;
  let result;
  try {
    result = resolve(dir);
  } catch (e) {
    if (!(e instanceof EnvConfigError)) throw e;
    return { ok: false, error: `[env] ${e.message}` };
  }
  const seen = new Set();
  const findings = combos
    .flatMap((c) => checkClientExposure({ result, dir, ...c }))
    .filter((f) => {
      const k = `${f.key} ${f.file} ${f.reason}`;
      return !seen.has(k) && seen.add(k);
    });
  if (!findings.length) return { ok: true, result };
  return {
    ok: false,
    result,
    error: `[env] CLIENT EXPOSURE — ${findings.map((f) => `${f.key} in ${f.file}: ${f.reason}`).join("; ")}`,
  };
}
