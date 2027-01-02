// The 3D viewer runtime's transport (plan 2026-12-09 §4.1a): where the pinned three.js files come
// from and how one file is fetched. Every byte is checked against the inventory's size and sha256
// before it is renamed into the cache; the source is never trusted.
//
//   sourcesOf(home, cfg?) -> [{ kind: "https", base } | { kind: "dir", root }]
//     artStudio.viewerRuntime { mirror: "https://…" } replaces the CDNs; { dir: "<project-relative>" }
//     copies from a folder inside the project (no links, not under .playdreams/ or .git/).
//   fetchOne(source, file, destAbs, { fetchImpl, signal, onBytes }) -> Promise<void>
//     Throws { code: "OFFLINE" | "BAD_HASH" | "TOO_BIG" | "HTTP" | "REDIRECT" | "MISSING" }.
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { escapesDir } from "./lib/win-cmd.mjs";

export const VERSION_PATH = (version) => `three@${version}`;
export const DEFAULT_BASES = (version) => [
  `https://cdn.jsdelivr.net/npm/${VERSION_PATH(version)}/`,
  `https://unpkg.com/${VERSION_PATH(version)}/`,
];
const DEFAULT_HOSTS = new Set(["cdn.jsdelivr.net", "unpkg.com"]);
const UA = "playdreams-studio";
const FILE_TIMEOUT_MS = 30_000;
const MAX_HOPS = 3;
const OFFLINE_CODES = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
  "CERT_HAS_EXPIRED",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
]);

const fail = (code, message) => Object.assign(new Error(message), { code });

function readConfig(home) {
  try {
    return JSON.parse(fs.readFileSync(join(home, ".playdreams", "config.json"), "utf8"));
  } catch {
    return {};
  }
}

/** A project-relative folder that may hold the runtime layout, or null when it is unsafe. */
function safeDir(home, rel) {
  if (typeof rel !== "string" || !rel || isAbsolute(rel)) return null;
  const abs = resolve(home, rel);
  const r = relative(home, abs);
  if (!r || escapesDir(r)) return null;
  const first = r.split(sep)[0];
  if (first === ".playdreams" || first === ".git") return null;
  try {
    if (fs.lstatSync(abs).isSymbolicLink() || fs.realpathSync(abs) !== abs) return null;
  } catch {
    return null;
  }
  return abs;
}

export function sourcesOf(home, version, cfg = readConfig(home)) {
  const o = cfg?.artStudio?.viewerRuntime;
  if (o && typeof o === "object") {
    if (typeof o.dir === "string") {
      const root = safeDir(home, o.dir);
      return root ? [{ kind: "dir", root }] : [];
    }
    if (typeof o.mirror === "string") {
      try {
        const u = new URL(o.mirror);
        if (u.protocol !== "https:") return [];
        return [
          { kind: "https", base: u.href.endsWith("/") ? u.href : `${u.href}/`, host: u.host },
        ];
      } catch {
        return [];
      }
    }
  }
  return DEFAULT_BASES(version).map((base) => ({ kind: "https", base, host: new URL(base).host }));
}

const causeCode = (e) => e?.cause?.code ?? e?.code ?? e?.cause?.cause?.code;

async function open(url, source, { fetchImpl, signal }) {
  let at = url;
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    let r;
    try {
      r = await fetchImpl(at, { redirect: "manual", signal, headers: { "User-Agent": UA } });
    } catch (e) {
      if (signal?.aborted) throw fail("ABORTED", "aborted");
      throw fail(
        OFFLINE_CODES.has(causeCode(e)) || e?.name === "TypeError" ? "OFFLINE" : "HTTP",
        String(e?.message ?? e),
      );
    }
    if (r.status >= 300 && r.status < 400) {
      const loc = r.headers.get("location");
      let next;
      try {
        next = new URL(loc, at);
      } catch {
        throw fail("REDIRECT", "a bad redirect");
      }
      if (
        next.protocol !== "https:" ||
        !(next.host === source.host || DEFAULT_HOSTS.has(next.host))
      )
        throw fail("REDIRECT", "a redirect off the allowed https hosts");
      at = next.href;
      continue;
    }
    if (!r.ok) throw fail("HTTP", `HTTP ${r.status}`);
    return r;
  }
  throw fail("REDIRECT", "too many redirects");
}

/** Streams to `<dest>.part`, hashing; aborts past the pinned size; renames only on an exact match. */
async function intoCache(chunks, file, destAbs, onBytes) {
  fs.mkdirSync(dirname(destAbs), { recursive: true });
  const part = `${destAbs}.part`;
  const h = createHash("sha256");
  const fd = fs.openSync(part, "w");
  let n = 0;
  try {
    for await (const c of chunks) {
      const b = Buffer.from(c);
      n += b.length;
      if (n > file.bytes) throw fail("TOO_BIG", `${file.path} is larger than pinned`);
      h.update(b);
      fs.writeSync(fd, b);
      onBytes?.(b.length);
    }
  } catch (e) {
    fs.closeSync(fd);
    fs.rmSync(part, { force: true });
    throw e;
  }
  fs.closeSync(fd);
  if (n !== file.bytes || h.digest("hex") !== file.sha256) {
    fs.rmSync(part, { force: true });
    throw fail("BAD_HASH", `${file.path} does not match its pinned hash`);
  }
  fs.renameSync(part, destAbs);
}

async function* fromDir(root, file) {
  const abs = join(root, ...file.path.split("/"));
  const st = fs.lstatSync(abs, { throwIfNoEntry: false });
  if (!st?.isFile()) throw fail("MISSING", `${file.path} is not in the runtime folder`);
  if (st.size > file.bytes) throw fail("TOO_BIG", `${file.path} is larger than pinned`);
  yield fs.readFileSync(abs);
}

export async function fetchOne(source, file, destAbs, { fetchImpl = fetch, signal, onBytes } = {}) {
  if (source.kind === "dir") return intoCache(fromDir(source.root, file), file, destAbs, onBytes);
  const timer = AbortSignal.timeout(FILE_TIMEOUT_MS);
  const both = signal ? AbortSignal.any([signal, timer]) : timer;
  const r = await open(`${source.base}${file.path}`, source, { fetchImpl, signal: both });
  const declared = Number(r.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > file.bytes)
    throw fail("TOO_BIG", `${file.path} is larger than pinned`);
  if (!r.body) throw fail("HTTP", "an empty response");
  return intoCache(r.body, file, destAbs, onBytes);
}
