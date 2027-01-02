// template-pack — the INVERSE of apply-template.mjs: package a working game
// tree into hosted-catalog format so every shipped game can become a candidate
// template (the B4 flywheel). Produces <out>/<id>.tar.gz (zero-dep ustar+gzip,
// sha-stable) + <out>/<id>.entry.json (the catalog index entry: id/name/engine/
// engineVersion/genreIds/keywords/sha256/sizeBytes/tarballKey). Uploading to
// the hosted catalog is a separate owner action — this produces the artifacts.
// A template.json is injected at the pack root (apply-template refuses a
// tarball without one) carrying the engine-version PIN apply-template checks.
import "./lib/script-run.mjs";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import zlib from "node:zlib";
import { resolveGameRoot } from "./game-dir.mjs";
import { detectProjectVersion } from "./lib/engine-version-detect.mjs";

// Never packed: engine caches, harness layers, VCS, build output, screenshots.
export const PACK_EXCLUDES = [
  ".git",
  ".godot",
  ".import",
  ".cache",
  ".playdreams",
  ".claude",
  "_bmad",
  "node_modules",
  "screenshots",
  "exports",
  "dist",
  "harness-dev",
];

export function isPackExcluded(rel) {
  const parts = String(rel).replaceAll("\\", "/").split("/");
  return parts.some((p) => PACK_EXCLUDES.includes(p)) || /\.(tmp|log)$/i.test(rel);
}

function walkFiles(root, dir = "") {
  const out = [];
  const abs = dir ? join(root, dir) : root;
  for (const name of readdirSync(abs)) {
    const rel = dir ? `${dir}/${name}` : name;
    if (isPackExcluded(rel)) continue;
    if (statSync(join(root, rel)).isDirectory()) out.push(...walkFiles(root, rel));
    else out.push(rel.replaceAll("\\", "/"));
  }
  return out;
}

// --- minimal ustar writer (regular files only — templates carry no links) ----

function octal(n, len) {
  return `${n.toString(8).padStart(len - 1, "0")}\0`;
}

function tarHeader(name, size, mtime) {
  if (Buffer.byteLength(name) > 100) {
    // ustar prefix split: prefix(155)/name(100) at a '/' boundary
    const i = name.slice(0, 155).lastIndexOf("/");
    if (i <= 0 || Buffer.byteLength(name.slice(i + 1)) > 100)
      throw new Error(`path too long for ustar: ${name}`);
    return tarHeaderSplit(name.slice(0, i), name.slice(i + 1), size, mtime);
  }
  return tarHeaderSplit("", name, size, mtime);
}

function tarHeaderSplit(prefix, name, size, mtime) {
  const h = Buffer.alloc(512);
  h.write(name, 0, "utf8"); // name(100)
  h.write("0000644\0", 100); // mode
  h.write("0000000\0", 108); // uid
  h.write("0000000\0", 116); // gid
  h.write(octal(size, 12), 124); // size
  h.write(octal(mtime, 12), 136); // mtime
  h.write("        ", 148); // chksum placeholder (spaces)
  h.write("0", 156); // typeflag: regular file
  h.write("ustar\0", 257); // magic
  h.write("00", 263); // version
  h.write(prefix, 345, "utf8"); // prefix(155)
  let sum = 0;
  for (const b of h) sum += b;
  h.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  return h;
}

// Deterministic tar.gz of {relPath -> Buffer}: sorted entries, fixed mtime,
// gzip level 9 with no timestamp — same content in, same sha256 out.
export function buildTarGz(files, { mtime = 0 } = {}) {
  const chunks = [];
  for (const rel of [...Object.keys(files)].sort()) {
    const data = Buffer.isBuffer(files[rel]) ? files[rel] : Buffer.from(files[rel]);
    chunks.push(tarHeader(rel, data.length, mtime), data);
    const pad = data.length % 512;
    if (pad) chunks.push(Buffer.alloc(512 - pad));
  }
  chunks.push(Buffer.alloc(1024)); // end-of-archive
  return zlib.gzipSync(Buffer.concat(chunks), { level: 9 });
}

// The engineVersion PIN of the source at `srcRoot` for `engine`: the explicit flag, else the
// source's own project marker (project.godot / ProjectVersion.txt / installed phaser), else the
// source's existing template.json pin, else "" (no default). Never the packing checkout's config.
export function templatePin({ srcRoot, engine, explicit }) {
  if (explicit) return explicit;
  const own = detectProjectVersion({ engine, gameRoot: srcRoot });
  if (own) return own.version;
  try {
    const meta = JSON.parse(readFileSync(join(srcRoot, "template.json"), "utf8"));
    if (!meta.engine || meta.engine === engine) return String(meta.engineVersion ?? "");
  } catch {
    /* no or malformed template.json */
  }
  return "";
}

// Assemble the pack: game files + an injected/normalized template.json carrying
// the engine + engineVersion PIN (apply-template checks it against the project). The given engine
// and pin win over the source's template.json, so the tarball and the catalog entry carry the same.
export function collectPack({ srcRoot, id, engine, engineVersion }) {
  const files = {};
  for (const rel of walkFiles(srcRoot)) files[rel] = readFileSync(join(srcRoot, rel));
  let meta = {};
  if (files["template.json"]) {
    try {
      meta = JSON.parse(String(files["template.json"]));
    } catch {
      /* malformed — regenerate below */
    }
  }
  // The SELECTED engine and pin win over the source's template.json (N3): the archive and the
  // catalog entry must name the same engine, as they do the same version.
  meta = { id, ...meta, engine, engineVersion, packedBy: "template-pack.mjs" };
  meta.id ??= id;
  files["template.json"] = Buffer.from(JSON.stringify(meta, null, 2) + "\n");
  return files;
}

export function catalogEntry({
  id,
  name,
  engine,
  engineVersion,
  genreIds,
  keywords,
  summary,
  tarGz,
}) {
  return {
    id,
    name: name || id,
    engine,
    version: "1.0.0",
    engineVersion,
    genreIds,
    keywords,
    summary: summary || "",
    sha256: createHash("sha256").update(tarGz).digest("hex"),
    sizeBytes: tarGz.length,
    tarballKey: `templates/${id}.tar.gz`,
  };
}

export function packTemplate({
  id,
  srcRoot,
  outDir,
  engine = "godot",
  engineVersion: explicit = "",
  name = "",
  genreIds = [],
  keywords = [],
  summary = "",
}) {
  if (!existsSync(srcRoot)) throw new Error(`source tree not found: ${srcRoot}`);
  const engineVersion = templatePin({ srcRoot, engine, explicit });
  const files = collectPack({ srcRoot, id, engine, engineVersion });
  if (engine === "godot" && !files["project.godot"])
    throw new Error(`no project.godot under ${srcRoot} — not a packable Godot game (use --dir).`);
  const tarGz = buildTarGz(files);
  const entry = catalogEntry({
    id,
    name,
    engine,
    engineVersion,
    genreIds,
    keywords,
    summary,
    tarGz,
  });
  mkdirSync(outDir, { recursive: true });
  const tarPath = join(outDir, `${id}.tar.gz`);
  const entryPath = join(outDir, `${id}.entry.json`);
  writeFileSync(tarPath, tarGz);
  writeFileSync(entryPath, JSON.stringify(entry, null, 2) + "\n");
  return { tarPath, entryPath, entry, fileCount: Object.keys(files).length };
}

// CLI: node .playdreams/scripts/template-pack.mjs --id <id> [--dir <srcRoot>]
//        [--engine godot|unity|web] [--engine-version 4.6] [--name "..."]
//        [--genres a,b] [--keywords x,y] [--summary "..."] [--out <dir>]
// Defaults: srcRoot = the project's gameDir; out = .playdreams/var/template-pack/; the pin = the
// source's own version (templatePin), never this checkout's config.
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : undefined;
  };
  const id = flag("id");
  if (!id) {
    console.error(
      'usage: template-pack.mjs --id <id> [--dir <srcRoot>] [--engine godot|unity|web] [--engine-version 4.6] [--name "..."] [--genres a,b] [--keywords x,y] [--summary "..."] [--out <dir>]',
    );
    process.exit(2);
  }
  const list = (n) =>
    (flag(n) ?? "")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
  try {
    const r = packTemplate({
      id,
      srcRoot: flag("dir") ?? resolveGameRoot("."),
      outDir: flag("out") ?? relative(".", join(".playdreams", "var", "template-pack")),
      engine: flag("engine") ?? "godot",
      engineVersion: flag("engine-version") ?? "", // else the SOURCE's pin (templatePin)
      name: flag("name") ?? "",
      genreIds: list("genres"),
      keywords: list("keywords"),
      summary: flag("summary") ?? "",
    });
    console.log(
      `[template-pack] packed ${r.fileCount} file(s) -> ${r.tarPath} (sha256 ${r.entry.sha256.slice(0, 12)}…, ${r.entry.sizeBytes} bytes)`,
    );
    console.log(`[template-pack] catalog entry -> ${r.entryPath}`);
    console.log(
      "[template-pack] next: upload the tarball to the hosted catalog under its tarballKey and merge the entry into the index (owner action).",
    );
  } catch (err) {
    console.error(String(err?.message || err));
    process.exit(1);
  }
}
