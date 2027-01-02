// What the Keys page shows, read-only and VALUE-FREE: which env files exist, every key's class,
// kind, status and winning layer. No value of any key (not even a path or a port) is part of the
// view, so GET, every write response and studio_settings_get carry none (Keys plan 3.1, G2). What
// the owner sees of a value comes only from the page-key `display` body. The file PATHS stay
// server-side (`paths`); the view names files by id. Never imports the editor.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { entryOf, loadDescriptions } from "../lib/env-catalogue.mjs";
import { disabledKey } from "../lib/env-file-edit.mjs";
import { compareKeys, GROUP_IDS, groupLabel, PAGE_KEYS, placeOf } from "../lib/env-groups.mjs";
import { canonicalName } from "../lib/env-keys.mjs";
import { EnvConfigError, parseEnvText, resolveEnv } from "../lib/env-layers.mjs";
import { HIDDEN_SHARE_KEYS, shareRowDefault } from "../lib/share-switches.mjs";
import { HARNESS_ROOT } from "../paths.mjs";
import { requiredEnvKeys } from "./env-mcp-gated.mjs";

const blank = (v) => v === undefined || v === null || v === "";
const FILE_IDS = ["project", "publisher"];

// The project's own pair with every PUBLISHER_ENV_FILE line dropped: the statuses still resolve
// when the declared publisher file is broken.
function withoutPublisher(fs, home) {
  const own = new Set([".env", ".env.local"].map((n) => nodePath.resolve(home, n)));
  return {
    ...fs,
    readFileSync(p, ...rest) {
      const text = fs.readFileSync(p, ...rest);
      if (!own.has(nodePath.resolve(String(p)))) return text;
      return String(text)
        .split("\n")
        .filter((l) => !/^\s*PUBLISHER_ENV_FILE\s*=/.test(l))
        .join("\n");
    },
  };
}

function readText(path, fs) {
  if (!path) return null;
  try {
    return String(fs.readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}
const readVars = (path, fs) => {
  const text = readText(path, fs);
  return text === null ? null : parseEnvText(text);
};

// Disabled lines per name in one file (the row shows the key muted, with Enable).
function disabledCounts(text) {
  const out = {};
  for (const line of String(text ?? "").split("\n")) {
    const k = disabledKey(line.replace(/\r$/, ""));
    if (k) out[k] = (out[k] ?? 0) + 1;
  }
  return out;
}

// Active lines per name in one file (a Delete removes them all; the confirm counts them).
function lineCounts(text) {
  const out = {};
  for (const line of String(text ?? "").split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#") || !t.includes("=")) continue;
    const k = t.slice(0, t.indexOf("=")).trim();
    out[k] = (out[k] ?? 0) + 1;
  }
  return out;
}

/**
 * describeEnv(home, { osEnv, fs, pathCtx }) -> { view: { files, keys, groups }, paths: { project,
 * publisher } }. A key row: the catalogue entry, `group` / `sub` (null for the strip-only
 * PUBLISHER_ENV_FILE), `active` (the winning layer, or null) and `assignments` (which editable file
 * holds it); `inFile` / `source` are the same two facts under their older names. `osEnv` is the OS env as it was before the process loaded any file (the snapshot).
 */
export function describeEnv(home, { osEnv = process.env, fs = nodeFs, pathCtx } = {}) {
  const project = nodePath.join(home, ".env");
  const base = {
    root: home,
    osEnv: { ...osEnv },
    fs,
    warn: () => {},
    ...(pathCtx ? { pathCtx } : {}),
  };
  let r;
  let pub = { declared: false, path: null, ok: false, code: null };
  try {
    r = resolveEnv(base);
    if (r.publisherFile) pub = { declared: true, path: r.publisherFile, ok: true, code: null };
  } catch (e) {
    if (!(e instanceof EnvConfigError)) throw e;
    pub = { declared: true, path: e.path ?? null, ok: false, code: e.code };
    r = resolveEnv({ ...base, fs: withoutPublisher(fs, home) });
  }
  const vars = {
    project: readVars(project, fs) ?? {},
    publisher: readVars(pub.ok ? pub.path : null, fs) ?? {},
  };
  const counts = {
    project: lineCounts(readText(project, fs)),
    publisher: lineCounts(readText(pub.ok ? pub.path : null, fs)),
  };
  const off = {
    project: disabledCounts(readText(project, fs)),
    publisher: disabledCounts(readText(pub.ok ? pub.path : null, fs)),
  };
  const files = [
    { id: "project", declared: true, present: fs.existsSync(project), ok: true, code: null },
    {
      id: "publisher",
      declared: pub.declared,
      present: Boolean(pub.path && fs.existsSync(pub.path)),
      ok: pub.ok,
      code: pub.code,
    },
  ];
  // The page's rows (`.env.example` order) plus every name either file holds (Custom Parameters).
  const names = new Set(PAGE_KEYS);
  for (const id of FILE_IDS)
    for (const k of [...Object.keys(vars[id]), ...Object.keys(off[id])]) names.add(k);
  // A retired switch (lib/share-switches.mjs) a settings file still holds is ignored: no row.
  for (const k of HIDDEN_SHARE_KEYS) names.delete(k);
  const descriptions = loadDescriptions([home, HARNESS_ROOT], fs);
  const keys = [...names].sort(compareKeys).map((key) => {
    const e = entryOf(key, descriptions);
    const inFile = {};
    for (const id of FILE_IDS) inFile[id] = !blank(vars[id][key]);
    const src = r.sources[key];
    const source = src && !blank(r.env[key]) ? src : null;
    const place = placeOf(key);
    return {
      ...e,
      ...shareRowDefault(key, r.env), // off, with its reason, when telemetry was switched off
      group: place?.group ?? null,
      sub: place?.sub ?? null,
      active: source,
      canonical: canonicalName(key),
      lines: { project: counts.project[key] ?? 0, publisher: counts.publisher[key] ?? 0 },
      disabled: { project: off.project[key] ?? 0, publisher: off.publisher[key] ?? 0 },
      assignments: { ...inFile },
      inFile,
      source,
    };
  });
  const groups = GROUP_IDS.map((id) => {
    const rows = keys.filter((k) => k.group === id);
    return {
      id,
      label: groupLabel(id),
      set: rows.filter((k) => k.active).length,
      total: rows.length,
    };
  });
  return { view: { files, keys, groups }, paths: { project, publisher: pub.path } };
}

/** studio_settings_get's env list: [{ key, group, set }] only (G2), set keys first. */
export function envPresence(home, opts = {}) {
  try {
    const { view } = describeEnv(home, opts);
    return view.keys
      .filter((k) => k.group !== null)
      .map((k) => ({ key: k.key, group: k.group, set: k.active !== null }))
      .sort((a, b) => Number(b.set) - Number(a.set) || a.key.localeCompare(b.key));
  } catch {
    return [];
  }
}

/**
 * The unset keys a composed MCP server requires (requiresEnv), by group: { [groupId]: [names] }.
 * `required` overrides the names (default: every requiresEnv key in the composed sources).
 */
export function envMissing(home, { required, ...opts } = {}) {
  try {
    const want = new Set(required ?? requiredEnvKeys(home, opts));
    const out = {};
    for (const k of describeEnv(home, opts).view.keys)
      if (want.has(k.key) && k.group && k.active === null) {
        out[k.group] ??= [];
        out[k.group].push(k.key);
      }
    return out;
  } catch {
    return {};
  }
}
