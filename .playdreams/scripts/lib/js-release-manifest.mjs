// The record of one web build: every file with its size and SHA-256, plus the two size budgets.
// `verify` compares a folder with this record just before an upload.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { gzipSync } from "node:zlib";
import { escapesDir } from "./win-cmd.mjs";

const KB = 1024;
const MB = KB * KB;
const SHOW = 5;

/** Every file under `dir`: [{ path, bytes, sha256 }], sorted. `skip` names top-level folders. */
export function listSite(dir, { skip = [] } = {}) {
  const out = [];
  const walk = (rel) => {
    for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
      if (!rel && skip.includes(e.name)) continue;
      const path = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path);
      else {
        const body = readFileSync(join(dir, path));
        out.push({
          path,
          bytes: body.length,
          sha256: createHash("sha256").update(body).digest("hex"),
        });
      }
    }
  };
  walk("");
  return out.sort((a, b) => (a.path < b.path ? -1 : 1));
}

/** How `dir` differs from the recorded files, as messages. Empty means identical. */
export function compareSite(dir, recorded) {
  const now = new Map(listSite(dir).map((f) => [f.path, f.sha256]));
  const out = [];
  for (const f of recorded) {
    if (!now.has(f.path)) out.push(`missing: ${f.path}`);
    else if (now.get(f.path) !== f.sha256) out.push(`changed: ${f.path}`);
    now.delete(f.path);
  }
  for (const path of now.keys()) out.push(`extra: ${path}`);
  return out;
}

// Addresses that a host answers itself, so they are never in the build.
const FROM_HOST = /^\/(?:_vercel|\.netlify|cdn-cgi)\//;

// The scripts the page loads before anything else: <script src> and <link rel="modulepreload">.
// Comments and whole script elements are read as one piece each, the way a browser does, so text
// inside one is never taken for a tag. An address with a scheme is not a file of the build.
function firstLoad(html) {
  const refs = [];
  const pieces = /<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?(?:<\/script|$)|<link\b[^>]*>/gi;
  for (const [piece] of html.matchAll(pieces)) {
    const tag = /^<\w[^>]*>/.exec(piece)?.[0];
    if (!tag) continue;
    const attr = (name) => {
      const value = `\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`;
      return new RegExp(value, "i").exec(tag)?.slice(1).find(Boolean);
    };
    const ref = /^<script/i.test(tag)
      ? attr("src")
      : attr("rel")?.toLowerCase() === "modulepreload" && attr("href");
    if (ref && !/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(ref)) refs.push(ref);
  }
  return [...new Set(refs)];
}

// A page that loads a file the build does not hold is broken. → { path, body } or { problem }
function readRef(dir, ref, base) {
  try {
    const clean = decodeURIComponent(ref.split(/[?#]/)[0]);
    const path = clean.startsWith(base) ? clean.slice(base.length) : clean.replace(/^\.?\//, "");
    const file = join(dir, path);
    if (!escapesDir(relative(dir, file))) return { path, body: readFileSync(file) };
  } catch {
    /* reported below */
  }
  return {
    problem: `index.html loads ${ref}, which is not in the build. If your host adds that file, use its full https:// address`,
  };
}

/**
 * Sizes for the budgets: { initialJsGzipKB, totalMB, initial: [...], files: [...], fromHost }.
 * `fromHost` lists scripts the host adds, which are neither counted nor checked, and `missing` says
 * which files the page loads that the build does not hold.
 */
export function measureSite(dir, files, base = "./") {
  const html = readFileSync(join(dir, "index.html"), "utf8");
  const refs = firstLoad(html);
  const read = refs.filter((ref) => !FROM_HOST.test(ref)).map((ref) => readRef(dir, ref, base));
  const initial = read
    .filter((r) => !r.problem)
    .map(({ path, body }) => ({ path, gzip: gzipSync(body, { level: 9 }).length }));
  const sum = (list, key) => list.reduce((n, f) => n + f[key], 0);
  return {
    initialJsGzipKB: Math.round((sum(initial, "gzip") / KB) * 10) / 10,
    totalMB: Math.round((sum(files, "bytes") / MB) * 100) / 100,
    initial,
    files,
    fromHost: refs.filter((ref) => FROM_HOST.test(ref)),
    missing: read.filter((r) => r.problem).map((r) => r.problem),
  };
}

const largest = (list, key, unit, name) =>
  [...list]
    .sort((a, b) => b[key] - a[key])
    .slice(0, SHOW)
    .map((f) => `${f.path} (${(f[key] / unit).toFixed(unit === KB ? 0 : 2)} ${name})`)
    .join(", ");

/** One message per exceeded budget, naming the largest files. */
export function budgetProblems(m, { initialJsGzipKB, totalMB }) {
  const out = [];
  if (m.initialJsGzipKB > initialJsGzipKB)
    out.push(
      `initialJsGzipKB: the first load is ${m.initialJsGzipKB} KB of compressed JS, over the budget of ${initialJsGzipKB}. Largest: ${largest(m.initial, "gzip", KB, "KB")}`,
    );
  if (m.totalMB > totalMB)
    out.push(
      `totalMB: the build is ${m.totalMB} MB, over the budget of ${totalMB}. Largest: ${largest(m.files, "bytes", MB, "MB")}`,
    );
  return out;
}
