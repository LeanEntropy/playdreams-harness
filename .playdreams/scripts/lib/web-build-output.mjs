// What a web build wrote, so the secret scan reads what ships and not whatever `dist/` is lying about:
// dist/ and every folder the build script or the Vite config names, read whole whatever the dates in them,
// and any other file of the project that is new since the build began. When nothing new looks like a web
// page the answer is a sentence for the user, never a pass. Reads package.json and the config as text; runs
// nothing.
import nodeFs from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { scanBuild } from "./output-scan.mjs";

const CONFIGS = ["js", "mjs", "ts", "cjs", "mts", "cts"].map((x) => `vite.config.${x}`);
const RUNNERS = /^(?:npm|pnpm|yarn|bun)(?:\.cmd|\.exe)?$/i;
const BUILD = /^build(?::[\w:.-]+)?$/;
const SLACK_MS = 2000; // some file systems keep whole seconds
const CLOCK_MS = 20;
const NOT_OUTPUT = new Set(["node_modules", ".git", ".godot"]);
const WEB_FILE = /^\.(?:html?|m?js|cjs|css|wasm)$/i; // a build without one of these made no web page
const KINDS = [
  [
    /\b(?:vite|webpack|rollup|parcel|esbuild|astro|next|nuxt|svelte-kit|react-scripts|ng|rspack|rsbuild|tsup)\b/,
    "web",
  ],
  [/\b(?:turbo|nx|lerna)\b/, "packages"],
  [/\b(?:vue-)?tsc\b|\bsvelte-check\b/, "types"],
];
/** What to do when a build left nothing to scan, for the kind of script it is. */
const NEXT = {
  web: () =>
    "Set build.outDir in the Vite config to a plain folder name in the project, then build again.",
  packages: () =>
    "Run the build in the web app's own folder, without the cache (`turbo run build --force`).",
  types: () =>
    "If it only checks types, give it another name (`npm run typecheck`): a script named build is " +
    "scanned as a web build.",
  other: (script) =>
    `If ${script ? `\`${script}\`` : "this command"} makes the web page, have it write the page into dist/. ` +
    "If it makes something else, such as icons or data, give it a name that does not start with " +
    "`build` (`npm run make:icons`): a script named build is scanned as a web build.",
};

const read = (fs, file) => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

/** The build a command line starts: a script's name for `npm run build:prod`, "" for `vite build`, or null. */
export function buildScript(command, args) {
  const name = args.find((a) => BUILD.test(a));
  if (!name) return null;
  // Both separators everywhere: the command line decides, not the computer that reads it.
  return RUNNERS.test(String(command).split(/[\\/]/).at(-1)) ? name : "";
}

/** The text of a script and of the scripts it runs in turn. */
function scriptText(scripts, name, seen = new Set()) {
  if (seen.has(name) || typeof scripts?.[name] !== "string") return "";
  seen.add(name);
  const own = scripts[name];
  const inner = [...own.matchAll(/\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?([\w:.-]+)/g)].map(
    (m) => m[1],
  );
  return [own, ...inner.map((n) => scriptText(scripts, n, seen))].join(" && ");
}

/** Every value `re` captures in the text (first group that matched). */
const all = (text, re) =>
  [...text.matchAll(re)].map((m) => m.slice(1).find((x) => x !== undefined));
const VALUE = String.raw`(?:"([^"]+)"|'([^']+)'|([^\s"';&|]+))`;
const FLAG = new RegExp(
  String.raw`--(?:outDir|out-dir|output-path|outdir|dist-dir)(?:=|\s+)${VALUE}`,
  "g",
);
const LITERAL = /\b(?:outDir|dir)["']?\s*:\s*(?:["'`]([^"'`$]+)["'`])/g;
// `path.join(__dirname, "out")`: from the config's own folder.
const JOINED =
  /\b(?:outDir|dir)["']?\s*:\s*(?:path\.|nodePath\.)?(?:join|resolve)\([^"'`)]*,\s*["'`]([^"'`$]+)["'`]\s*\)/g;
const ROOT = /\broot["']?\s*:\s*["'`]([^"'`$]+)["'`]/g;

const STRING = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g;
// Vitest's own `test: { dir }` says where the tests are. Known by its place, directly inside `test`.
const VITEST_DIR =
  /(\btest\s*:\s*\{(?:[^{}"'`]|"[^"\n]*"|'[^'\n]*')*?)\bdir\s*:\s*(?:"[^"\n]*"|'[^'\n]*')/g;
const COMMENT = new RegExp(String.raw`(${STRING.source})|\/\*[\s\S]*?\*\/|(^|\s)\/\/[^\n]*`, "g");
/** The config without that setting, unless another line reads `test` or the project has no Vitest. */
const withoutTestDir = (config, pkg) =>
  !/"vitest"/.test(pkg) ||
  /\[\s*["']test["']/.test(config) ||
  /\.\s*test\b|[{,]\s*test\s*[,}]/.test(config.replace(STRING, "''"))
    ? config
    : config.replace(VITEST_DIR, "$1");

/**
 * { named: [folders], leaves, web }: the folders the script and the config name. `leaves`: one of them
 * is computed and some path points out of the project, so the output may lie where nobody looks.
 */
export function buildOutput(dir, { script = "build", args = [], fs = nodeFs } = {}) {
  let scripts = {};
  const pkg = read(fs, join(dir, "package.json")) ?? "{}";
  try {
    scripts = JSON.parse(pkg).scripts;
  } catch {}
  const text = `${script ? scriptText(scripts, script) : ""} ${args.join(" ")}`;
  const files = [
    ...all(text, new RegExp(String.raw`(?:--config|\s-c)(?:=|\s+)${VALUE}`, "g")),
    ...CONFIGS,
  ];
  // Comments out, so a commented-out setting is not read. A string such as "**/*.ts" starts none.
  const config = files
    .map((f) => read(fs, resolve(dir, f)) ?? "")
    .join("\n")
    .replace(COMMENT, (_, string, before) => string ?? before ?? "");
  const roots = [
    dir,
    ...all(text, /\bvite\s+build\s+(?!-)([^\s;&|]+)/g).map((r) => resolve(dir, r)),
    ...all(text, /(?:^|[\s;&|])cd\s+([^\s;&|]+)/g).map((r) => resolve(dir, r)),
    ...all(config, ROOT).map((r) => resolve(dir, r)),
  ];
  const names = [...all(text, FLAG), ...all(withoutTestDir(config, pkg), LITERAL)];
  const named = [
    ...roots.flatMap((r) => names.map((n) => resolve(r, n))),
    ...all(config, JOINED).map((n) => resolve(dir, n)),
  ];
  const computed =
    /\boutDir\b(?!["']?\s*:\s*["'][^"'$]*["'])/.test(config.replace(JOINED, "")) ||
    [...text.matchAll(FLAG)].some((m) => /[$%`]/.test(m[0]));
  const away = /(?:^|[\s"'`=(])(?:\.\.[\\/]|[A-Za-z]:[\\/]|\/(?!\/)\w)/;
  return {
    named: [...new Set(named)],
    leaves: computed && (away.test(config) || away.test(text)),
    kind: KINDS.find(([re]) => re.test(text))?.[1] ?? "other",
  };
}

/**
 * A folder as this build left it: only what is new since `since`, for a scan to walk. A copy may keep
 * the old date of its content, so the time it was made or changed here counts too. `skip`: folders read
 * elsewhere. `seen.web` turns true at a new web file, not at one saved just before the build.
 */
function freshView(since, fs, seen, skip = []) {
  const written = (p) => {
    try {
      const s = fs.lstatSync(p);
      return Math.max(s.mtimeMs, s.ctimeMs, s.birthtimeMs);
    } catch {
      return Number.POSITIVE_INFINITY; // the scan names what it cannot read
    }
  };
  const readdirSync = (at, opts) => {
    const entries = fs.readdirSync(at, opts);
    const home = entries.some((e) => e.name === "package.json");
    return entries.filter((e) => {
      const p = join(at, e.name);
      if (NOT_OUTPUT.has(e.name) || skip.includes(p)) return false;
      if (e.isDirectory()) return true;
      const when = written(p); // a link too: the scan names it, since it does not follow it
      if (when < since - SLACK_MS) return false;
      seen.any = true;
      if (WEB_FILE.test(extname(e.name)) && when >= since - CLOCK_MS) seen.web = true;
      // A package's own .env, saved just before the build, is not something the build wrote.
      return !(home && /^\.env/.test(e.name));
    });
  };
  return { readdirSync, readFileSync: (p) => fs.readFileSync(p) };
}

/** What this build wrote under `at`, as { any, web }; null: no such folder. */
function writtenIn(at, since, fs) {
  const seen = { any: false, web: false };
  const view = freshView(since, fs, seen);
  const walk = (p) => {
    for (const e of view.readdirSync(p, { withFileTypes: true }))
      if (e.isDirectory()) walk(join(p, e.name));
  };
  try {
    walk(at);
  } catch (e) {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return null;
    return { any: true, web: true }; // the scan names the folder it cannot read
  }
  return seen;
}

/**
 * Scan what a build that began at `since` wrote. → { ok, line, stray }. Without a known secret nothing
 * can leak, so nothing fails, and the line says what was not checked.
 */
export function scanBuiltOutput(
  dir,
  { result, since, script, args, scan = scanBuild, fs = nodeFs } = {},
) {
  const { named, leaves, kind } = buildOutput(dir, { script, args, fs });
  const label = (p) => `${relative(dir, p).replaceAll("\\", "/") || "."}/`;
  const dist = join(dir, "dist");
  // Read whole, whatever the dates: every one of these that exists.
  const whole = new Map(
    [...new Set([...named, dist])]
      .filter((p) => p !== dir)
      .map((p) => [p, writtenIn(p, since, fs)])
      .filter(([, w]) => w),
  );
  const seen = { any: false, web: [...whole.values()].some((w) => w.web) };
  const scans = [...whole].map(([p, w]) => [
    w.any ? label(p) : `${label(p)} (nothing new in it: it may be left over from an earlier build)`,
    scan({ result, dir: p, fs }),
  ]);
  const view = freshView(since, fs, seen, [...whole.keys()]);
  const rest = scan({ result, dir, fs: view });
  if (rest.of) scans.push(["other files this build wrote", rest]);
  // The project folder itself is the output (`outDir: "."`): its older files count as well.
  let own;
  if (named.includes(dir)) {
    const all = freshView(0, fs, { any: false, web: false }, [...whole.keys()]);
    own = scan({ result, dir, fs: all });
    scans.push(["./", own]);
  }

  const failed = scans.filter(([, s]) => !s.ok);
  const line = (list) => list.map(([name, s]) => `${name}: ${s.line}`).join("; ");
  // The secrets that lie outside the folders above, with the file: `made` when this build wrote it.
  const stray = [[rest, true], ...(own ? [[own, false]] : [])].flatMap(([s, made]) =>
    (s.findings ?? []).map(({ key, file }) => ({ key, path: join(dir, file), made })),
  );
  if (failed.length)
    return { ...failed[0][1], ok: false, status: "fail", line: line(failed), stray };
  let problem = "";
  if (leaves) problem = "the output folder is computed and may lie outside the project";
  else if (!seen.web) problem = "this build wrote no web page or script";
  if (!problem) return { ...scans[0][1], line: line(scans) };
  const known = scanBuild({ result, dir, fs: { readdirSync: () => [] } });
  if (known.status === "unverifiable")
    return { ok: true, status: "unverifiable", line: `secrets not verified: ${problem}` };
  const next = NEXT[leaves ? "web" : kind](script);
  return { ok: false, status: "fail", line: `secret scan could not run: ${problem}. ${next}` };
}
