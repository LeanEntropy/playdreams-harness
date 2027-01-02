// ONE resolver for harness config. Layers, highest first: the project's `.env`, `.env.local`, the
// main checkout's pair when run from a git worktree, each fallback root's pairs, the publisher file
// the project declares with PUBLISHER_ENV_FILE, then the OS environment. A blank value is unset in
// every layer. Values leave this module only in `env`; the rest is key NAMES and booleans. A bad
// declared publisher file THROWS EnvConfigError (no silent fallback), its message naming the file
// by ROLE, never by path (Keys plan G5); the path rides on `error.path` for code.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { absent, report, verdict } from "../verdict.mjs";
import {
  ALIASES,
  aliasesOf,
  classOf,
  isClientExposed,
  markerNames,
  OVERRIDABLE,
  PUBLISHER_KEYS_MARKER,
  registryScrubNames,
} from "./env-keys.mjs";
import { checkPublisherTarget, defaultPathCtx } from "./env-path-policy.mjs";
import { mainEnvDirs } from "./env-worktree.mjs";

export class EnvConfigError extends Error {
  constructor(code, message, path = null) {
    super(message);
    this.name = "EnvConfigError";
    this.code = code;
    this.path = path;
  }
  // verdict.mjs: a DECLARED input that is not there is `absent`; anything else is a `fail`.
  get status() {
    return this.code === "PUBLISHER_MISSING" ? "absent" : "fail";
  }
}

const blank = (v) => v === undefined || v === null || v === "";
const stderrLine = (m) => process.stderr.write(`${m}\n`);
const STDERR_IO = { log: stderrLine, error: stderrLine };
// The CI release approval's identity (lib/release-gate.mjs CI_APPROVAL_VARS): a file never sets it.
export const CI_APPROVAL_RE =
  /^(?:GITHUB_(?:ACTIONS|EVENT_NAME|RUN_ID|RUN_ATTEMPT|ACTOR)|PLAYDREAMS_RELEASE_ENVIRONMENT)$/i;

export function parseEnvText(text) {
  const out = {};
  for (const line of String(text).split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#") || !t.includes("=")) continue;
    const i = t.indexOf("=");
    const k = t.slice(0, i).trim();
    if (out[k] === undefined)
      out[k] = t
        .slice(i + 1)
        .trim()
        .replace(/^["']|["']$/g, "");
  }
  return out;
}

export function normalizeAliases(vars, where, emit = stderrLine) {
  for (const [old, canon] of Object.entries(ALIASES)) {
    if (blank(vars[old])) continue;
    if (blank(vars[canon])) {
      vars[canon] = vars[old];
      emit(`[env] ${old} is deprecated — rename it to ${canon} in ${where}`);
    } else if (vars[canon] !== vars[old])
      emit(
        `[env] ${canon} and the deprecated ${old} are both set in ${where} and differ — ${canon} wins`,
      );
    else emit(`[env] ${old} is deprecated — remove it from ${where} (${canon} is already set)`);
  }
  return vars;
}

function readLayer(fs, name, path, emit) {
  let text;
  try {
    text = fs.readFileSync(path, "utf8");
  } catch (e) {
    if (e?.code === "ENOENT" || e?.code === "ENOTDIR")
      return { name, path, present: false, vars: {} };
    throw e; // today's loader also throws on any other read error
  }
  const where = `the ${name.replace(/-local$/, "")} ${name.endsWith("-local") ? ".env.local" : ".env"}`;
  return { name, path, present: true, vars: normalizeAliases(parseEnvText(text), where, emit) };
}

function fileLayers({ root, fallbackRoots, mainRoot, fs, emit }) {
  const dirs = [["project", root]];
  if (mainRoot !== undefined) dirs.push(["main-project", mainRoot]);
  else dirs.push(...mainEnvDirs(root, ["main-game", "main-project"], fs, emit));
  fallbackRoots.forEach((r, i) => {
    const tag = i ? `fallback${i + 1}` : "fallback";
    dirs.push([tag, r], ...mainEnvDirs(r, [`${tag}-main-game`, `${tag}-main`], fs, emit));
  });
  const seen = new Set();
  const layers = [];
  for (const [name, dir] of dirs) {
    if (!dir) continue;
    const abs = nodePath.resolve(dir);
    const id = process.platform === "win32" ? abs.toLowerCase() : abs;
    if (seen.has(id)) continue;
    seen.add(id);
    layers.push(
      readLayer(fs, name, nodePath.join(abs, ".env"), emit),
      readLayer(fs, `${name}-local`, nodePath.join(abs, ".env.local"), emit),
    );
  }
  return layers;
}

function readPublisher(declared, { fs, pathCtx, emit }) {
  const t = checkPublisherTarget(declared, { ...pathCtx, fs });
  if (!t.ok) throw new EnvConfigError(t.code, t.reason, declared);
  let text;
  try {
    text = fs.readFileSync(t.path, "utf8");
  } catch (e) {
    throw new EnvConfigError(
      "PUBLISHER_UNREADABLE",
      `the publisher file cannot be read (${e?.code ?? "error"})`,
      t.path,
    );
  }
  const vars = normalizeAliases(parseEnvText(text), "the publisher file", emit);
  if ("PUBLISHER_ENV_FILE" in vars)
    throw new EnvConfigError(
      "PUBLISHER_CHAINED",
      "the publisher file declares PUBLISHER_ENV_FILE — a publisher file cannot point at another one",
      t.path,
    );
  const exposed = Object.keys(vars).filter(isClientExposed);
  if (exposed.length)
    throw new EnvConfigError(
      "CLIENT_PREFIX_IN_PUBLISHER",
      `the publisher file declares client-exposed key(s) ${exposed.join(", ")} — a bundler would inline them into shipped JavaScript; remove them`,
      t.path,
    );
  return { name: "publisher", path: t.path, present: true, vars };
}

// Computed HERE, while per-layer values still exist; only booleans leave (sol finding #10).
function compareDuplicates(layers, publisher) {
  const out = [];
  for (const [key, pv] of Object.entries(publisher.vars)) {
    if (
      blank(pv) ||
      classOf(key) !== "publisher" ||
      OVERRIDABLE.includes(key) ||
      Object.hasOwn(ALIASES, key)
    )
      continue;
    const hit = layers.find((l) => !blank(l.vars[key]));
    if (hit) out.push({ key, fileLayer: hit.name, match: hit.vars[key] === pv });
  }
  return out;
}

// Every name a publisher file supplied (plus aliases), unioned with any marker list inherited from
// a parent that resolved first — its values may sit in this process's OS env.
function publisherNames(publisher, osEnv) {
  const s = new Set(markerNames(osEnv));
  for (const k of Object.keys(publisher?.vars ?? {})) {
    s.add(k);
    for (const a of aliasesOf(k)) s.add(a);
  }
  return s;
}

const own = (l) => /^(project|main-(project|game))(-local)?$/.test(l.name);
// Every PUBLISHER_ENV_FILE the project's own layers name, in layer order (the first one wins).
const ownDeclarations = (layers) =>
  layers
    .filter(own)
    .map((l) => l.vars.PUBLISHER_ENV_FILE)
    .filter((v) => !blank(v));

/**
 * The resolver's own publisher discovery, for read guards (block-secret-reads): every path the
 * project's `.env`/`.env.local` AND its main checkout's pair (from a worktree) declare. Read-only,
 * in-process, no spawn, never throws on a missing file. Paths only.
 */
export function declaredPublisherFiles({ root = ".", fs = nodeFs, mainRoot } = {}) {
  const emit = () => {};
  return ownDeclarations(fileLayers({ root, fallbackRoots: [], mainRoot, fs, emit }));
}

export function resolveEnv({
  root = ".",
  fallbackRoots = [],
  osEnv = process.env,
  fs = nodeFs,
  mainRoot,
  pathCtx,
  warn = stderrLine,
} = {}) {
  const warnings = [];
  const emit = (m) => {
    if (warnings.includes(m)) return;
    warnings.push(m);
    warn(m);
  };
  const layers = fileLayers({ root, fallbackRoots, mainRoot, fs, emit });
  // Only the project's own pair (and its main checkout's) may name the publisher file; a fallback
  // root's declaration would inject an unrelated publisher's credentials into this project.
  const declared = ownDeclarations(layers)[0];
  for (const l of layers)
    if (!own(l) && !blank(l.vars.PUBLISHER_ENV_FILE))
      emit(
        `[env] PUBLISHER_ENV_FILE in the ${l.name} layer is IGNORED — only the project's own .env/.env.local may declare it`,
      );
  if (!declared && !blank(osEnv.PUBLISHER_ENV_FILE))
    emit(
      "[env] PUBLISHER_ENV_FILE is set in the OS environment and IGNORED — declare it in the project .env",
    );
  const publisher = declared
    ? readPublisher(declared, { fs, pathCtx: pathCtx ?? defaultPathCtx(), emit })
    : null;
  const osVars = normalizeAliases({ ...osEnv }, "the OS environment", emit);
  delete osVars.PUBLISHER_ENV_FILE; // never an OS-level switch (v2 Decision 5)
  const os = { name: "os", path: null, present: true, vars: osVars };
  const ordered = [...layers, ...(publisher ? [publisher] : []), os];
  const env = {};
  const sources = {};
  for (const l of ordered)
    for (const [k, v] of Object.entries(l.vars))
      if (l !== os && CI_APPROVAL_RE.test(k))
        emit(`[env] ${k} in the ${l.name} layer is IGNORED — only the CI runner sets it`);
      else if (!(k in sources) && !blank(v)) {
        env[k] = v;
        sources[k] = l.name;
      }
  for (const [k, v] of Object.entries(osVars))
    if (!(k in env)) {
      env[k] = v; // a key blank everywhere keeps its (blank) OS value, as today
      sources[k] = "os";
    }
  const pubNames = publisherNames(publisher, osEnv);
  delete sources[PUBLISHER_KEYS_MARKER];
  if (pubNames.size) env[PUBLISHER_KEYS_MARKER] = [...pubNames].sort().join(",");
  else delete env[PUBLISHER_KEYS_MARKER];
  const keysOf = (l) =>
    Object.keys(l.vars).filter(
      (k) => !blank(l.vars[k]) && (l.name !== "os" || classOf(k) !== "unclassified"),
    );
  return {
    env,
    sources,
    publisherFile: publisher?.path ?? null,
    duplicates: publisher ? compareDuplicates(layers, publisher) : [],
    scrub: new Set([...registryScrubNames(), ...pubNames]),
    warnings,
    // Every non-blank value of `name`, in layer order. Never logged or reported.
    valuesOf: (name) =>
      ordered
        .filter((l) => !blank(l.vars[name]))
        .map((l) => ({ layer: l.name, value: l.vars[name] })),
    layers: ordered.map((l) => ({
      name: l.name,
      path: l.path,
      present: l.present,
      keys: keysOf(l),
    })),
  };
}

// Drop-in for jen-config.loadEnvLocalWins: FILE (and publisher) values override `target`; a
// canonical name derived from an OS alias is added when `target` lacks it.
export function loadEnvInto(root, target = process.env, opts = {}) {
  const r = resolveEnv({ root, osEnv: target, ...opts });
  for (const [k, src] of Object.entries(r.sources))
    if (src !== "os" || target[k] === undefined) target[k] = r.env[k];
  // Names only: children spawned from `target` then scrub every publisher key (lib/env-child.mjs).
  if (r.env[PUBLISHER_KEYS_MARKER]) target[PUBLISHER_KEYS_MARKER] = r.env[PUBLISHER_KEYS_MARKER];
  return target;
}

// For CLI ENTRYPOINTS only. Libraries call resolveEnv/loadEnvInto and let the error propagate.
export function loadEnvOrExit(root, target = process.env, opts = {}) {
  try {
    return loadEnvInto(root, target, opts);
  } catch (e) {
    if (!(e instanceof EnvConfigError)) throw e;
    const v =
      e.status === "absent"
        ? absent(e.message, { unit: "publisher file(s)" })
        : verdict({ status: "fail", reason: e.message, unit: "publisher file(s)" });
    process.exit(report("env", v, STDERR_IO));
  }
}

export function presenceOf(root, keys, { osEnv = process.env, fs = nodeFs } = {}) {
  try {
    const r = resolveEnv({ root, osEnv, fs, warn: () => {} });
    return { present: keys.some((k) => !blank(r.env[k])), error: null };
  } catch (e) {
    if (!(e instanceof EnvConfigError)) throw e;
    return { present: keys.some((k) => !blank(osEnv[k])), error: e };
  }
}
