// Runs a game's own production build in a disposable copy, so that nothing it writes can reach the
// prototype: not its dist/, not a plugin's output. The copy borrows the original's node_modules
// through a link, which is removed before the copy is.
//
// NOT CONTAINED: a config that writes to a hard-coded absolute path. A game that imports files from
// outside its own folder fails to build here, on purpose: those files are not part of the game.
import { cpSync, existsSync, lstatSync, readdirSync, readFileSync, symlinkSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { runNpmScriptSync } from "../web-run-util.mjs";
import { spawnSync } from "./env-child.mjs";
import { removeTree } from "./js-release-builds.mjs";
import { ReleaseConfigError } from "./js-release-config.mjs";
import { mapsIn } from "./source-maps.mjs";
import { webSecrets } from "./web-secrets.mjs";

const NOT_COPIED = new Set(["node_modules", "dist", ".git"]);
const refuse = (msg) => {
  throw new ReleaseConfigError(msg);
};
const readPackage = (file) => {
  try {
    return JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch (e) {
    return refuse(`cannot read ${file} (${e.message})`);
  }
};

// The game's own Vite: its node_modules, or a parent's inside the project (npm workspaces).
function findVite(sourceDir, root) {
  for (let d = sourceDir; ; d = dirname(d)) {
    const pkg = join(d, "node_modules/vite/package.json");
    if (existsSync(pkg)) {
      const { bin } = readPackage(pkg);
      return join(dirname(pkg), typeof bin === "string" ? bin : bin.vite);
    }
    if (d === resolve(root) || dirname(d) === d)
      return refuse(`Vite is not installed for this game. Run "npm install" in ${sourceDir} first`);
  }
}

function firstLink(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = lstatSync(p);
    if (st.isSymbolicLink()) return p;
    const deeper = st.isDirectory() && name !== "node_modules" && firstLink(p);
    if (deeper) return deeper;
  }
  return null;
}

function copyGame(from, to) {
  try {
    cpSync(from, to, {
      recursive: true,
      filter: (p) => dirname(p) !== from || !NOT_COPIED.has(basename(p)),
    });
  } catch (e) {
    // Windows cannot copy a folder link without extra rights, and answers with a bare EPERM.
    const link = firstLink(from);
    if (!link) refuse(`the game could not be copied (${e.message})`);
    const name = relative(from, link).replaceAll("\\", "/");
    refuse(`${name} is a link, which cannot be copied. Replace it with a real file or folder`);
  }
}

const FIRST_LINES = 3;
const start = (text) => {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() && !l.startsWith(">"));
  const more = lines.length - FIRST_LINES;
  return `${lines.slice(0, FIRST_LINES).join(" ")}${more > 0 ? ` (and ${more} more lines)` : ""}`;
};

/**
 * Build the game into `<tmp>/site`. Throws ReleaseConfigError with the tool's own output when Vite cannot
 * build it, or when a password or key would be inside and the user has not allowed it (`secrets`,
 * lib/web-secrets.mjs). Returns { site, env, notes, findings }: `env` is what the secret scan needs,
 * `notes` are for the reader, and `findings` are what an upload must not ignore.
 */
export function buildSite({
  root,
  sourceDir,
  tmp,
  base,
  secrets = webSecrets({ root, sourceDir, platform: "web" }),
}) {
  const pkgFile = join(sourceDir, "package.json");
  if (!existsSync(pkgFile) || !existsSync(join(sourceDir, "index.html")))
    refuse(`${sourceDir} is not a Vite game: it needs a package.json and an index.html`);
  const vite = findVite(sourceDir, root);

  // The project's own settings, not the game folder's: its .env files belong to Vite.
  secrets.before();
  const { scrub } = secrets.result;

  const copy = join(tmp, "game");
  const site = join(tmp, "site");
  copyGame(sourceDir, copy);
  const modules = join(sourceDir, "node_modules");
  if (existsSync(modules)) symlinkSync(modules, join(copy, "node_modules"), "junction");

  const notes = [];
  const findings = [];
  if (readPackage(pkgFile).scripts?.typecheck) {
    const t = runNpmScriptSync(copy, ["run", "typecheck"], scrub);
    if (!t.ok) findings.push(`the typecheck failed: ${start(t.output)}`);
  } else notes.push('the game has no "typecheck" script, so its types were not checked');

  // `minify` stays the game's choice: Phaser 4 draws a blank canvas when it is minified.
  const args = ["build", "--outDir", site, "--emptyOutDir", "--base", base, "--sourcemap", "false"];
  const r = spawnSync(process.execPath, [vite, ...args], {
    cwd: copy,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, NODE_ENV: "production" },
    scrub,
  });
  if (r.status !== 0)
    refuse(`the game's build failed:\n${`${r.stdout ?? ""}${r.stderr ?? ""}`.trim() || r.error}`);
  if (!existsSync(join(site, "index.html")))
    refuse("the game's build finished without producing index.html");
  const maps = mapsIn(site);
  if (maps.length)
    findings.push(`the build contains source maps, which publish your code: ${maps[0]}`);
  removeTree(copy);
  return { site, env: secrets.result, notes, findings };
}
