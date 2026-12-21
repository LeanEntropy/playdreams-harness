/**
 * jen-fetch-web.mjs
 *
 * Fetch CC0 / CC-BY art from the web — a direct file URL, or a batch manifest
 * Jen builds from a WebFetch pass over a gallery/category page (e.g. a Wikimedia
 * Commons category) — validate it is a real image, write it into the project,
 * emit the Godot .import sidecar, and record provenance + license.
 *
 * Division of labour: the JUDGMENT (reading a page, extracting file URLs,
 * confirming the license) is Jen's via WebFetch. This script is the
 * deterministic download → validate → import → record half. See
 * `_web-art-sourcing.md`.
 *
 * Public API (pure, testable):
 *   validateUrl(url)             -> normalized https URL string (throws if unsafe)
 *   classifyDownload(bytes,out)  -> { kind: "raster"|"svg"|"unknown", format }
 *   parseManifest(obj)           -> { sourcePage, license, attribution, files }
 *   parseArgs(argv)              -> intent object ({ error } on bad usage)
 *   isPermissiveLicense(s)       -> boolean (CC0 / PD / CC-BY)
 *   renderCredits(entries)       -> CREDITS.md markdown string
 *
 * Side-effecting:
 *   fetchAndImport(file, ctx, deps) -> Promise<{ ok, finalPath, importPath, ... }>
 *
 * CLI:
 *   node jen-fetch-web.mjs --url <fileUrl> --out art/tiles/x.svg \
 *        [--source-page <u>] [--license CC0] [--attribution "..."] [--label "..."]
 *   node jen-fetch-web.mjs --manifest manifest.json
 *   (add --dry-run to plan without touching the network or disk)
 */

import "./lib/script-run.mjs";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { recordArt, recordRoot } from "./art-registry-record.mjs";
import { cliTarget, cliWritePath, resolveStatePath } from "./art-write-root.mjs";
import { correctImagePath, sniffImageFormat } from "./image-bytes.mjs";
import { writeImport } from "./jen-import-presets.mjs";
import { ASSET_SOURCES } from "./paths.mjs";

// --- limits / guards --------------------------------------------------------
const MAX_FILE_BYTES = 25 * 1024 * 1024; // 25 MB per asset
const MAX_FILES = 300; // per manifest
const MAX_REDIRECTS = 5; // hops, each re-validated (SSRF guard)
const FETCH_TIMEOUT_MS = 30_000;
const ART_ROOT = "art"; // every fetched asset must land under <project>/art/
const PROVENANCE_PATH = ASSET_SOURCES;
const CREDITS_PATH = "art/CREDITS.md";

// CC0 / public-domain / CC-BY are the only licenses safe to bundle without
// share-alike entanglement. Jen gates the manifest during discovery; the script
// only warns (the human/agent already decided) — it never silently blocks.
const PERMISSIVE = /^(cc-?0(\s*1\.0)?|public[\s-]?domain|pd|cc[\s-]?by(\s*[0-9.]+)?)$/i;

/** @param {string} license */
export function isPermissiveLicense(license) {
  return PERMISSIVE.test(String(license ?? "").trim());
}

// ---------------------------------------------------------------------------
// URL safety (web scope: HTTPS-only, basic SSRF guard) — security-guardrails.md
// ---------------------------------------------------------------------------

/** @param {string} host */
function isBlockedHost(host) {
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "0.0.0.0" || host === "::1" || host === "[::1]") return true;
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a === 0 || a === 127 || a === 10) return true; // this-host / loopback / private
    if (a === 192 && b === 168) return true; // private
    if (a === 169 && b === 254) return true; // link-local
    if (a === 172 && b >= 16 && b <= 31) return true; // private
  }
  return false;
}

/**
 * Normalize and safety-check a fetch URL. HTTPS only; reject loopback,
 * link-local, and private-range hosts.
 * @param {string} url
 * @returns {string}
 */
export function validateUrl(url) {
  let u;
  try {
    u = new URL(String(url));
  } catch {
    throw new Error(`Invalid URL: ${url}`);
  }
  if (u.protocol !== "https:") {
    throw new Error(`Refusing non-HTTPS URL (web art sourcing is HTTPS-only): ${url}`);
  }
  if (isBlockedHost(u.hostname.toLowerCase())) {
    throw new Error(`Refusing private/loopback host: ${u.hostname}`);
  }
  return u.toString();
}

/**
 * Constrain an output path to the project's `art/` tree. Rejects absolute paths
 * and any `..` traversal that would escape `art/` — the manifest's `out` field
 * is derived from web content, so it must not be able to write elsewhere.
 * @param {string} out
 * @param {string} [projectRoot]
 * @returns {string} normalized project-relative path (forward slashes)
 */
export function safeOutPath(out, projectRoot = process.cwd()) {
  const s = String(out).replace(/\\/g, "/");
  if (isAbsolute(s) || /^[a-zA-Z]:/.test(s)) {
    throw new Error(`out must be a project-relative path, got: ${out}`);
  }
  const artRoot = resolve(projectRoot, ART_ROOT);
  const abs = resolve(projectRoot, s);
  if (abs !== artRoot && !abs.startsWith(artRoot + sep)) {
    throw new Error(`out must stay under ${ART_ROOT}/ (no path traversal): ${out}`);
  }
  return s;
}

// ---------------------------------------------------------------------------
// Content classification — reject HTML error/login pages, accept raster + SVG
// ---------------------------------------------------------------------------

/**
 * Decide what we actually downloaded. Raster formats come from the shared
 * magic-byte sniffer; SVG is XML text the sniffer doesn't cover, so detect it
 * separately. Anything else (an HTML error page, a redirect to a login form) is
 * "unknown" and must be rejected rather than written to disk.
 * @param {Buffer} bytes
 * @returns {{ kind: "raster"|"svg"|"unknown", format: string|null }}
 */
export function classifyDownload(bytes) {
  const raster = sniffImageFormat(bytes);
  if (raster) return { kind: "raster", format: raster };
  const head = bytes.slice(0, 1024).toString("utf8").toLowerCase();
  const looksSvg =
    head.includes("<svg") ||
    (head.includes("<?xml") && bytes.toString("utf8").toLowerCase().includes("<svg"));
  if (looksSvg) return { kind: "svg", format: "svg" };
  return { kind: "unknown", format: null };
}

// ---------------------------------------------------------------------------
// Manifest / args parsing
// ---------------------------------------------------------------------------

/**
 * Validate + normalize a batch manifest.
 * @param {any} obj
 * @returns {{ sourcePage: string, license: string, attribution: string, files: Array<{url:string,out:string,label:string}> }}
 */
export function parseManifest(obj) {
  if (!obj || typeof obj !== "object") throw new Error("Manifest must be a JSON object");
  const files = Array.isArray(obj.files) ? obj.files : null;
  if (!files || files.length === 0) throw new Error('Manifest "files" must be a non-empty array');
  if (files.length > MAX_FILES)
    throw new Error(`Manifest has ${files.length} files (max ${MAX_FILES})`);
  const norm = files.map((f, i) => {
    if (!f || !f.url || !f.out) throw new Error(`files[${i}] needs both "url" and "out"`);
    return { url: String(f.url), out: safeOutPath(f.out), label: f.label ? String(f.label) : "" };
  });
  return {
    sourcePage: obj.sourcePage ? String(obj.sourcePage) : "",
    license: obj.license ? String(obj.license) : "",
    attribution: obj.attribution ? String(obj.attribution) : "",
    files: norm,
  };
}

/** @param {string[]} argv */
export function parseArgs(argv) {
  const a = { dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = argv[i + 1];
    switch (k) {
      case "--manifest":
        a.manifest = v;
        i++;
        break;
      case "--url":
        a.url = v;
        i++;
        break;
      case "--out":
        a.out = v;
        i++;
        break;
      case "--source-page":
        a.sourcePage = v;
        i++;
        break;
      case "--license":
        a.license = v;
        i++;
        break;
      case "--attribution":
        a.attribution = v;
        i++;
        break;
      case "--label":
        a.label = v;
        i++;
        break;
      case "--dry-run":
        a.dryRun = true;
        break;
      default:
        if (k.startsWith("--")) return { error: `Unknown flag: ${k}` };
    }
  }
  if (a.manifest && a.url) return { error: "Use either --manifest or --url, not both" };
  if (!a.manifest && !(a.url && a.out)) {
    return { error: "Need --manifest <file>  OR  --url <u> --out <p>" };
  }
  return a;
}

// ---------------------------------------------------------------------------
// Provenance + credits
// ---------------------------------------------------------------------------

/** @param {string} path */
function loadProvenance(path) {
  try {
    const j = JSON.parse(readFileSync(path, "utf8"));
    if (Array.isArray(j)) return j;
    if (Array.isArray(j?.assets)) return j.assets;
  } catch {
    /* missing or unreadable -> start fresh */
  }
  return [];
}

/**
 * Render a human-readable credits file from provenance entries, grouped by
 * license. CC0/PD need no attribution; CC-BY entries list theirs.
 * @param {Array<{file:string,url:string,sourcePage:string,license:string,attribution:string}>} entries
 */
export function renderCredits(entries) {
  const lines = [
    "# Art Credits",
    "",
    "> Auto-generated by `jen-fetch-web.mjs`. Provenance + license for web-sourced art.",
    "",
  ];
  const byLicense = new Map();
  for (const e of entries) {
    const key = e.license || "unknown";
    if (!byLicense.has(key)) byLicense.set(key, []);
    byLicense.get(key).push(e);
  }
  for (const [license, group] of byLicense) {
    lines.push(`## ${license}`, "");
    for (const e of group) {
      const attr = e.attribution ? ` — ${e.attribution}` : "";
      const src = e.sourcePage ? ` ([source](${e.sourcePage}))` : "";
      lines.push(`- \`${e.file}\`${attr}${src}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Fetch one file -> validate -> write -> .import sidecar
// ---------------------------------------------------------------------------

// Follow redirects MANUALLY so every hop is re-validated — `redirect: "follow"`
// would let a server bounce us to a private/loopback host past validateUrl().
async function fetchWithTimeout(fetchImpl, url, ms = FETCH_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  const headers = { "User-Agent": "playdreams-harness jen-fetch-web" };
  try {
    let current = validateUrl(url);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const res = await fetchImpl(current, { redirect: "manual", signal: ctrl.signal, headers });
      const loc = res.status >= 300 && res.status < 400 ? res.headers?.get?.("location") : null;
      if (!loc) return res;
      if (hop === MAX_REDIRECTS) throw new Error(`Too many redirects (>${MAX_REDIRECTS}): ${url}`);
      current = validateUrl(new URL(loc, current).toString());
    }
    throw new Error(`Redirect loop: ${url}`); // unreachable (loop returns/throws)
  } finally {
    clearTimeout(timer);
  }
}

// The default writer creates the directory; an injected writer owns the whole write (A20).
function writeCreatingDir(p, b) {
  // write-root: main() checks each file's out with cliWritePath before fetchAndImport writes it
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, b); // write-root: as above
}

/**
 * Download a single file, validate it is an image, write it, and emit the
 * Godot .import sidecar. Deps are injectable for tests.
 * @param {{url:string,out:string,label?:string}} file
 * @param {{sourcePage?:string,license?:string,attribution?:string}} ctx
 * @param {{fetch?:typeof fetch, writeFile?:(p:string,b:Buffer)=>void, writeImport?:(p:string)=>string}} [deps]
 */
export async function fetchAndImport(file, ctx = {}, deps = {}) {
  const fetchImpl = deps.fetch ?? globalThis.fetch;
  const writeFileImpl = deps.writeFile ?? writeCreatingDir;
  const writeImportImpl = deps.writeImport ?? writeImport;

  const url = validateUrl(file.url);
  const out = safeOutPath(file.out);
  const res = await fetchWithTimeout(fetchImpl, url);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);

  const declared = Number(res.headers?.get?.("content-length") ?? 0);
  if (declared && declared > MAX_FILE_BYTES) {
    throw new Error(`File too large (${declared} bytes, max ${MAX_FILE_BYTES}): ${url}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_FILE_BYTES) {
    throw new Error(`File too large (${buf.length} bytes, max ${MAX_FILE_BYTES}): ${url}`);
  }

  const cls = classifyDownload(buf);
  if (cls.kind === "unknown") {
    throw new Error(`Not an image (looks like HTML or other content): ${url}`);
  }
  // Raster: trust the bytes, fix the extension if it lies. SVG: keep the .svg path.
  const finalPath = cls.kind === "raster" ? correctImagePath(out, cls.format) : out;
  writeFileImpl(finalPath, buf);
  const importPath = writeImportImpl(finalPath);
  recordArt(recordRoot(deps.root), {
    files: [finalPath],
    origin: "imported",
    generator: { tool: "jen-fetch-web", provider: null, model: null, op: "import" },
    source: { url, license: ctx.license, attribution: ctx.attribution, note: ctx.sourcePage },
    cost: { estUsd: 0, actualUsd: null, basis: "free" },
    label: file.label,
  });

  return {
    ok: true,
    finalPath,
    importPath,
    url,
    label: file.label ?? "",
    bytes: buf.length,
    entry: {
      ts: new Date().toISOString(),
      file: finalPath,
      url,
      sourcePage: ctx.sourcePage ?? "",
      license: ctx.license ?? "",
      attribution: ctx.attribution ?? "",
    },
  };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

async function main(argv) {
  const plan = parseArgs(argv);
  if (plan.error) {
    console.error(plan.error);
    return 2;
  }

  /** @type {{sourcePage:string,license:string,attribution:string,files:Array<{url:string,out:string,label:string}>}} */
  let job;
  if (plan.manifest) {
    job = parseManifest(JSON.parse(readFileSync(plan.manifest, "utf8")));
  } else {
    job = {
      sourcePage: plan.sourcePage ?? "",
      license: plan.license ?? "",
      attribution: plan.attribution ?? "",
      files: [{ url: plan.url, out: plan.out, label: plan.label ?? "" }],
    };
  }

  if (job.license && !isPermissiveLicense(job.license)) {
    console.warn(
      `[warn] license "${job.license}" is not clearly CC0/PD/CC-BY — confirm it is safe to bundle before shipping.`,
    );
  }

  if (plan.dryRun) {
    for (const f of job.files) {
      try {
        validateUrl(f.url);
        safeOutPath(f.out);
        console.log(`[dry-run] ${f.url}  ->  ${f.out}`);
      } catch (e) {
        console.log(`[dry-run] SKIP ${f.url}: ${e.message}`);
      }
    }
    return 0;
  }

  const ctx = { sourcePage: job.sourcePage, license: job.license, attribution: job.attribution };
  // Every write lands in the cwd's checkout only (art-write-root.mjs); refused anywhere else.
  const target = cliTarget();
  const newEntries = [];
  let failed = 0;
  for (const f of job.files) {
    try {
      cliWritePath(f.out);
      const r = await fetchAndImport(f, ctx);
      newEntries.push(r.entry);
      console.log(`OK   ${r.finalPath}  (${r.bytes} bytes)`);
    } catch (e) {
      failed++;
      console.error(`FAIL ${f.url}: ${e.message}`);
    }
  }

  if (newEntries.length) {
    const prov = resolveStatePath(target, PROVENANCE_PATH);
    const credits = cliWritePath(CREDITS_PATH, { cwd: target.root });
    mkdirSync(dirname(prov), { recursive: true });
    const all = loadProvenance(prov).concat(newEntries);
    writeFileSync(prov, `${JSON.stringify(all, null, 2)}\n`, "utf8");
    mkdirSync(dirname(credits), { recursive: true });
    writeFileSync(credits, renderCredits(all), "utf8");
    console.log(`Recorded ${newEntries.length} asset(s) -> ${PROVENANCE_PATH}, ${CREDITS_PATH}`);
  }

  console.log(`Done: ${job.files.length - failed} ok, ${failed} failed.`);
  return failed ? 1 : 0;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  main(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((e) => {
      console.error(e.message ?? e);
      process.exit(1);
    });
}
