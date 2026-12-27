// The PD MCP rename migration (lib/mcp-renamed.mjs RENAMED). Immediate renames move in .mcp.json at
// once. pd-game-design-knowledge is added from the composed base; the old design-knowledge entries
// and directory go ONLY once its probe passed in this project — else both stay and `gdkRename:
// "pending"` is recorded, completed later by `pd-key.mjs ensure` (afterKey) or the next update.
// Edits are additive and harness-owned only: templates key lines move to PLAYDREAMS_MCP_TOKEN only
// while they hold the shipped value; .claude/settings{,.local}.json gain the new names beside the
// old ones, written only when plain JSON. Anything else is a manual line. State: migrations.json.
//   node .playdreams/scripts/migrations/pd-gdk.mjs [--root <dir>] [--status] [--json]
// Prints its lines and exits 0 always: the update never fails because of the migration.
import "../lib/script-run.mjs";
import nodeFs from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isEntrypoint } from "../entrypoint.mjs";
import {
  applyRenamed,
  GDK_NEW,
  GDK_OLD,
  gdkRenameState,
  MIGRATIONS_REL,
  OLD_DIR_REL,
  PROBE_KEY,
  RENAMED,
  renameSettings,
  STATE_KEY,
} from "../lib/mcp-renamed.mjs";
import { reconnectLine } from "../lib/pd-key-login.mjs";
import { escapesDir } from "../lib/win-cmd.mjs";
import { codeOf, composedBase, fixFor, noKey, probeFromBase } from "./pd-gdk-probe.mjs";

export { MIGRATIONS_REL };

const P = "[mcp-rename]";
const TPL = RENAMED.templates;
const HELPER = (v) => `node .playdreams/scripts/mcp-headers.mjs --token ${v}`;
const AUTH = (v) => ["Bearer $", `{${v}}`].join("");
const OLD_VAR = "PLAYDREAMS_TEMPLATES_TOKEN";
const NEW_VAR = "PLAYDREAMS_MCP_TOKEN";
const RESOLVE = "node .playdreams/scripts/mcp-resolve.mjs (dry-run), then --apply";
const GLOBS = [`mcp__${GDK_NEW}__*`, `mcp__${GDK_NEW.replaceAll("-", "_")}__*`];

const readJson = (p) => JSON.parse(nodeFs.readFileSync(p, "utf8"));
const readObject = (p) => {
  try {
    const v = readJson(p);
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
};
function writeAtomic(p, data) {
  nodeFs.mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  nodeFs.writeFileSync(tmp, typeof data === "string" ? data : `${JSON.stringify(data, null, 2)}\n`);
  nodeFs.renameSync(tmp, p);
}

export function readMigrations(root) {
  return readObject(join(root, MIGRATIONS_REL)) ?? {};
}

export function writeMigrations(root, patch) {
  writeAtomic(join(root, MIGRATIONS_REL), { ...readMigrations(root), ...patch });
}

/**
 * The state the banner reports: the recorded one (gdkRenameState), else "pending" while the old
 * server directory is on disk or .mcp.json still holds an old design-knowledge entry. Nothing
 * recorded and nothing old → undefined (nothing to migrate).
 */
export function pdGdkState(root) {
  const s = gdkRenameState(readMigrations(root));
  if (s !== undefined) return s;
  if (nodeFs.existsSync(join(root, OLD_DIR_REL))) return "pending";
  const servers = readObject(join(root, ".mcp.json"))?.mcpServers ?? {};
  return GDK_OLD.some((k) => k in servers) ? "pending" : undefined;
}

/** Preflight's line for the last recorded probe: [] when none, else one line (a fix on a non-pass). */
export function pdGdkProbeLines(root) {
  const m = readMigrations(root);
  const p = m[PROBE_KEY] ?? m.pdGdkProbe;
  if (!p?.status) return [];
  if (p.status === "pass") return [`${GDK_NEW}: probe pass ${p.at}`];
  return [`${GDK_NEW}: probe ${p.status} ${p.at} — Fix: ${fixFor(p.reason, p.pending)}`];
}

function swapTemplatesKey(t, r) {
  let changed = false;
  // Absent = the shape every pre-rename release shipped (no helper yet): add the shipped one.
  if (t.headersHelper === HELPER(OLD_VAR) || t.headersHelper === undefined) {
    t.headersHelper = HELPER(NEW_VAR);
    r.helpersSwapped.push(TPL);
    changed = true;
  } else if (t.headersHelper !== HELPER(NEW_VAR)) {
    r.helpersSkipped.push(TPL);
    r.manual.push(
      `${P} manual: ${TPL} has a customized headersHelper — adopt the shipped entry with ${RESOLVE}, or set "headersHelper": "${HELPER(NEW_VAR)}"`,
    );
  }
  const auth = t.headers?.Authorization;
  if (auth === AUTH(OLD_VAR)) {
    t.headers.Authorization = AUTH(NEW_VAR);
    changed = true;
  } else if (auth !== undefined && auth !== AUTH(NEW_VAR)) {
    r.manual.push(
      `${P} manual: ${TPL} has a customized Authorization header — adopt the shipped entry with ${RESOLVE}, or set it to "${AUTH(NEW_VAR)}"`,
    );
  }
  return changed;
}

/**
 * .claude/settings.json (required) and settings.local.json (optional): additive renames. The new
 * names' allow globs go in only while .mcp.json carries the pd-game-design-knowledge server: the unified layout
 * dropped it, and granting a server the project does not have would rewrite the stock settings.json
 * after install recorded its base (a second update then finds it drifted).
 */
function addSettings(root, r, { withGlobs = true } = {}) {
  for (const [rel, main] of [
    [".claude/settings.json", true],
    [".claude/settings.local.json", false],
  ]) {
    const p = join(root, rel);
    const parsed = readObject(p);
    if (!parsed) {
      if (main)
        r.manual.push(`${P} manual: add ${GLOBS.join(" and ")} to permissions.allow in ${p}`);
      else if (nodeFs.existsSync(p))
        r.manual.push(
          `${P} manual: ${p} is not plain JSON — add the pd- names beside the old ones`,
        );
      continue;
    }
    const { settings, added } = renameSettings(parsed, main && withGlobs ? GLOBS : []);
    if (main && GLOBS.some((g) => added.includes(g))) r.settingsAdded = true;
    if (!added.length) continue;
    writeAtomic(p, settings);
    r.permsAdded.push(...added);
  }
}

export function addPdGdkEntries(root, { base } = {}) {
  const r = {
    mcpAdded: false,
    renamed: [],
    helpersSwapped: [],
    helpersSkipped: [],
    settingsAdded: false,
    permsAdded: [],
    manual: [],
  };
  const mcpPath = join(root, ".mcp.json");
  const cfg = readObject(mcpPath);
  let withGlobs = true; // no readable .mcp.json: keep the additive default
  if (!cfg)
    r.manual.push(`${P} manual: .mcp.json is missing or not JSON — add the ${GDK_NEW} entry`);
  if (cfg) {
    let start = cfg.mcpServers ?? {};
    const entry = base?.mcpServers?.[GDK_NEW];
    if (entry && !(GDK_NEW in start)) {
      start = { ...start, [GDK_NEW]: entry };
      r.mcpAdded = true;
    }
    // "pending": the design-knowledge old entries are never touched here (probeAndComplete owns them)
    const { servers, notes } = applyRenamed(start, { state: "pending" });
    r.renamed = notes.filter((n) => n.includes(": renamed to "));
    let changed = r.mcpAdded || r.renamed.length > 0;
    if (servers[TPL]) changed = swapTemplatesKey(servers[TPL], r) || changed;
    if (changed) writeAtomic(mcpPath, { ...cfg, mcpServers: servers });
    withGlobs = GDK_NEW in servers;
  }
  addSettings(root, r, { withGlobs });
  return r;
}

async function refreshCatalogue(opts) {
  const m = await import("../gdk-cache.mjs");
  return m.refreshCatalogue(opts);
}

/** Remove every old design-knowledge entry and the old directory; returns note lines. */
function removeOld(root) {
  const notes = [];
  const mcpPath = join(root, ".mcp.json");
  const cfg = readObject(mcpPath);
  if (cfg?.mcpServers && GDK_OLD.some((k) => k in cfg.mcpServers)) {
    for (const k of GDK_OLD) delete cfg.mcpServers[k];
    writeAtomic(mcpPath, cfg);
  }
  const dir = join(root, OLD_DIR_REL);
  let real = null;
  try {
    real = nodeFs.realpathSync(dir);
  } catch {
    return notes; // already gone
  }
  const rel = relative(nodeFs.realpathSync(root), real);
  if (rel && !escapesDir(rel)) {
    nodeFs.rmSync(dir, { recursive: true, force: true });
  } else {
    notes.push(
      `${P} kept ${OLD_DIR_REL}: it links outside the project (${real}); remove it yourself`,
    );
  }
  return notes;
}

export async function probeAndComplete(
  root,
  { probe = probeFromBase, refresh = refreshCatalogue, env = process.env } = {},
) {
  const known = readMigrations(root);
  if (known[STATE_KEY] === "done") return { state: "done", lines: [] };
  let v;
  try {
    v = await probe(root, env);
  } catch (e) {
    v = { status: "unverifiable", reason: e?.message ?? String(e) };
  }
  const at = new Date().toISOString();
  if (v?.status === "pass") {
    const notes = removeOld(root);
    writeMigrations(root, { [STATE_KEY]: "done", [PROBE_KEY]: { status: "pass", at } });
    try {
      await refresh({ root, env });
    } catch {
      /* the lazy refresh in gdk-cache.mjs retries later */
    }
    return { state: "done", lines: [reconnectLine(root), ...notes] };
  }
  const reason = codeOf(v);
  const status = v?.status === "fail" ? "fail" : "unverifiable";
  const pending = Array.isArray(v?.pending) ? { pending: v.pending } : {};
  // Still no key: nothing was asked, so the record and its time stay. An update changes no file.
  const same = known[STATE_KEY] === "pending" && known[PROBE_KEY]?.reason === reason;
  if (!(noKey(v) && same))
    writeMigrations(root, {
      [STATE_KEY]: "pending",
      [PROBE_KEY]: { status, at, reason, ...pending },
    });
  const detail = v?.reason && v.reason !== reason ? ` (${v.reason})` : "";
  return {
    state: "pending",
    lines: [
      `${P} design-knowledge migration pending — ${reason}${detail}`,
      `Fix: ${fixFor(reason, v?.pending)}`,
    ],
  };
}

export async function runMigration({ root, probe, refresh, env } = {}) {
  let manual = [];
  try {
    manual = addPdGdkEntries(root, { base: composedBase(root) }).manual;
  } catch (e) {
    manual = [`${P} manual: could not add the ${GDK_NEW} entries (${e.message})`];
  }
  const opts = {
    ...(probe ? { probe } : {}),
    ...(refresh ? { refresh } : {}),
    ...(env ? { env } : {}),
  };
  const r = await probeAndComplete(root, opts);
  return { state: r.state, lines: [...manual, ...r.lines] };
}

async function cli(argv) {
  const i = argv.indexOf("--root");
  const here = dirname(fileURLToPath(import.meta.url));
  const root = resolve(i === -1 ? join(here, "..", "..", "..") : argv[i + 1]);
  let r;
  if (argv.includes("--status")) {
    const m = readMigrations(root);
    const s = m[STATE_KEY];
    const p = m[PROBE_KEY];
    const probe = p ? `, last probe ${p.status} ${p.at}${p.reason ? ` (${p.reason})` : ""}` : "";
    r = { state: s ?? "not-run", lines: [`${P} gdkRename: ${s ?? "not run"}${probe}`] };
  } else {
    try {
      r = await runMigration({ root });
    } catch (e) {
      r = { state: "pending", lines: [`${P} migration did not run — ${e.message}`] };
    }
  }
  if (argv.includes("--json")) console.log(JSON.stringify(r));
  else if (r.lines.length) console.log(r.lines.join("\n"));
}

// Always exit 0: a pending/failed migration is reported in its lines and retried next session.
if (isEntrypoint(import.meta.url)) cli(process.argv.slice(2)).then(() => process.exit(0));
