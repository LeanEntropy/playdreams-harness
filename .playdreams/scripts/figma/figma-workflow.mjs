/**
 * The two verbs both exporters share:
 *   read <figma link> [--screen <name>]              Figma -> .playdreams/figma/<screen>.canonical.json
 *   export <screen> [--force | --beside] [--dry-run] that file -> engine files
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { loadJenConfig } from "../jen-config.mjs";
import { readJson } from "../paths.mjs";
import { fetchFrame, fetchFrameList, parseFigmaTarget } from "./figma-api.mjs";
import { collectAssets } from "./figma-assets.mjs";
import { buildCanonicalTree, CANONICAL_VERSION } from "./figma-canonical.mjs";
import { planTree } from "./figma-plan.mjs";
import { HandEditError, lockName, safeWrite } from "./figma-safe-write.mjs";
import { sanitizeNodeName } from "./figma-sanitize.mjs";

const OPTIONS = {
  screen: { type: "string" },
  frame: { type: "string" },
  engine: { type: "string" },
  force: { type: "boolean" },
  beside: { type: "boolean" },
  "dry-run": { type: "boolean" },
};

export const screenSlug = (name) => sanitizeNodeName(name).toLowerCase();
const canonicalFile = (root, slug) => join(root, ".playdreams", "figma", `${slug}.canonical.json`);
const modeOf = (args) => (args.force ? "force" : args.beside ? "beside" : "safe");

async function frameIdByName(target, name, deps) {
  const frames = await fetchFrameList(target, deps);
  const hits = frames.filter((f) => f.name === name);
  if (hits.length === 1) return hits[0].id;
  const list = (hits.length ? hits : frames)
    .slice(0, 30)
    .map((f) => `  ${f.id}  ${f.page} / ${f.name}`);
  throw new Error(
    `${name ? (hits.length ? `several frames are named "${name}"` : `no frame named "${name}"`) : "the link names no frame"}; ` +
      `link to one (?node-id=…) or use --frame <name>:\n${list.join("\n")}`,
  );
}

export async function readScreen(link, args, { root = ".", env = process.env, ...deps } = {}) {
  if (!link) throw new Error("usage: read <figma link> [--frame <name>] [--screen <name>]");
  const cfg = loadJenConfig(root, env);
  if (!cfg.figma.enabled)
    throw new Error("Figma is disabled: set JEN_FIGMA_ENABLED=true in .env (and FIGMA_PAT)");
  const pat = cfg._resolved.figmaPat;
  if (!pat) throw new Error("FIGMA_PAT not set; a paid Dev or Full seat is required");
  const { fileKey, nodeId: linked } = parseFigmaTarget(link);
  const nodeId = linked ?? (await frameIdByName({ fileKey, pat }, args.frame, deps));
  const tree = buildCanonicalTree(await fetchFrame({ fileKey, nodeId, pat }, deps));

  const slug = screenSlug(args.screen || tree[0].name);
  const path = canonicalFile(root, slug);
  const mode = modeOf(args);
  if (existsSync(path) && mode === "safe") {
    const old = readJson(path);
    if (old.nodeId !== nodeId || old.fileKey !== fileKey)
      throw new Error(
        `"${slug}" already holds another Figma frame; pass --screen <name> or --force`,
      );
  }
  const data = { version: CANONICAL_VERSION, screen: slug, fileKey, nodeId, source: link, tree };
  const json = `${JSON.stringify(data, null, 2)}\n`;
  const done = safeWrite({ root, lockPath: lockName(path), files: [{ path, data: json }], mode });
  return { path, slug, count: tree.length, done };
}

/**
 * @param {{ caps: object, exts: string[], assetDir: (cfg, slug) => string,
 *   projectRoot: (root) => string, emit: Function, next: Function }} engine
 */
export async function exportScreen(
  name,
  args,
  engine,
  { root = ".", env = process.env, ...deps } = {},
) {
  if (!name) throw new Error("usage: export <screen> [--force | --beside] [--dry-run]");
  const slug = screenSlug(name);
  const path = canonicalFile(root, slug);
  if (!existsSync(path)) throw new Error(`${path} not found: run read first`);
  const doc = readJson(path);
  if (doc.version !== CANONICAL_VERSION)
    throw new Error(`${slug} was read by an older version of this tool: run read again`);
  const cfg = loadJenConfig(root, env);
  const project = engine.projectRoot(root);
  const plan = planTree(doc.tree, engine.caps);
  const say = (how, what) => plan.notes.push({ id: "", name: slug, how, what });
  const dir = join(project, engine.assetDir(cfg, slug));
  const ctx = { dir, exts: engine.exts, fileKey: doc.fileKey, pat: cfg._resolved.figmaPat, say };
  const { names, files } = await collectAssets(plan.assets, ctx, deps);
  files.push(...engine.emit(plan, { slug, names, project, cfg }));
  const done = args["dry-run"]
    ? null
    : safeWrite({ root, lockPath: lockName(path), files, mode: modeOf(args) });
  return { slug, plan, files, done };
}

const TITLES = {
  picture: "exported as a picture (rendered by Figma)",
  approximated: "approximated",
  dropped: "NOT reproduced",
};

function printNotes(notes) {
  for (const [how, title] of Object.entries(TITLES)) {
    const list = notes.filter((n) => n.how === how);
    if (list.length) console.log(`[figma] ${title}:`);
    for (const n of list) console.log(`[figma]   ${n.name}${n.id && ` (${n.id})`}: ${n.what}`);
  }
}

function printWrites({ written, backups, beside }) {
  for (const f of written) console.log(`[figma] wrote ${f}`);
  for (const f of backups) console.log(`[figma] backed up your version to ${f}`);
  for (const f of beside) console.log(`[figma] kept your version; new one is ${f}`);
  if (!written.length && !beside.length) console.log("[figma] already up to date");
}

export async function runCli(engine, argv) {
  try {
    const { values: args, positionals } = parseArgs({
      args: argv,
      options: OPTIONS,
      allowPositionals: true,
    });
    const [verb, target] = positionals;
    if (args.engine && args.engine !== engine.name)
      throw new Error(`this script exports to ${engine.name}, not ${args.engine}`);
    if (verb === "read") {
      const { done, count } = await readScreen(target, args);
      printWrites(done);
      console.log(`[figma] ${count} layers`);
    } else if (verb === "export") {
      const { plan, done, slug } = await exportScreen(target, args, engine);
      printNotes(plan.notes);
      if (done) printWrites(done);
      else console.log("[figma] dry run: nothing written");
      for (const line of engine.next(slug, plan)) console.log(`[figma] ${line}`);
    } else throw new Error("usage: <read|export> … (see the header of figma-workflow.mjs)");
  } catch (err) {
    console.error(`[figma] ${err.message}`);
    if (err instanceof HandEditError) {
      console.error("[figma] nothing was written. --beside keeps yours and writes *.figma-new;");
      console.error("[figma] --force replaces it after a backup in .playdreams/figma/backups/.");
      process.exit(3);
    }
    process.exit(1);
  }
}
