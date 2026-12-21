// import-surface — assert that every name a module destructures out of a LOCAL dynamic
// `import()` is actually exported by the module it names.
//
// THE DEFECT THIS EXISTS FOR. A static `import { x } from "./m.mjs"` that names a
// non-existent export fails at module load, so anything that touches the file catches it.
// A DYNAMIC `const { x } = await import("./m.mjs")` inside a CLI main block does not: the
// destructure yields `undefined` and the failure surfaces as `x is not a function` on the
// first real invocation, in front of a user, at the point of use. A real case shipped this
// way — a quality CLI destructured a frame-window extractor its target module had never
// exported, so the tool threw on every run while the whole test suite stayed green, and a
// comment in a sibling script cited the missing symbol by name as though it existed.
//
// The check is a STATIC READ, never an import: resolving a module by executing it would run
// every top-level side effect in the tree. That is also this checker's honest ceiling — it
// sees `export` syntax, so a name attached to the namespace at runtime (or re-exported
// through a package boundary) is invisible to it, and only LOCAL relative specifiers are in
// its population. Bare and package specifiers are out of scope, not silently passed.
import "./lib/script-run.mjs";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { nonEmpty, report, verdict } from "./verdict.mjs";

/** A bare JS identifier — the only thing a destructure or an export can legally name. */
const IS_NAME = /^[A-Za-z_$][\w$]*$/;

/**
 * Strip comments so a commented-out example is never read as a site, LINE-WISE and
 * conservatively. A whole-file `/*…*​/` sweep is what a naive version does, and it is wrong
 * here: this tree is full of `/*` sequences inside string and regex literals, and one of them
 * swallowed 490 lines of a real module — the checker then "discovered" nine exports in a file
 * with forty and reported two false defects. So a block comment is only honoured when its `/*`
 * OPENS a line, and a trailing `//` only when the code before it has balanced quotes.
 */
function stripComments(source) {
  const lines = source.split("\n");
  const out = [];
  let inBlock = false;
  for (const raw of lines) {
    if (inBlock) {
      out.push("");
      if (raw.includes("*/")) inBlock = false;
      continue;
    }
    if (/^\s*\/\*/.test(raw)) {
      out.push("");
      if (!/\*\//.test(raw.replace(/^\s*\/\*/, ""))) inBlock = true;
      continue;
    }
    out.push(stripTrailingLineComment(raw));
  }
  return out.join("\n");
}

/** Cut a `//` comment only when every quote before it is closed — else it is inside a literal. */
function stripTrailingLineComment(line) {
  for (let i = 0; i < line.length - 1; i++) {
    if (line[i] !== "/" || line[i + 1] !== "/") continue;
    const head = line.slice(0, i);
    const balanced = ['"', "'", "`"].every(
      (q) => (head.match(new RegExp(`(?<!\\\\)\\${q}`, "g")) || []).length % 2 === 0,
    );
    if (balanced) return head;
  }
  return line;
}

function lineOf(source, index) {
  return source.slice(0, index).split("\n").length;
}

/**
 * Destructuring dynamic-import sites in one file.
 * Matches `const { a, b: c } = await import("./m.mjs")` — the shape that fails silently.
 * Renames report the SOURCE name (`b`), which is the one that must exist.
 */
export function dynamicImportSites(source) {
  const clean = stripComments(source);
  const re =
    /(?:const|let|var)\s*\{([^}]*)\}\s*=\s*await\s+import\(\s*["'`]([^"'`]+)["'`]\s*\)/g;
  const out = [];
  for (const m of clean.matchAll(re)) {
    const names = m[1]
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => p.split(":")[0].trim())
      .filter((n) => IS_NAME.test(n));
    if (names.length) out.push({ names, spec: m[2], line: lineOf(clean, m.index) });
  }
  return out;
}

/**
 * Names a module exports, read from its `export` syntax. Follows `export * from "./x"` one
 * hop at a time through the same reader, so a barrel module reports its re-exports too.
 * Returns null when the file does not exist — an unresolvable target is not a pass.
 */
export function exportedNames(file, seen = new Set()) {
  const abs = resolve(file);
  if (seen.has(abs) || !existsSync(abs)) return seen.has(abs) ? new Set() : null;
  seen.add(abs);
  const src = stripComments(readFileSync(abs, "utf8"));
  const names = new Set();
  for (const m of src.matchAll(/export\s+(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/g))
    names.add(m[1]);
  for (const m of src.matchAll(/export\s+class\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
  for (const m of src.matchAll(/export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g))
    names.add(m[1]);
  for (const m of src.matchAll(/export\s*\{([^}]*)\}/g))
    for (const part of m[1].split(",")) {
      const bits = part.trim().split(/\s+as\s+/);
      const exposed = (bits[1] ?? bits[0] ?? "").trim();
      if (IS_NAME.test(exposed)) names.add(exposed);
    }
  if (/export\s+default\b/.test(src)) names.add("default");
  for (const m of src.matchAll(/export\s*\*\s*from\s*["'`]([^"'`]+)["'`]/g)) {
    const child = exportedNames(join(dirname(abs), m[1]), seen);
    if (child) for (const n of child) names.add(n);
  }
  return names;
}

/** A specifier is IN SCOPE only if it is relative — a package's surface is not ours to read. */
export function isLocalSpec(spec) {
  return spec.startsWith("./") || spec.startsWith("../");
}

/**
 * Pure core. `sites` are `{file, names, spec, line}`; `resolveExports(absPath)` returns a Set
 * or null. Every entry returned is a real defect: a destructured name with no matching export,
 * or a local target that does not resolve at all.
 */
export function surfaceProblems(sites, resolveExports) {
  const problems = [];
  for (const site of sites) {
    if (!isLocalSpec(site.spec)) continue;
    const target = resolve(dirname(site.file), site.spec);
    const names = resolveExports(target);
    if (!names) {
      problems.push({
        file: site.file,
        line: site.line,
        spec: site.spec,
        name: null,
        reason: `imports "${site.spec}", which does not resolve to a file`,
      });
      continue;
    }
    for (const n of site.names)
      if (!names.has(n))
        problems.push({
          file: site.file,
          line: site.line,
          spec: site.spec,
          name: n,
          reason: `destructures "${n}" from "${site.spec}", which does not export it`,
        });
  }
  return problems;
}

/**
 * A file is in the population when a broken dynamic import in it would reach a USER rather than
 * a test run. `.test.mjs` is excluded on exactly that ground: every dynamic import in a test
 * executes on `npm test`, so the suite already load-checks it, and scanning tests instead makes
 * the checker read its own fixture strings as real sites.
 */
export function isScannable(name) {
  return name.endsWith(".mjs") && !name.endsWith(".test.mjs");
}

/** Every scannable `.mjs` under `dir`, excluding `__fixtures__` and `node_modules`. */
export function moduleFiles(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "__fixtures__") continue;
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) out.push(...moduleFiles(p));
    else if (isScannable(entry)) out.push(p);
  }
  return out;
}

/** Collect every in-scope site across `dirs`. */
export function collectSites(dirs) {
  const sites = [];
  for (const dir of dirs)
    for (const file of moduleFiles(dir))
      for (const site of dynamicImportSites(readFileSync(file, "utf8")))
        if (isLocalSpec(site.spec)) sites.push({ ...site, file });
  return sites;
}

export function runCheck(dirs, { root = process.cwd() } = {}) {
  const sites = collectSites(dirs);
  const empty = nonEmpty(sites.length, "dynamic-import site(s)");
  if (empty) return { v: empty, problems: [] };
  const cache = new Map();
  const problems = surfaceProblems(sites, (p) => {
    if (!cache.has(p)) cache.set(p, exportedNames(p));
    return cache.get(p);
  });
  const names = sites.reduce((a, s) => a + s.names.length, 0);
  const rel = (f) => relative(root, f).split(sep).join("/");
  const v = verdict({
    status: problems.length ? "fail" : "pass",
    checked: names,
    of: names,
    unit: "destructured name(s)",
    subject: `${sites.length} dynamic-import site(s)`,
    detail: problems.length
      ? problems.map((p) => `${rel(p.file)}:${p.line} ${p.reason}`).join("; ")
      : undefined,
  });
  return { v, problems };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const here = dirname(fileURLToPath(import.meta.url));
  const dirs = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const roots = dirs.length ? dirs : [here, resolve(here, "..", "hooks")];
  const { v, problems } = runCheck(roots);
  for (const p of problems) console.error(`[X] ${p.file}:${p.line} ${p.reason}`);
  process.exit(report("import-surface", v));
}
