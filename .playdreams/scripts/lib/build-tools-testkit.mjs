// build-tools-testkit — runs a real export script, from a small copy of the harness, against stand-ins for
// Godot and the Android signing tools. Shows whether a command reaches the build tool. TEST SUPPORT ONLY.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, posix, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "./env-child.mjs";
import { standInJdk } from "./mobile-build-testkit.mjs";
import { jsRefs } from "./module-refs.mjs";
import { engineFreeEnv, makeTempDir } from "./test-tmp.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SCRIPTS = ".playdreams/scripts";
const DIRS = (process.env.PATH ?? process.env.Path ?? "").split(delimiter);
const GIT = DIRS.filter((d) => existsSync(join(d, "git")) || existsSync(join(d, "git.exe")));

// The stand-in for every tool. A build writes its file and one line in the log.
const TOOL = `
const { appendFileSync, mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const { dirname, join } = require("node:path");
const [program, ...args] = require("node:process").argv.slice(2);
if (args.includes("--version")) { console.log(process.env.STANDIN_GODOT_VERSION + ".stable"); process.exit(0); }
if (/jarsigner/.test(program)) { console.log("jar verified."); process.exit(0); }
if (/apksigner/.test(program)) { console.log("Verified using v2 scheme (APK Signature Scheme v2): true"); process.exit(0); }
const at = args.findIndex((a) => a.startsWith("--export-"));
if (at < 0) process.exit(0);
const out = args[at + 2];
appendFileSync(process.env.STANDIN_LOG, args[at] + " " + args[at + 1] + "\\n");
if (process.env.STANDIN_FAIL === args[at + 1]) throw new Error("broken platform");
mkdirSync(dirname(out), { recursive: true });
if (out.endsWith(".ipa")) {
  mkdirSync(out.replace(/ipa$/, "xcodeproj"), { recursive: true });
  writeFileSync(join(out.replace(/ipa$/, "xcodeproj"), "project.pbxproj"), "x");
} else if (process.env.STANDIN_APP) writeFileSync(out, readFileSync(process.env.STANDIN_APP));
else writeFileSync(out, "built " + args[at + 1]);
`;

// Loaded into the export script: starts the stand-in wherever one of the real tools would start.
const PRELOAD = `
import { syncBuiltinESMExports } from "node:module";
const cp = process.getBuiltinModule("node:child_process");
const real = { ...cp };
const ours = (cmd) => /standin-godot|jarsigner|apksigner/.test(String(cmd));
for (const name of ["spawn", "spawnSync", "execFileSync"])
  cp[name] = (cmd, args, opts) =>
    ours(cmd)
      ? real[name](process.execPath, [process.env.STANDIN_TOOL, String(cmd), ...(args ?? [])], opts)
      : real[name](cmd, args, opts);
syncBuiltinESMExports();
`;

/** A harness folder holding `entries` (script names) and every module they import. */
export function smallHarness(entries) {
  const root = makeTempDir("pd-harness-");
  const queue = entries.map((e) => `${SCRIPTS}/${e}`);
  const seen = new Set();
  while (queue.length) {
    const rel = queue.pop();
    if (seen.has(rel) || !existsSync(join(REPO, rel))) continue;
    seen.add(rel);
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    cpSync(join(REPO, rel), join(root, rel));
    if (!/\.m?js$/.test(rel)) continue;
    const refs = jsRefs(readFileSync(join(REPO, rel), "utf8").replace(/^\s*\/\/.*$/gm, ""));
    for (const s of [...refs.imports, ...refs.lazy, ...refs.files])
      if (s.startsWith(".") && /\.(m?js|json)$/.test(s))
        queue.push(posix.join(posix.dirname(rel), s));
  }
  writeFileSync(join(root, ".playdreams/config.json"), '{"engine":"godot","gameDir":"Game"}');
  return root;
}

/** Run an export script there. → { status, text, builds: ["--export-release Android Release", ...] } */
export function runBuild(root, script, args, { env = {}, godot = "4.7" } = {}) {
  const at = (name) => join(root, name);
  const clean = engineFreeEnv(root);
  const file = (name, text) => {
    writeFileSync(at(name), text);
    return at(name);
  };
  const log = file("standin.log", "");
  const preload = file("standin-preload.mjs", PRELOAD);
  const r = spawnSync(
    process.execPath,
    ["--import", pathToFileURL(preload).href, join(root, SCRIPTS, script), ...args],
    {
      cwd: root,
      encoding: "utf8",
      timeout: 60_000,
      env: {
        ...clean,
        PATH: [clean.PATH, ...GIT].join(delimiter),
        JAVA_HOME: standInJdk(),
        GODOT_BIN: file("standin-godot", ""),
        STANDIN_GODOT_VERSION: godot,
        STANDIN_TOOL: file("standin-tool.cjs", TOOL),
        STANDIN_LOG: log,
        ...env,
      },
    },
  );
  const builds = readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
  return { status: r.status, text: `${r.stdout}${r.stderr}`, builds };
}
