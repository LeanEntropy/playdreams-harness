import "./lib/script-run.mjs";
// gdk-screen — fetch one pd-gdk screenshot into the local cache and print its absolute path.
//
//   node .playdreams/scripts/gdk-screen.mjs <url> [--root <dir>]
//
// Exit 0: stdout is the absolute path under .playdreams/.cache/pd-gdk/screens/ (an existing cached
// file is reused without a request). Exit 1: the URL was rejected (nothing fetched) or the server
// did not answer 200 (a redirect counts as a failure). Exit 2: no PD key (the stderr line names the
// fix). The URL must be on the pd-gdk origin from playdreams-mcp/hosted-upstreams.json, which must
// itself be a canonical PlayDreams origin; the key is sent only after every check passes, with
// `redirect: "error"`.
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tmpPathFor } from "./lib/pd-key-file.mjs";
import { fixLine } from "./lib/pd-key-reasons.mjs";
import { resolvePdKey } from "./lib/pd-key-resolve.mjs";
import { assertPdOrigin, pdOriginOf } from "./lib/pd-origins.mjs";
import { escapesDir } from "./lib/win-cmd.mjs";
import { readUpstreams } from "./playdreams-mcp/hosted-support.mjs";
import { EXIT } from "./verdict.mjs";

const SERVER = "pd-game-design-knowledge";
const PATH_RE = /^\/screens\/v\/([A-Za-z0-9.+-]+)\/([a-z0-9/._-]+\.webp)$/;
const CACHE_REL = [".playdreams", ".cache", "pd-gdk", "screens"];

const no = (reason) => ({ ok: false, reason });

/** Every §6.5 check, pure: scheme, exact origin, no userinfo/port/query, the screen path shape. */
export function checkScreenUrl(url, origin) {
  if (typeof url !== "string" || typeof origin !== "string" || !origin) return no("no URL");
  if (/[%\\\s]/.test(url)) return no("percent-encoding, backslashes and spaces are not allowed");
  let u;
  try {
    u = new URL(url);
  } catch {
    return no("not a URL");
  }
  if (u.protocol !== "https:") return no("only https is allowed");
  if (u.username || u.password) return no("credentials in the URL are not allowed");
  // `new URL` drops a default port (:443), so the raw authority is checked too.
  const authority = url.slice(url.indexOf("//") + 2).split(/[/?#]/)[0];
  if (u.port || authority.includes(":") || authority.includes("@"))
    return no("an explicit port is not allowed");
  if (u.origin !== origin) return no(`not the pd-gdk origin (${origin})`);
  if (u.search || u.hash || url.includes("?") || url.includes("#"))
    return no("query strings and fragments are not allowed");
  // The raw string must already be in normal form: `new URL` resolves `..` and lowercases hosts.
  if (url !== `${origin}${u.pathname}`) return no("the URL is not in normal form");
  const m = PATH_RE.exec(u.pathname);
  if (!m) return no("not a /screens/v/<version>/<path>.webp URL");
  const [, version, rel] = m;
  const segs = [version, ...rel.split("/")];
  if (segs.some((s) => s === "" || s === "." || s === ".."))
    return no("empty or dot path segments are not allowed");
  return { ok: true, version, rel };
}

/** <root>/.playdreams/.cache/pd-gdk/screens/<version>/<rel>, or null if it would leave <version>/. */
export function cachePathFor(root, version, rel) {
  if (typeof version !== "string" || typeof rel !== "string" || !version || !rel) return null;
  if (/[/\\]/.test(version) || version === "." || version === "..") return null;
  // Pinned to the version's own directory (inside screens/ a fortiori).
  const base = resolve(root, ...CACHE_REL, version);
  const out = resolve(base, rel);
  const r = relative(base, out);
  if (!r || escapesDir(r)) return null;
  return out;
}

/**
 * The canonical origin of the project's pd-game-design-knowledge upstream, or null when there is
 * none or it is not a PlayDreams origin (plan §10: the key goes nowhere else). No env var overrides
 * it; tests inject `fetchFn`. `_env` is kept for the call shape.
 */
export function pdGdkOrigin(root, _env = process.env) {
  return pdOriginOf(readUpstreams(root).find((u) => u.server === SERVER)?.url);
}

function parseArgs(argv) {
  const out = { url: null, root: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--root") out.root = argv[++i] ?? null;
    else if (!out.url) out.url = argv[i];
    else throw new Error(`unexpected argument: ${argv[i]}`);
  }
  if (!out.url) throw new Error("usage: gdk-screen.mjs <url> [--root <dir>]");
  return out;
}

/** The CLI core; returns the exit code. Every check runs before fetchFn is called. */
export async function runCli({
  argv = process.argv.slice(2),
  root,
  env = process.env,
  fetchFn = fetch,
  stdout = process.stdout,
  stderr = process.stderr,
} = {}) {
  const fail = (code, reason) => {
    stderr.write(`[gdk-screen] ${reason}\n`);
    return code;
  };
  let args;
  try {
    args = parseArgs(argv);
  } catch (e) {
    return fail(EXIT.fail, e.message);
  }
  const dir = resolve(args.root ?? root ?? process.cwd());
  const origin = pdGdkOrigin(dir, env);
  if (!origin)
    return fail(
      EXIT.fail,
      `no ${SERVER} url in .playdreams/scripts/playdreams-mcp/hosted-upstreams.json`,
    );
  const checked = checkScreenUrl(args.url, origin);
  if (!checked.ok) return fail(EXIT.fail, `rejected: ${checked.reason}`);
  const out = cachePathFor(dir, checked.version, checked.rel);
  if (!out) return fail(EXIT.fail, "rejected: the cache path would leave the cache directory");
  if (existsSync(out)) {
    stdout.write(`${out}\n`);
    return EXIT.pass;
  }
  const { key } = resolvePdKey({ root: dir, osEnv: env });
  if (!key) return fail(EXIT.unverifiable, `no PD key. Fix: ${fixLine("missing")}`);
  try {
    assertPdOrigin(args.url);
  } catch (e) {
    return fail(EXIT.fail, e.message);
  }
  let res;
  try {
    res = await fetchFn(args.url, {
      redirect: "error",
      headers: { Authorization: `Bearer ${key}`, Accept: "image/webp" },
    });
  } catch (e) {
    return fail(EXIT.fail, `request failed: ${e?.message ?? e}`);
  }
  if (res.status !== 200) {
    const why = res.status >= 300 && res.status < 400 ? " (redirects are not followed)" : "";
    return fail(EXIT.fail, `HTTP ${res.status}${why}`);
  }
  const body = Buffer.from(await res.arrayBuffer());
  mkdirSync(dirname(out), { recursive: true });
  const tmp = tmpPathFor(out);
  try {
    writeFileSync(tmp, body);
    renameSync(tmp, out);
  } catch (e) {
    rmSync(tmp, { force: true });
    return fail(EXIT.fail, `could not write the cache file: ${e.message}`);
  }
  stdout.write(`${out}\n`);
  return EXIT.pass;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(resolve(entry)).href) {
  // The project root from this file's location unless --root names one.
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  process.exitCode = await runCli({ root });
}
