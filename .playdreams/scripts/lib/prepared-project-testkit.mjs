// Cheap real installs for the installer tests (harness repo only).
//
// smallSource()      a cut-down copy of this checkout: the installer and updater with every module they
//                    import, all small shipped data, and a few examples of each large tree. Its manifest
//                    lists only what is there, so a real install takes about a second instead of ten.
// preparedProject()  a project that this source's own CLI installed once. A test only gets copies.
//
// A test file reruns when a file it read has changed (the test runner's recorded inputs), so the
// source reads only what it copies, lists only the folders it copies from, and hashes its own files
// instead of reading stock-hashes.json, which changes with nearly every shipped script.
//
// What needs every shipped file (does each one arrive, does each module load) belongs to a test that
// installs the full checkout: install-customization-smoke.test.mjs.
import { createHash } from "node:crypto";
import fs from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildStockHashMap } from "../gen-stock-hashes.mjs";
import { hashContent, isExcludedPath, resolveDest, STOCK_HASHES_PATH } from "../install-into.mjs";
import { execFileSync } from "./env-child.mjs";
import { jsRefs } from "./install-profile.mjs";
import { OVERLAY_DIR } from "./private-overlay.mjs";
import { engineFreeEnv, makeTempDir } from "./test-tmp.mjs";
import { releaseFiles } from "./update-release.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SCRIPTS = ".playdreams/scripts";
const MANIFEST = ".playdreams/template-manifest.json";

// Started by name (by a test, the installer or the updater), so no import leads to them.
const STARTED = [
  ...["install-into", "lib/install-profile-cli", "projection-build", "mcp-build", "engine-track"],
  ...["telemetry-banner", "update-harness", "smoke-import", "resolve-sidecars", "post-update"],
  ...[
    "migrate-layout",
    "mcp-resolve",
    "../hooks/art-pretool-dispatch",
    "../hooks/art-stop-dispatch",
  ],
].map((f) => posix.join(SCRIPTS, `${f}.mjs`));

// Large trees: only the modules above and these examples are taken from them.
const LARGE =
  /^(_bmad|LICENSES|harness-dev|\.playdreams\/(scripts|hooks|engines|mcp-servers|studio-plugins|agent-extensions|code-templates|economy-kb))\//;
const EXAMPLES = [
  /^_bmad\/([^/]+\/)?[^/]+$/,
  /^\.playdreams\/scripts\/((lib|playdreams-mcp)\/)?[^/]+\.json$/,
  /^\.playdreams\/scripts\/migrations\//,
  /^\.playdreams\/engines\/[^/]+\/((personas|commands)\/.+|[^/]+)$/,
  /^\.playdreams\/mcp-servers\/[^/]+\/[^/]+$/,
  /^\.playdreams\/code-templates\/[^/]+$/,
  // The doctrine is installed only together with these (managed.groups in the manifest).
  /^\.playdreams\/agent-extensions\/_(references|gotchas|memory-continuity|export-security|workflow-detail)\.md$/,
];

// The folders of the large trees that hold examples. No other folder of theirs is listed.
const OPEN =
  /^(_bmad(\/[^/]+)?|\.playdreams\/(code-templates|mcp-servers(\/[^/]+)?|engines(\/[^/]+(\/(personas|commands)(\/.+)?)?)?))$/;
// Read by the installer although the manifest does not name it (as releaseFiles() does).
const UNNAMED = [".playdreams/mcp-external/package.json"];

/** What the manifest ships, without the closed folders of the large trees. */
function shippedNames(root, managed) {
  const names = new Set([MANIFEST, ...UNNAMED, ...managed.files]);
  const walk = (dir) => {
    if (LARGE.test(`${dir}/`) && !OPEN.test(dir)) return;
    for (const e of fs.readdirSync(join(root, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`;
      if (!e.isDirectory()) names.add(rel);
      else if (e.name !== "node_modules") walk(rel);
    }
  };
  for (const d of managed.directories) walk(d.replace(/\/+$/, ""));
  const excludes = managed.excludeDirectories;
  return [...names].filter((f) => f !== STOCK_HASHES_PATH && !isExcludedPath(f, { excludes }));
}

/** The files of the cut-down source. */
function smallSet(root, managed, extra) {
  const excludes = managed.excludeDirectories;
  const named = extra.filter((f) => !isExcludedPath(f, { excludes }));
  const shipped = [...new Set([...shippedNames(root, managed), ...named])];
  const has = new Set(shipped);
  const out = new Set(shipped.filter((f) => !LARGE.test(f) || EXAMPLES.some((re) => re.test(f))));
  const entries = new Set([...STARTED, ...extra]);
  const queue = [...entries, ...[...out].filter((f) => f.startsWith(SCRIPTS) && /\.mjs$/.test(f))];
  const seen = new Set();
  while (queue.length) {
    const rel = queue.pop();
    if (seen.has(rel)) continue;
    if (!has.has(rel)) throw new Error(`the cut-down source needs ${rel}, which does not ship`);
    seen.add(rel);
    if (!/\.m?js$/.test(rel)) continue;
    // Without its comments: an example in one can look like an import.
    const code = fs.readFileSync(join(root, rel), "utf8").replace(/^\s*\/\/.*$/gm, "");
    const { imports, lazy } = jsRefs(code);
    for (const s of entries.has(rel) ? [...imports, ...lazy] : imports)
      if (s.startsWith(".")) queue.push(posix.join(posix.dirname(rel), s));
  }
  return [...new Set([...out, ...seen])].sort();
}

function write(abs, bytes, mode) {
  fs.mkdirSync(dirname(abs), { recursive: true });
  fs.writeFileSync(abs, bytes, { mode });
}

const small = new Map();
/**
 * The cut-down source of this process, with the shipped files `extra` and what they import. Read only:
 * a change would reach every later case.
 */
export function smallSource(...extra) {
  const id = extra.sort().join("\n");
  if (small.has(id)) return small.get(id);
  const dir = makeTempDir("small-source-");
  const manifest = JSON.parse(fs.readFileSync(join(REPO_ROOT, MANIFEST), "utf8"));
  const { files, groups } = manifest.managed;
  const rels = smallSet(REPO_ROOT, manifest.managed, extra);
  for (const rel of rels) {
    const from = join(REPO_ROOT, rel);
    if (!fs.lstatSync(from).isFile()) throw new Error(`${rel} is a link: not copied`);
    write(join(dir, rel), fs.readFileSync(from));
  }
  const there = new Set([...rels, STOCK_HASHES_PATH]);
  manifest.managed.files = files.filter((f) => there.has(f));
  // A group with a file that is not here would hold back the files that are.
  const whole = (g) => [g.lead, ...g.members].every((f) => f.includes("*") || there.has(f));
  manifest.managed.groups = groups.filter(whole);
  fs.writeFileSync(join(dir, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
  const gitFn = () => {
    throw new Error("the cut-down source has no history");
  };
  const stock = buildStockHashMap({ root: dir, gitFn });
  fs.writeFileSync(join(dir, STOCK_HASHES_PATH), `${JSON.stringify(stock, null, 2)}\n`);
  small.set(id, dir);
  return dir;
}

/** A copy of smallSource(...extra) whose stock-hashes.json also knows `older`: { path: [text, ...] }. */
export function sourceWithHistory(older, ...extra) {
  const dir = makeTempDir("small-source-old-");
  fs.cpSync(smallSource(...extra), dir, { recursive: true });
  const at = join(dir, STOCK_HASHES_PATH);
  const stock = JSON.parse(fs.readFileSync(at, "utf8"));
  for (const [rel, texts] of Object.entries(older))
    stock[rel] = [...new Set([...(stock[rel] ?? []), ...texts.map(hashContent)])].sort();
  fs.writeFileSync(at, `${JSON.stringify(stock, null, 2)}\n`);
  return dir;
}

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Every file under `root`, and each empty folder as `path/`. A link is refused. */
function treeNames(root) {
  const out = [];
  const walk = (dir) => {
    const entries = fs.readdirSync(join(root, dir), { withFileTypes: true });
    if (dir && !entries.length) out.push(`${dir}/`);
    for (const e of entries) {
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) walk(rel);
      else if (!e.isFile()) throw new Error(`${rel} is a link or a special file: not copied`);
      else out.push(rel);
    }
  };
  walk("");
  return out;
}

/** The same with content: path -> { sha, mode }, and { sha: null } for an empty folder. */
export function treeRecord(root) {
  const record = (rel) => {
    if (rel.endsWith("/")) return { sha: null };
    const abs = join(root, rel);
    return { sha: sha(fs.readFileSync(abs)), mode: fs.statSync(abs).mode };
  };
  return new Map(treeNames(root).map((rel) => [rel, record(rel)]));
}

// In no full project: what belongs to the harness's own clone, and to the art profile.
const CLONE_ONLY = [
  ...[`${OVERLAY_DIR[0]}/`, "overlay.json", ".playdreams/profiles/"],
  ...["pretool", "stop"].map((e) => `.playdreams/hooks/art-${e}-dispatch.mjs`),
  ...["install-to", "test"].map((c) => `.claude/commands/${c}-existing-game.md`),
];
// In every project, also where the rest of that engine's folder is withheld.
const EVERY_ENGINE = /^\.playdreams\/engines\/[^/]+\/(mcp|track)\.json$/;
// Written or merged by every install.
const RECORDS = [
  ...[".gitignore", ".playdreams/install-base/", ".playdreams/mcp-external/active.json"],
  ".playdreams/var/state/last-install.json",
];

/**
 * What a full install of this checkout into `target` got wrong: { missing, extra, wrong }. Every
 * shipped file must be there with the shipped bytes, except `withheld`, and nothing else, except
 * `made` (what the install writes itself). Both are lists of files and folders ("a/b/").
 */
export async function installDifferences(target, { withheld = [], made = [] }) {
  const among = (list) => (f) => list.some((p) => (p.endsWith("/") ? f.startsWith(p) : f === p));
  const out = among([...CLONE_ONLY, ...withheld]);
  const isWithheld = (f) => out(f) && !EVERY_ENGINE.test(f);
  const isMade = among([...RECORDS, ...made]);
  const overlay = `${OVERLAY_DIR.join("/")}/`;
  const want = new Map();
  for (const rel of releaseFiles(REPO_ROOT, { isExcludedPath })) {
    const name = rel.startsWith(overlay) ? rel.slice(overlay.length) : rel;
    if (!isWithheld(name)) want.set(resolveDest(name), rel);
  }
  const have = new Set(treeNames(target));
  const both = [...want].filter(([to]) => have.has(to) && !isMade(to));
  const wrong = [];
  const read = (root, rel) => fs.promises.readFile(join(root, rel));
  // In batches: thousands of single reads take seconds, and all at once is too many open files.
  while (both.length)
    await Promise.all(
      both.splice(0, 64).map(async ([to, from]) => {
        const [is, should] = await Promise.all([read(target, to), read(REPO_ROOT, from)]);
        if (!is.equals(should)) wrong.push(to);
      }),
    );
  return {
    missing: [...want.keys()].filter((f) => !have.has(f)),
    extra: [...have.keys()].filter((f) => !want.has(f) && !isMade(f)),
    wrong: wrong.sort(),
  };
}

/** An environment without this machine's Godot, Unity and PlayDreams key: PATH is node's own folder. */
export const installEnv = () => ({
  ...engineFreeEnv(makeTempDir("cli-path-")),
  PLAYDREAMS_MCP_TOKEN: "",
  PLAYDREAMS_MCP_TOKEN_FILE: join(makeTempDir("cli-key-"), "pd-key.json"),
});

/** Run `source`'s own install CLI on `target`; returns its output. Nothing is fetched. */
export const runInstall = (source, target, ...args) =>
  execFileSync(
    process.execPath,
    [join(source, SCRIPTS, "install-into.mjs"), target, ...args, "--no-tools"],
    {
      windowsHide: true,
      encoding: "utf8",
      stdio: "pipe",
      input: "",
      env: installEnv(),
      maxBuffer: 64 * 1024 * 1024,
    },
  );

const prepared = new Map();
/**
 * The project that `source`'s CLI installs with `args`, built once per content: a changed, added or
 * removed file of the source gives a new one. -> { key, stdout, copy(prefix) }. Tests never see the
 * original; copy() stops when it is no longer what the installer left.
 */
export function preparedProject(source, ...args) {
  const key = sha(JSON.stringify([args, [...treeRecord(source)]]));
  if (prepared.has(key)) return prepared.get(key);
  const dir = makeTempDir("prepared-");
  const stdout = runInstall(source, dir, ...args);
  const record = treeRecord(dir);
  const copy = (prefix) => {
    const to = makeTempDir(prefix);
    for (const [rel, { sha: was, mode }] of record) {
      if (was === null) {
        fs.mkdirSync(join(to, rel), { recursive: true });
        continue;
      }
      const bytes = fs.readFileSync(join(dir, rel));
      if (sha(bytes) !== was) throw new Error(`the prepared project was changed: ${rel}`);
      write(join(to, rel), bytes, mode);
    }
    return to;
  };
  prepared.set(key, { key, stdout, copy });
  return prepared.get(key);
}
