// Shared resolver + runner for Google's `bundletool` — the foundation the Android release-verification
// system (manifest gate, launch smoke, package audit) builds on. One job: hand callers a usable
// bundletool jar and the `java` to run it with, WITHOUT ever forcing a download when a jar is already
// present, and WITHOUT ever caching an unverified jar.
//
// DETECT-AND-PREFER (hard design rule). Resolution order:
//   (a) $BUNDLETOOL_JAR (from the single root .env) if the file exists      → source "env"
//   (b) the in-repo cache .playdreams/tools/bundletool.jar                  → source "cache"
//   (c) ONLY if neither: fetch the PINNED official release, verify its sha256
//       against BUNDLETOOL_SHA256, and cache it                            → source "fetched"
// Offline with no jar present is NOT a crash and NOT a silent pass — it returns a clear
// { ok:false, reason:"unverifiable" } so callers block the release with a real explanation.
//
// Split like android-toolchain.mjs: the resolution/verification logic is pure + injectable
// (existsFn / fetchImpl / writeFn / hashFn) so it is unit-tested with ZERO network; only the CLI wires
// in the real fs/fetch and the root .env.
import "./lib/script-run.mjs";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { resolveJdk } from "./android-toolchain.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { repoRoot as repoRootFrom } from "./paths.mjs";

// ── The integrity pin ──────────────────────────────────────────────────────────────────────────
// Version + sha256 are a TWO-PART pin: the fetch path downloads bundletool-all-<VERSION>.jar from
// google/bundletool's GitHub releases and REFUSES to cache it unless the bytes hash to
// BUNDLETOOL_SHA256 exactly. Bump BOTH together — get the new hash with
// `sha256sum bundletool-all-<v>.jar` (or `resolveBundletool` will fail closed with "hash-mismatch").
// 1.18.1 (released 2025-02-04) is the pin; sha verified against the official GitHub release asset.
export const BUNDLETOOL_VERSION = "1.18.1";
export const BUNDLETOOL_SHA256 = "675786493983787ffa11550bdb7c0715679a44e1643f3ff980a529e9c822595c";
export const BUNDLETOOL_URL = `https://github.com/google/bundletool/releases/download/${BUNDLETOOL_VERSION}/bundletool-all-${BUNDLETOOL_VERSION}.jar`;

// In-repo cache location (relative to the repo root). A ~32 MB downloaded binary — gitignored.
export const CACHED_JAR_REL = ".playdreams/tools/bundletool.jar";

const REPO_ROOT = repoRootFrom(import.meta.url);

// Absolute path to the in-repo cached jar, resolved against the repo root (NOT cwd) so it is stable
// no matter where the process was launched from.
export function defaultCachedJarPath(root = REPO_ROOT) {
  return path.join(root, CACHED_JAR_REL);
}

function sha256Hex(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

// Resolve the `java` executable bundletool runs under. Reuses android-toolchain's resolveJdk (JAVA_HOME
// → Android Studio JBR → Program Files\Java → macOS JBR); the binary is java.exe on Windows, java on
// POSIX. Falls back to bare "java" (found on PATH by spawn) when no JDK home is discoverable.
export function resolveJavaBin(
  env = process.env,
  existsFn = existsSync,
  platform = process.platform,
) {
  const jdk = resolveJdk(env, existsFn);
  if (jdk) {
    const bin = path.join(jdk, "bin", platform === "win32" ? "java.exe" : "java");
    if (existsFn(bin)) return bin;
  }
  return "java";
}

// Resolve a usable bundletool jar + the java to run it with. ASYNC (step (c) may fetch). Returns
//   { ok:true, jarPath, source:"env"|"cache"|"fetched", javaPath }
// on success, or { ok:false, reason, ... , javaPath } on failure. NEVER throws, NEVER caches an
// unverified jar. `env` is the primary arg; `opts` carries injectable deps for testing + tuning.
export async function resolveBundletool(env = process.env, opts = {}) {
  const {
    existsFn = existsSync,
    fetchImpl = fetch,
    writeFn = writeFileSync,
    mkdirFn = (d) => mkdirSync(d, { recursive: true }),
    hashFn = sha256Hex,
    jarPath = defaultCachedJarPath(),
    url = BUNDLETOOL_URL,
    expectedSha = BUNDLETOOL_SHA256,
    allowFetch = true,
    platform = process.platform,
    log = () => {},
  } = opts;

  const javaPath = resolveJavaBin(env, existsFn, platform);

  // (a) explicit env override wins — set + present.
  if (env.BUNDLETOOL_JAR && existsFn(env.BUNDLETOOL_JAR))
    return { ok: true, jarPath: env.BUNDLETOOL_JAR, source: "env", javaPath };

  // (b) the in-repo cache.
  if (existsFn(jarPath)) return { ok: true, jarPath, source: "cache", javaPath };

  // (c) neither present — fetch the pinned release, but only if fetching is allowed.
  if (!allowFetch)
    return {
      ok: false,
      reason: "unverifiable",
      message: `No bundletool jar (checked $BUNDLETOOL_JAR and ${jarPath}) and fetching is disabled.`,
      jarPath,
      url,
      javaPath,
    };

  log(`[bundletool] no jar found — fetching pinned ${BUNDLETOOL_VERSION} from ${url}`);
  let buf;
  try {
    const res = await fetchImpl(url, { redirect: "follow" });
    if (!res?.ok)
      return {
        ok: false,
        reason: "fetch-failed",
        message: `bundletool download failed: HTTP ${res ? res.status : "no response"}`,
        status: res ? res.status : undefined,
        url,
        javaPath,
      };
    buf = Buffer.from(await res.arrayBuffer());
  } catch (e) {
    // Network unreachable (offline) — cannot obtain OR verify a jar. Block, don't crash.
    return {
      ok: false,
      reason: "unverifiable",
      message: `bundletool fetch failed (offline?): ${e?.message ? e.message : String(e)}`,
      url,
      javaPath,
    };
  }

  // Verify BEFORE writing — a jar that fails the pin is never cached.
  const actual = hashFn(buf);
  if (actual !== expectedSha)
    return {
      ok: false,
      reason: "hash-mismatch",
      message: `bundletool sha256 mismatch — expected ${expectedSha}, got ${actual} (${buf.length} bytes). Refusing to cache.`,
      expected: expectedSha,
      actual,
      url,
      javaPath,
    };

  try {
    mkdirFn(path.dirname(jarPath));
    writeFn(jarPath, buf);
  } catch (e) {
    return {
      ok: false,
      reason: "cache-write-failed",
      message: `verified bundletool but could not cache it: ${e?.message ? e.message : String(e)}`,
      jarPath,
      javaPath,
    };
  }
  log(`[bundletool] verified + cached at ${jarPath} (${(buf.length / 1e6).toFixed(1)} MB)`);
  return { ok: true, jarPath, source: "fetched", javaPath };
}

// Run bundletool as `<java> -jar <jar> <args...>` and CAPTURE output (no inherited stdio, so callers
// can parse). Returns { code, stdout, stderr }. java is a real executable, so we spawn WITHOUT a shell
// and pass args directly — Node quotes them for CreateProcess, sidestepping cmd.exe's quote-stripping
// that mangles space-bearing paths (java, jar, .aab).
export function runBundletool(args, opts = {}) {
  const { jar, javaPath = "java", spawnImpl = spawnSync, cwd, maxBuffer = 1 << 26 } = opts;
  if (!jar) return { code: 1, stdout: "", stderr: "runBundletool: no jar provided" };
  const r = spawnImpl(javaPath, ["-jar", jar, ...(args || [])], {
    encoding: "utf8",
    maxBuffer,
    cwd,
  });
  const stderr = (r.stderr || "") + (r.error ? String(r.error.message || r.error) : "");
  return { code: typeof r.status === "number" ? r.status : 1, stdout: r.stdout || "", stderr };
}

// Thin convenience: resolve → `dump manifest --bundle <aab>`. Non-throwing, mirrors resolveBundletool's
// status shape. On success returns { ok:true, xml, source, jarPath, code, stdout, stderr }; on a
// resolution failure it passes the { ok:false, reason } straight through; on a run failure ok:false.
export async function dumpManifest(aabPath, opts = {}) {
  const env = opts.env || process.env;
  const resolved = await resolveBundletool(env, opts);
  if (!resolved.ok) return resolved;
  const r = runBundletool(["dump", "manifest", "--bundle", aabPath], {
    jar: resolved.jarPath,
    javaPath: resolved.javaPath,
    spawnImpl: opts.spawnImpl,
  });
  return {
    ok: r.code === 0,
    xml: r.stdout,
    source: resolved.source,
    jarPath: resolved.jarPath,
    ...r,
  };
}

// ── CLI ──────────────────────────────────────────────────────────────────────────────────────────
// node bundletool.mjs resolve            → resolve (may fetch) + print the status JSON; exit 0 iff ok
// node bundletool.mjs -- <bundletool args> → resolve, then proxy the args to bundletool; exit its code
async function main(argv) {
  loadEnvOrExit(REPO_ROOT); // honor $BUNDLETOOL_JAR / JAVA_HOME etc. from the single root .env
  const cmd = argv[0];

  if (cmd === "resolve" || cmd === undefined) {
    const status = await resolveBundletool(process.env, { log: (m) => console.error(m) });
    console.log(JSON.stringify(status, null, 2));
    process.exit(status.ok ? 0 : 1);
  }

  if (cmd === "--") {
    const resolved = await resolveBundletool(process.env, { log: (m) => console.error(m) });
    if (!resolved.ok) {
      console.error(JSON.stringify(resolved, null, 2));
      process.exit(1);
    }
    const r = runBundletool(argv.slice(1), { jar: resolved.jarPath, javaPath: resolved.javaPath });
    if (r.stdout) process.stdout.write(r.stdout);
    if (r.stderr) process.stderr.write(r.stderr);
    process.exit(r.code);
  }

  console.error(
    "usage:\n  node bundletool.mjs resolve\n  node bundletool.mjs -- <bundletool args>",
  );
  process.exit(2);
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(`[bundletool] ${e?.stack ? e.stack : e}`);
    process.exit(1);
  });
}
