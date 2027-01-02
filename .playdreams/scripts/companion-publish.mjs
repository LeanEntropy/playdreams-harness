// .playdreams/scripts/companion-publish.mjs

import "./lib/script-run.mjs";
import { existsSync, readdirSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { coreAndDesignDocs, projectRootOf } from "./companion-core-docs.mjs";
import { listPages } from "./companion-page.mjs";
import { slugifySubdomain } from "./companion-registry.mjs";
import { listSessions } from "./companion-sessions.mjs";
import { readRounds } from "./decision-companion.mjs";
import {
  publishLine,
  publishSiteAsync,
  uploadResult,
  wranglerPutArgs,
} from "./lib/companion-publish-async.mjs";
import { spawnSyncCmd } from "./lib/env-child.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { hasInlineMap, inlineMapMessage, isMapFile, leftOutLine } from "./lib/source-maps.mjs";
import { COMPANION_DIR } from "./paths.mjs";

// Publishes the built Companion site + every asset its authored sources
// reference into a private Cloudflare R2 bucket, namespaced under
// "<subdomain>/", so the companion-auth Worker's GET branch can serve it 24/7
// with the PC off (the companion hybrid-hosting model).
// Best-effort throughout: NEVER throws, mirrors companion-dns.mjs's ensureDnsRoute
// posture ({ok, message}, injectable `run`) so a publish failure never breaks local serving.

const IMG_MD_RE = /!\[[^\]]*\]\(([^)]+)\)/g;

function refsFromMarkdown(md) {
  const out = [];
  for (const m of String(md ?? "").matchAll(IMG_MD_RE)) out.push(m[1]);
  return out;
}

// One block -> its asset refs. Explicit per block type (mirrors the fields
// companion-blocks.mjs's renderers actually read), not a blind scan -- see the
// design's "Publish file-discovery mechanism" decision.
function refsFromBlock(b) {
  const refs = [];
  switch (b?.type) {
    case "art-version":
    case "art":
      if (b.img) refs.push(b.img);
      if (b.ref) refs.push(b.ref);
      for (const h of b.history ?? []) {
        if (h.img) refs.push(h.img);
        if (h.ref) refs.push(h.ref);
      }
      break;
    case "compare":
      if (b.a) refs.push(b.a);
      if (b.b) refs.push(b.b);
      break;
    case "gallery":
      for (const it of b.items ?? []) if (it.img) refs.push(it.img);
      break;
    case "media":
      if (b.src) refs.push(b.src);
      if (b.img) refs.push(b.img);
      if (b.poster) refs.push(b.poster);
      break;
    case "diagram":
      if (b.svg) refs.push(b.svg);
      if (b.img) refs.push(b.img);
      break;
    case "play":
      if (b.src) refs.push(b.src);
      break;
    case "prose":
    case "document":
    case "doc":
      refs.push(...refsFromMarkdown(b.md ?? b.text));
      break;
  }
  return refs;
}

function refsFromPage(page) {
  const refs = [];
  for (const b of page.blocks ?? []) refs.push(...refsFromBlock(b));
  if (page.summary) refs.push(...refsFromMarkdown(page.summary));
  return refs;
}

function refsFromRoundEvents(events) {
  const refs = [];
  for (const ev of events) {
    if (ev.payloadKind === "image" && ev.payloadRef) refs.push(ev.payloadRef);
    if (ev.context) refs.push(ev.context);
    if (ev.payloadKind === "card" && ev.comment) refs.push(...refsFromMarkdown(ev.comment));
  }
  return refs;
}

function refsFromSession(s) {
  const refs = [];
  for (const o of s.options ?? []) {
    if (o.image) refs.push(o.image);
    if (o.context) refs.push(o.context);
  }
  if (s.previous) refs.push(s.previous);
  if (s.current) refs.push(s.current);
  if (s.play?.src) refs.push(s.play.src);
  for (const b of s.blocks ?? []) refs.push(...refsFromBlock(b));
  if (s.rationale) refs.push(...refsFromMarkdown(s.rationale));
  if (s.recommendation) refs.push(...refsFromMarkdown(s.recommendation));
  return refs;
}

// Every asset ref the authored sources (pages, decision rounds, sessions, plus
// the generated AGENT CORE / GAME DESIGN reference pages) mention -- the SAME
// sources buildSite reads, walked the same way imageRefsOfPage does for
// thumbnails, just exhaustively rather than capped to 4. Raw refs, not yet
// resolved to files on disk (see normalizeRef). Known limitation: a JSON-
// dumped AGENT CORE page (art-direction.json/game-pillars.json) is a
// `document` block wrapping a fenced code block, not markdown prose, so
// inline image syntax inside raw JSON text is not expected and not scanned.
export function collectAssetRefs(dir = COMPANION_DIR) {
  const refs = new Set();
  for (const page of listPages(dir)) for (const r of refsFromPage(page)) refs.add(r);
  const rounds = readRounds(join(dir, "decisions.events"));
  for (const events of Object.values(rounds))
    for (const r of refsFromRoundEvents(events)) refs.add(r);
  for (const s of listSessions(dir)) for (const r of refsFromSession(s)) refs.add(r);
  const root = projectRootOf(dir);
  if (root)
    for (const cd of coreAndDesignDocs(root)) for (const r of refsFromPage(cd.page)) refs.add(r);
  return [...refs];
}

// A raw authored ref -> a project-relative path, or null for an external ref
// (http(s)/data/blob -- nothing to mirror) or one that fails the traversal
// guard below. Mirrors assetUrl's regex in companion-blocks.mjs; a leading
// "/" is stripped (root-absolute refs are already project-root-relative by
// convention -- see the design's R2 key mapping section), a leading "./" is
// stripped too.
export function normalizeRef(ref) {
  const s = String(ref ?? "").trim();
  if (!s || /^(https?:|data:|blob:)/i.test(s)) return null;
  const rel = s.replace(/^\/+/, "").replace(/^\.\//, "");
  // Reject any ref with a ".." path segment -- an authored source (art refs
  // can originate from web/CC0 fetches or hand-edited page JSON) must never
  // be able to escape the project root and get mirrored/uploaded to an R2 key
  // like "sub/../outside" (traversal hardening; same posture as safePath's
  // root-containment check in companion-serve.mjs).
  if (rel.split(/[\\/]/).includes("..")) return null;
  return rel;
}

function listFilesRecursive(absDir) {
  const out = [];
  for (const entry of readdirSync(absDir, { withFileTypes: true })) {
    const abs = join(absDir, entry.name);
    if (entry.isDirectory()) out.push(...listFilesRecursive(abs));
    else out.push(abs);
  }
  return out;
}

// Godot web exports (.export/web/**) and web-lane playtest copies
// (.playdreams/var/web/companion-builds/<id>/**) are OPAQUE bundles: their
// index.html references sibling .js/.wasm/.pck files no page ref ever names
// directly (they're internal to the embedded document). When a resolved ref
// falls in one of these dirs, mirror the WHOLE directory, not just that file.
const OPAQUE_BUNDLE_DIRS = [
  /^\.export\/web(\/|$)/,
  /^\.playdreams\/var\/web\/companion-builds\/[^/]+(\/|$)/,
];

function isOpaqueBundleRef(relPath) {
  return OPAQUE_BUNDLE_DIRS.some((re) => re.test(relPath));
}

// Every absolute file path to publish for one project: the companion dir's own
// generated output (*.html, assets/**, diagrams/**), every asset the authored
// sources reference that actually exists on disk, whole-directory-mirrored
// opaque bundles, and the Latest Build export dir when it's live. A missing
// referenced file is silently skipped (authors sometimes reference art not yet
// produced). Source maps are left out, whatever made the copy, and `log` names each
// one; a file from outside the companion dir (its pages may quote one) that holds its
// own map THROWS, so the caller uploads nothing.
export function collectPublishFiles(
  root,
  companionDir = join(root, COMPANION_DIR),
  log = console.error,
) {
  const files = new Set();

  if (existsSync(companionDir)) {
    for (const f of readdirSync(companionDir)) {
      if (f.endsWith(".html")) files.add(join(companionDir, f));
    }
    const assetsDir = join(companionDir, "assets");
    if (existsSync(assetsDir)) for (const f of listFilesRecursive(assetsDir)) files.add(f);
    const diagramsDir = join(companionDir, "diagrams");
    if (existsSync(diagramsDir)) for (const f of listFilesRecursive(diagramsDir)) files.add(f);
  }

  for (const raw of collectAssetRefs(companionDir)) {
    const rel = normalizeRef(raw);
    if (!rel) continue;
    const abs = resolve(root, rel);
    if (isOpaqueBundleRef(rel)) {
      const bundleDir = dirname(abs);
      if (existsSync(bundleDir)) for (const f of listFilesRecursive(bundleDir)) files.add(f);
    } else if (existsSync(abs)) {
      files.add(abs);
    }
  }

  const buildDir = resolve(root, ".export", "web");
  if (existsSync(join(buildDir, "index.html"))) {
    for (const f of listFilesRecursive(buildDir)) files.add(f);
  }

  const send = [...files].filter((f) => {
    if (!isMapFile(f)) return true;
    log(`[companion-publish] ${leftOutLine(relative(root, f))}`);
    return false;
  });
  const inline = send.find((f) => !f.startsWith(resolve(companionDir) + sep) && hasInlineMap(f));
  if (inline) throw new Error(inlineMapMessage(inline));
  return send;
}

// abs file -> its R2 key: "<subdomain>/<path-relative-to-root>" (forward
// slashes always, even on Windows).
export function r2KeyFor(root, absPath, subdomain) {
  const rel = relative(root, absPath).split(sep).join("/");
  return `${subdomain}/${rel}`;
}

// Upload one file via `wrangler r2 object put`. `run` is injectable
// (spawnSync-shaped), matching companion-dns.mjs's ensureDnsRoute -- never
// throws, always returns {ok, message}.
//
// SECURITY: no shell. wrangler resolves to wrangler.cmd on Windows; spawnSyncCmd runs it through
// lib/win-cmd.mjs's fixed, escaped cmd.exe line, so an absPath/key with a space or a cmd.exe
// metacharacter (companion asset names can come from web/CC0 fetches) arrives as ONE verbatim argv
// element — never word-split, never parsed as shell syntax. wrangler's OWN (yargs) parser would
// still read a leading "-" as a flag, which wranglerPutArgs (lib/companion-publish-async.mjs) refuses
// before `run` is called.
export function uploadFile({ absPath, key, bucket = "companion-sites", run = spawnSyncCmd } = {}) {
  const built = wranglerPutArgs({ absPath, key, bucket });
  if (built.refused) return { ok: false, message: built.refused };
  try {
    return uploadResult(run("wrangler", built.args, { encoding: "utf8", timeout: 30000 }));
  } catch (e) {
    return { ok: false, message: `could not run wrangler (${e.code ?? e.message})` };
  }
}

// The whole publish flow: collect files -> upload each -> summarize. Latest-
// only by construction (uploading to the same key overwrites the prior
// object -- no separate retention/cleanup step needed). Never throws.
export function publishSite({
  root = process.cwd(),
  subdomain,
  companionDir,
  env = process.env,
  run = spawnSyncCmd,
} = {}) {
  const dir = companionDir ?? resolve(root, COMPANION_DIR);
  if (!subdomain)
    return {
      ok: false,
      uploaded: 0,
      total: 0,
      failed: [{ message: "no subdomain (COMPANION_CLOUDFLARE_SUBDOMAIN not set)" }],
    };
  const bucket = env.COMPANION_CLOUDFLARE_R2_BUCKET ?? "companion-sites";
  let files;
  try {
    files = collectPublishFiles(root, dir);
  } catch (e) {
    return {
      ok: false,
      uploaded: 0,
      total: 0,
      failed: [{ message: `collect failed: ${e.message}` }],
    };
  }
  const results = files.map((abs) => {
    const key = r2KeyFor(root, abs, subdomain);
    return { key, ...uploadFile({ absPath: abs, key, bucket, run }) };
  });
  const failed = results.filter((r) => !r.ok);
  return {
    ok: failed.length === 0,
    uploaded: results.length - failed.length,
    total: results.length,
    failed,
  };
}

// CLI: node companion-publish.mjs [--root DIR] [--subdomain S]
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(n);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const root = argv.includes("--root") ? resolve(flag("--root")) : process.cwd();
  loadEnvOrExit(resolve(root));
  const subdomain =
    flag("--subdomain") ??
    process.env.COMPANION_CLOUDFLARE_SUBDOMAIN ??
    slugifySubdomain(basename(root));
  // Async + bounded (per-file tree-kill timeout, overall deadline, progress lines): the sync
  // publishSite above cannot time out a wrangler.cmd child on Windows (lib/companion-publish-async.mjs).
  const result = await publishSiteAsync({
    root,
    subdomain,
    env: process.env,
    log: (l) => console.log(l),
  });
  console.log(publishLine(result, subdomain));
  process.exit(result.ok ? 0 : 1);
}
