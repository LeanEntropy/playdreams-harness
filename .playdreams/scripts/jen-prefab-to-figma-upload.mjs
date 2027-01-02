#!/usr/bin/env node
/**
 * jen-prefab-to-figma-upload — DETERMINISTIC, ZERO-LLM image byte transfer (the
 * cross-platform Node alternative to figma-build/upload.sh; needs no curl/jq), the
 * finisher step for jen-prefab-to-figma.mjs. Reads the
 * figma-build/upload-manifest.json ({ renderDir, entries:[{name, bg}] }) plus a
 * name -> uploadURL JSON (the URLs the agent got from
 * upload_assets({fileKey, nodeId:<bgRectId>, count:1}) — those calls carry NO
 * image bytes), then POSTs each render/<bg>.png to its URL. Image bytes NEVER
 * touch the model.
 *
 * Usage:
 *   node .playdreams/scripts/jen-prefab-to-figma-upload.mjs <upload-manifest.json> \
 *        --urls <name-to-url.json> [--concurrency 8] [--dry-run]
 *   (or pipe the name->url JSON on stdin instead of --urls)
 */
import "./lib/script-run.mjs";
import { readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      const n = argv[i + 1];
      if (n === undefined || n.startsWith("--")) out[k] = true;
      else {
        out[k] = n;
        i++;
      }
    } else out._.push(a);
  }
  return out;
}

async function pool(items, n, fn) {
  const results = [];
  let i = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      results[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return results;
}

function readStdin() {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

export async function run(opts = {}, deps = {}) {
  const manifestPath = resolve(opts._[0] || "upload-manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const mDir = dirname(manifestPath);
  const renderDir = isAbsolute(manifest.renderDir || "")
    ? manifest.renderDir
    : resolve(mDir, manifest.renderDir || "../render");

  const urlsRaw = opts.urls
    ? readFileSync(resolve(opts.urls), "utf8")
    : (deps.stdin ?? readStdin());
  const urls = urlsRaw.trim() ? JSON.parse(urlsRaw) : {};
  const doFetch = deps.fetch || globalThis.fetch;
  const concurrency = Number(opts.concurrency) || 8;

  const entries = manifest.entries || [];
  const ready = entries.filter((e) => urls[e.name]);
  const missing = entries.filter((e) => !urls[e.name]);
  console.log(
    `[jen-prefab-to-figma-upload] ${ready.length}/${entries.length} entries have an upload URL` +
      (missing.length
        ? ` (${missing.length} missing — run upload_assets(nodeId) for those first)`
        : ""),
  );

  if (opts["dry-run"]) {
    for (const e of ready)
      console.log(`  would POST ${join(renderDir, e.bg)} -> ${String(urls[e.name]).slice(0, 60)}…`);
    return { uploaded: 0, ready: ready.length, missing: missing.length };
  }

  let ok = 0;
  const fails = [];
  await pool(ready, concurrency, async (e) => {
    try {
      const buf = readFileSync(join(renderDir, e.bg));
      const resp = await doFetch(urls[e.name], {
        method: "POST",
        headers: { "Content-Type": "image/png" },
        body: buf,
      });
      if (!resp.ok) {
        fails.push(`${e.name}: HTTP ${resp.status}`);
        return;
      }
      ok++;
    } catch (err) {
      fails.push(`${e.name}: ${err.message}`);
    }
  });

  console.log(
    `[jen-prefab-to-figma-upload] uploaded ${ok}/${ready.length}` +
      (fails.length ? `; ${fails.length} failed` : ""),
  );
  for (const f of fails.slice(0, 20)) console.log(`  - ${f}`);
  return { uploaded: ok, ready: ready.length, missing: missing.length, fails };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || args._.length === 0) {
    console.log(
      "Usage: node .playdreams/scripts/jen-prefab-to-figma-upload.mjs <upload-manifest.json> --urls <name-to-url.json> [--concurrency 8] [--dry-run]",
    );
    process.exit(args.help ? 0 : 1);
  }
  run(args).catch((e) => {
    console.error(`[jen-prefab-to-figma-upload] ${e.message}`);
    process.exit(1);
  });
}
