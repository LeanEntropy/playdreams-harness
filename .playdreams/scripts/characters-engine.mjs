#!/usr/bin/env node
// characters-engine — install or check the Character Studio engine runtime in this project's game.
//   node .playdreams/scripts/characters-engine.mjs install|check [--engine godot|unity] [--dry-run] [--force]
// Godot: the stock addon goes to <gameDir>/addons/playdreams_characters. Unity: the stock package
// goes to <unityProject>/Packages/com.playdreams.characters as an embedded package (the Unity
// project must sit inside gameDir). Run from the project root. Install is idempotent: a file that
// already matches is left alone, a file the installer wrote and nobody edited is updated, and an
// edited file is kept unless --force. --dry-run lists what would change and writes nothing.
// check: pass (installed and current), fail (missing or edited files), absent (not installed).
// Every write stays inside gameDir; a gameDir outside the repo or a linked path is refused.
import "./lib/script-run.mjs";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolveGameRoot, resolveProjectEngine } from "./game-dir.mjs";
import { escapesDir } from "./lib/win-cmd.mjs";
import { resolveUnityDir } from "./unity-art-import.mjs";
import { absent, report, verdict } from "./verdict.mjs";

const TOOL = "characters-engine";
const UNIT = "file(s)";
const STAMP = ".playdreams-install.json";
export const PACKAGE_NAME = "com.playdreams.characters";
const ENGINES = fileURLToPath(new URL("../studio-plugins/characters/engines/", import.meta.url));
const SOURCES = {
  godot: {
    src: join(ENGINES, "godot", "addons", "playdreams_characters"),
    dest: "addons/playdreams_characters",
  },
  unity: { src: join(ENGINES, "unity", PACKAGE_NAME), dest: `Packages/${PACKAGE_NAME}` },
};

const IMPORTER = "character_import.gd";
const REIMPORT =
  "The Godot import script is new: it keeps small body movements that earlier versions lost. " +
  "In Godot, select each character's .glb file, open the Import tab and click Reimport, or ask Claude to do it.";
const KEPT =
  `Your edited ${IMPORTER} was kept. If it comes from an earlier version, it can lose small body movements: ` +
  "ask Claude to move your edits into the new script, or use --force to replace it.";

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
// Every runtime file is text, and git may check it out with other line endings (core.autocrlf): that is
// no edit. Files are compared as LF, and an updated file keeps the endings that the game's copy has.
const hasCrlf = (bytes) => bytes.includes("\r\n");
const toLf = (bytes) =>
  hasCrlf(bytes) ? Buffer.from(bytes.toString("utf8").replaceAll("\r\n", "\n")) : bytes;
const toCrlf = (bytes) => Buffer.from(toLf(bytes).toString("utf8").replaceAll("\n", "\r\n"));

/** The stable GUID of a package-relative path (the Editor .meta files carry these). */
export function packageGuid(rel) {
  return sha256(`${PACKAGE_NAME}/${rel}`).slice(0, 32);
}

const inside = (base, path) => {
  const rel = relative(base, path);
  return rel === "" || !escapesDir(rel);
};

function walk(dir, base = dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) walk(p, base, out);
    else if (entry.isFile()) out.push(relative(base, p).split(sep).join("/"));
  }
  return out.sort();
}

// Refuse any linked component between the game root and `path`: a link could lead a write out.
function linked(gameRoot, path) {
  const parts = relative(gameRoot, path).split(sep).filter(Boolean);
  let at = gameRoot;
  for (const part of ["", ...parts]) {
    at = part ? join(at, part) : at;
    const st = lstatSync(at, { throwIfNoEntry: false });
    if (!st) return false;
    if (st.isSymbolicLink()) return true;
  }
  return false;
}

/** Where the runtime goes for this project, or why it cannot go there. */
function locate(root, engine) {
  const repo = resolve(root);
  const eng = engine ?? resolveProjectEngine(repo);
  if (eng !== "godot" && eng !== "unity")
    return {
      status: "fail",
      reason: `no character runtime for engine ${eng ?? "(none)"}; use --engine godot|unity`,
    };
  const gameRoot = resolve(resolveGameRoot(repo));
  if (!inside(repo, gameRoot))
    return { status: "fail", engine: eng, reason: "the game dir is outside the repo" };
  let project = gameRoot;
  if (eng === "unity") {
    project = resolveUnityDir(repo);
    if (!inside(gameRoot, project))
      return { status: "fail", engine: eng, reason: "the Unity project is outside the game dir" };
    if (!existsSync(join(project, "Assets")) || !existsSync(join(project, "ProjectSettings")))
      return { status: "absent", engine: eng, reason: "no Unity project in the game dir" };
  } else if (!existsSync(join(gameRoot, "project.godot")))
    return {
      status: "absent",
      engine: eng,
      reason: "no Godot project (project.godot) in the game dir",
    };
  const target = join(project, SOURCES[eng].dest);
  if (linked(gameRoot, target))
    return { status: "fail", engine: eng, reason: "a linked path leads outside the game dir" };
  return { status: "pass", engine: eng, gameRoot, target, src: SOURCES[eng].src };
}

function readStamp(target) {
  try {
    const stamp = JSON.parse(readFileSync(join(target, STAMP), "utf8"));
    return stamp && typeof stamp.files === "object" && stamp.files ? stamp.files : {};
  } catch {
    return {};
  }
}

// Per file: create (missing), same (already current), update (installer-written, unedited),
// kept (edited, no --force) or overwrite (edited, --force).
function plan(where, force) {
  const recorded = readStamp(where.target);
  return walk(where.src).map((rel) => {
    const bytes = readFileSync(join(where.src, rel));
    const want = sha256(toLf(bytes));
    const dst = join(where.target, rel);
    if (!existsSync(dst)) return { rel, action: "create", bytes, want };
    const game = readFileSync(dst);
    // An earlier installer recorded the bytes as they were, so with either ending.
    const unedited = [toLf(game), toCrlf(game)].some((b) => sha256(b) === recorded[rel]);
    let action = "same";
    if (sha256(toLf(game)) !== want) action = unedited ? "update" : force ? "overwrite" : "kept";
    return { rel, action, bytes: hasCrlf(game) ? toCrlf(bytes) : toLf(bytes), want };
  });
}

function writeAtomic(path, bytes) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, bytes);
  renameSync(tmp, path);
}

/** Install the engine runtime → { status, reason?, engine, target, files: [{ rel, action }] }. */
export function installEngine({ root = ".", engine, dryRun = false, force = false } = {}) {
  const where = locate(root, engine);
  if (where.status !== "pass") return { ...where, files: [] };
  const files = plan(where, force);
  if (!dryRun) {
    const recorded = readStamp(where.target);
    for (const f of files) {
      if (f.action === "create" || f.action === "update" || f.action === "overwrite") {
        const dst = join(where.target, f.rel);
        if (!inside(where.gameRoot, dst) || linked(where.gameRoot, dst))
          return {
            status: "fail",
            engine: where.engine,
            reason: "a write would leave the game dir",
            files: [],
          };
        writeAtomic(dst, f.bytes);
      }
      // The stamp records only bytes the installer itself wrote (or found already current).
      if (f.action !== "kept") recorded[f.rel] = f.want;
    }
    writeAtomic(
      join(where.target, STAMP),
      `${JSON.stringify({ v: 1, engine: where.engine, files: recorded }, null, 2)}\n`,
    );
  }
  return {
    status: "pass",
    engine: where.engine,
    target: where.target,
    files: files.map(({ rel, action }) => ({ rel, action })),
  };
}

/** Compare the installed runtime with the stock one → { status, reason?, engine, files }. */
export function checkEngine({ root = ".", engine } = {}) {
  const where = locate(root, engine);
  if (where.status !== "pass") return { ...where, files: [] };
  if (!existsSync(where.target))
    return {
      status: "absent",
      engine: where.engine,
      reason: "the character runtime is not installed",
      files: [],
    };
  const files = plan(where, false).map(({ rel, action }) => ({
    rel,
    state: action === "same" ? "current" : action === "create" ? "missing" : "differs",
  }));
  const bad = files.filter((f) => f.state !== "current");
  return {
    status: bad.length ? "fail" : "pass",
    engine: where.engine,
    target: where.target,
    files,
    ...(bad.length ? { reason: bad.map((f) => `${f.rel} ${f.state}`).join(", ") } : {}),
  };
}

/** Is the game's import script not the stock one, so an earlier or edited version? Asked after a publish: never throws. */
export function oldGodotImporter(root) {
  try {
    const { files } = checkEngine({ root, engine: "godot" });
    return files.some((f) => f.rel === IMPORTER && f.state === "differs");
  } catch {
    return false;
  }
}

function toVerdict(r, what) {
  const n = r.files.length;
  if (r.status === "absent") return absent(r.reason);
  if (r.status === "fail")
    return verdict({ status: "fail", checked: n, of: n || null, unit: UNIT, reason: r.reason });
  const counts = {};
  for (const f of r.files) counts[f.action ?? f.state] = (counts[f.action ?? f.state] ?? 0) + 1;
  const detail = `${r.engine} ${what}: ${Object.entries(counts)
    .map(([k, v]) => `${v} ${k}`)
    .join(", ")}`;
  return verdict({ status: "pass", checked: n, of: n, unit: UNIT, detail });
}

export async function main(
  argv = process.argv.slice(2),
  { root = process.cwd(), io = console } = {},
) {
  const [cmd, ...rest] = argv;
  const at = rest.indexOf("--engine");
  const engine = at === -1 ? undefined : rest[at + 1];
  const known = new Set(["--engine", "--dry-run", "--force", engine]);
  const unknown = rest.filter((a) => !known.has(a));
  if ((cmd !== "install" && cmd !== "check") || unknown.length || (at !== -1 && !engine))
    return report(
      TOOL,
      verdict({
        status: "fail",
        reason: `usage: install|check [--engine godot|unity] [--dry-run] [--force]`,
      }),
      io,
    );
  if (cmd === "check") return report(TOOL, toVerdict(checkEngine({ root, engine }), "check"), io);
  const dryRun = rest.includes("--dry-run");
  const r = installEngine({ root, engine, dryRun, force: rest.includes("--force") });
  if (dryRun) for (const f of r.files) io.log(`${f.action} ${f.rel}`);
  const importer = r.files.find((f) => f.rel === IMPORTER)?.action;
  if (!dryRun && (importer === "update" || importer === "overwrite")) io.log(REIMPORT);
  if (importer === "kept") io.log(KEPT);
  return report(TOOL, toVerdict(r, dryRun ? "dry run" : "install"), io);
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) process.exitCode = await main();
