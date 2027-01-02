// .playdreams/scripts/prototype-registry.mjs
// The web-lane PROTOTYPE REGISTRY — operates on the CURRENT project, i.e.
// wherever this script's own copy lives (the workspace repo it was installed
// into). One workspace holds many prototypes; this registry is the durable,
// git-tracked metadata about each one. (Design rationale: the web engine
// lane's design doc, "Core decisions" 2 and 4 — harness-repo-only, not shipped.)
//
// Source of truth: prototypes/registry.jsonl — an append-only event log, one
// JSON object per line ({v:1, ts, event, id, ...}). prototypes/registry.json is
// a DERIVED index rebuilt from the log (atomic temp+rename write); never hand-
// edited, never a git conflict worth resolving by hand — `rebuild` regenerates
// it. Both files are TRACKED in the workspace git (NOT under .playdreams/var/ —
// this is prototype metadata, not harness run-state).
//
// `active` (in registry.json) is a UX default only — which prototype a bare
// command falls back to — never the authority; every command still accepts an
// explicit --id where it matters (scope-state's "active prototype" ambiguity
// is exactly what this avoids).
//
//   node prototype-registry.mjs new --id <slug> [--name <display>] [--framework phaser|three] [--keywords a,b]
//   node prototype-registry.mjs list
//   node prototype-registry.mjs find <term> [term2 ...]     (AND match over id/name/framework/keywords)
//   node prototype-registry.mjs status [--id x] [--set active|parked|promoted|dead] [--force]
//   node prototype-registry.mjs switch --id <x>
//   node prototype-registry.mjs tag --id <x> --add a,b [--remove c,d]
//   node prototype-registry.mjs promote --id <x> --to godot|unity [--force]
//   node prototype-registry.mjs rebuild
//
// `promote` is REGISTRY-ONLY (Phase 2) — it marks a prototype promoted and
// records the target engine; it never generates anything. The actual
// rebuild-pack pipeline (brief/GDD backfill, style card, asset snapshots,
// mechanics spec) is Phase 4 of the web engine lane design (not shipped —
// dev-only doc, harness repo only).
import "./lib/script-run.mjs";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { disableBiomeVcsWithoutGit } from "./prototype-biome-vcs.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
// Two dirs up from .playdreams/scripts/ — the project this copy of the script
// lives in (mirrors run-web-smoke.mjs / web-dev-server.mjs's HARNESS_ROOT
// resolution), so this works regardless of the caller's cwd.
export const PROJECT_ROOT = path.resolve(here, "..", "..");

export const FRAMEWORKS = ["phaser", "three"];
export const STATUSES = ["active", "parked", "promoted", "dead"];
export const PROMOTE_ENGINES = ["godot", "unity"];

// Template directory names are NOT simply `${framework}-vite` — the three.js
// template (Phase 2) is named `threejs-vite`, not `three-vite`.
const TEMPLATE_DIRS = { phaser: "phaser-vite", three: "threejs-vite" };

// Junk dirs a copied template must never bring along. The in-tree template is
// clean, but be defensive in case a dev ran npm/vite/playwright inside it
// before this ran (mirrors install-into.mjs's DENIED_DIR_NAMES).
const DENY_DIRS = new Set(["node_modules", "dist", "test-results", "playwright-report", ".git"]);

export function protoDir(root = PROJECT_ROOT) {
  return path.join(root, "prototypes");
}
export function logPath(root = PROJECT_ROOT) {
  return path.join(protoDir(root), "registry.jsonl");
}
export function indexPath(root = PROJECT_ROOT) {
  return path.join(protoDir(root), "registry.json");
}
export function templateDirFor(framework, root = PROJECT_ROOT) {
  const name = TEMPLATE_DIRS[framework];
  if (!name) throw new Error(`unknown framework: ${framework} (allowed: ${FRAMEWORKS.join(", ")})`);
  return path.join(root, ".playdreams", "engines", "web", "templates", name);
}

// kebab-case only: lowercase alnum segments joined by single hyphens. No
// leading/trailing/doubled hyphens, no uppercase, no underscores.
export function isValidSlug(id) {
  return typeof id === "string" && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(id);
}

// Keyword normalization for `tag`: lowercase, non-alnum runs collapse to a
// single hyphen, leading/trailing hyphens trimmed. Not as strict as
// isValidSlug (keywords aren't ids), but keeps the keywords array consistent
// (e.g. "Arena Mode" / "arena_mode" / "  arena-mode " all -> "arena-mode").
export function normalizeKeyword(raw) {
  return String(raw)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

// ---- append-only log ----

export function readLog(root = PROJECT_ROOT) {
  const p = logPath(root);
  if (!existsSync(p)) return [];
  const text = readFileSync(p, "utf8");
  const events = [];
  let lineNo = 0;
  for (const line of text.split("\n")) {
    lineNo += 1;
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      events.push(JSON.parse(trimmed));
    } catch {
      console.error(
        `[prototype-registry] WARNING: skipping malformed line ${lineNo} in registry.jsonl`,
      );
    }
  }
  return events;
}

export function appendRawEvent(root, event) {
  mkdirSync(protoDir(root), { recursive: true });
  appendFileSync(logPath(root), `${JSON.stringify(event)}\n`);
}

function nowIso(now) {
  return (now ?? (() => new Date().toISOString()))();
}

// ---- pure index builder (log -> registry.json shape) ----

// Replays the event log into the derived index. Unknown event kinds are
// ignored (forward-compatible: a newer registry can append event kinds this
// reader doesn't know about yet without corrupting the rebuild).
export function buildIndex(events) {
  const prototypes = {};
  let active = null;
  for (const ev of events) {
    if (!ev || typeof ev !== "object" || !ev.id) continue;
    const { event, id } = ev;
    if (event === "created") {
      prototypes[id] = {
        id,
        name: ev.name ?? id,
        framework: ev.framework ?? "phaser",
        dir: ev.dir ?? `prototypes/${id}`,
        createdAt: ev.ts,
        status: "active",
        keywords: ev.keywords ?? [],
        milestones: [],
        promotedTo: null,
      };
    } else if (event === "switched") {
      if (prototypes[id]) active = id;
    } else if (event === "status") {
      if (prototypes[id] && STATUSES.includes(ev.status)) prototypes[id].status = ev.status;
    } else if (event === "tagged") {
      if (prototypes[id]) prototypes[id].keywords = ev.keywords ?? [];
    } else if (event === "promoted") {
      if (prototypes[id]) {
        prototypes[id].status = "promoted";
        prototypes[id].promotedTo = { engine: ev.to, at: ev.at ?? ev.ts };
      }
    }
  }
  return { schemaVersion: 1, active, prototypes };
}

export function writeIndexAtomic(root, index) {
  mkdirSync(protoDir(root), { recursive: true });
  const p = indexPath(root);
  const tmp = `${p}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(index, null, 2)}\n`);
  renameSync(tmp, p); // atomic replace — a reader never observes a half-written file
  return index;
}

export function rebuildIndex(root = PROJECT_ROOT) {
  return writeIndexAtomic(root, buildIndex(readLog(root)));
}

// Read the derived index. Regenerates from the log when the index is absent
// (but the log has entries) or corrupt — the log is truth; registry.json is a
// disposable cache of it.
export function readIndex(root = PROJECT_ROOT) {
  const p = indexPath(root);
  if (existsSync(p)) {
    try {
      return JSON.parse(readFileSync(p, "utf8"));
    } catch {
      return rebuildIndex(root);
    }
  }
  const events = readLog(root);
  return events.length ? rebuildIndex(root) : { schemaVersion: 1, active: null, prototypes: {} };
}

// ---- template copy ----

function walkTemplate(absDir, relBase = "") {
  const out = [];
  for (const entry of readdirSync(absDir, { withFileTypes: true })) {
    if (DENY_DIRS.has(entry.name)) continue;
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...walkTemplate(path.join(absDir, entry.name), rel));
    else out.push(rel);
  }
  return out;
}

export function copyTemplateInto(srcRoot, destRoot) {
  if (!existsSync(srcRoot)) throw new Error(`template not found: ${srcRoot}`);
  const rels = walkTemplate(srcRoot);
  for (const rel of rels) {
    const dest = path.join(destRoot, rel);
    mkdirSync(path.dirname(dest), { recursive: true });
    copyFileSync(path.join(srcRoot, rel), dest);
  }
  return rels;
}

export function setPackageName(destRoot, name) {
  const pkgPath = path.join(destRoot, "package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  pkg.name = name;
  writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
}

// ---- commands ----

export function cmdNew(root, opts, now) {
  const { id, name, framework = "phaser", keywords = [] } = opts;
  if (!isValidSlug(id)) {
    throw new Error(
      `invalid --id "${id}": must be kebab-case (lowercase letters, digits, single hyphens)`,
    );
  }
  if (!FRAMEWORKS.includes(framework)) {
    throw new Error(`unknown --framework "${framework}" (allowed: ${FRAMEWORKS.join(", ")})`);
  }
  const existing = readIndex(root);
  if (existing.prototypes[id]) throw new Error(`prototype "${id}" already exists`);
  const destDir = path.join(protoDir(root), id);
  if (existsSync(destDir)) throw new Error(`prototypes/${id} already exists on disk`);

  copyTemplateInto(templateDirFor(framework, root), destDir);
  setPackageName(destDir, id);
  disableBiomeVcsWithoutGit(root, destDir);

  const ts = nowIso(now);
  appendRawEvent(root, {
    v: 1,
    ts,
    event: "created",
    id,
    name: name ?? id,
    framework,
    dir: `prototypes/${id}`,
    keywords,
  });
  appendRawEvent(root, { v: 1, ts, event: "switched", id });
  return rebuildIndex(root);
}

export function cmdSwitch(root, id, now) {
  const idx = readIndex(root);
  if (!idx.prototypes[id]) throw new Error(`no such prototype: ${id}`);
  appendRawEvent(root, { v: 1, ts: nowIso(now), event: "switched", id });
  return rebuildIndex(root);
}

export function cmdSetStatus(root, id, status, now, opts = {}) {
  const { force = false } = opts;
  if (!STATUSES.includes(status))
    throw new Error(`unknown status "${status}" (allowed: ${STATUSES.join(", ")})`);
  // "promoted" is the promote command's business (it also records promotedTo)
  // — going through plain `status --set promoted` would leave promotedTo null.
  if (status === "promoted" && !force) {
    throw new Error(
      'status "promoted" can only be set via the "promote" command (use --force to override)',
    );
  }
  const idx = readIndex(root);
  if (!idx.prototypes[id]) throw new Error(`no such prototype: ${id}`);
  appendRawEvent(root, { v: 1, ts: nowIso(now), event: "status", id, status });
  return rebuildIndex(root);
}

// ---- find (read-only filter over the index) ----

// Case-insensitive substring match over id/name/framework/keywords. Multiple
// terms are ANDed (every term must match somewhere in the haystack).
export function findPrototypes(index, terms) {
  const rows = Object.values(index.prototypes);
  const needles = (terms ?? []).map((t) => String(t).toLowerCase()).filter(Boolean);
  if (needles.length === 0) return rows;
  return rows.filter((r) => {
    const haystack = [r.id, r.name, r.framework, ...(r.keywords ?? [])].join(" ").toLowerCase();
    return needles.every((n) => haystack.includes(n));
  });
}

// ---- tag (maintain the keywords array) ----

export function cmdTag(root, id, opts = {}, now) {
  const { add = [], remove = [] } = opts;
  const idx = readIndex(root);
  const proto = idx.prototypes[id];
  if (!proto) throw new Error(`no such prototype: ${id}`);

  const addNorm = [...new Set(add.map(normalizeKeyword).filter(Boolean))];
  const removeNorm = new Set(remove.map(normalizeKeyword).filter(Boolean));

  const merged = new Set(proto.keywords ?? []);
  for (const k of addNorm) merged.add(k);
  for (const k of removeNorm) merged.delete(k);
  const keywords = [...merged];

  appendRawEvent(root, {
    v: 1,
    ts: nowIso(now),
    event: "tagged",
    id,
    added: addNorm,
    removed: [...removeNorm],
    keywords,
  });
  return rebuildIndex(root);
}

// ---- promote (REGISTRY SIDE ONLY — Phase 4 does the actual rebuild-pack) ----

export function cmdPromote(root, id, to, opts = {}, now) {
  const { force = false } = opts;
  if (!PROMOTE_ENGINES.includes(to)) {
    throw new Error(`unknown --to "${to}" (allowed: ${PROMOTE_ENGINES.join(", ")})`);
  }
  const idx = readIndex(root);
  const proto = idx.prototypes[id];
  if (!proto) throw new Error(`no such prototype: ${id}`);
  if (proto.status === "promoted" && !force) {
    throw new Error(
      `"${id}" is already promoted to ${proto.promotedTo?.engine ?? "?"} (use --force to re-promote)`,
    );
  }
  const ts = nowIso(now);
  appendRawEvent(root, { v: 1, ts, event: "promoted", id, to, at: ts });
  return rebuildIndex(root);
}

function formatTable(rows, activeId) {
  const idW = Math.max(2, ...rows.map((r) => r.id.length));
  const fwW = Math.max(9, ...rows.map((r) => r.framework.length));
  const stW = Math.max(6, ...rows.map((r) => r.status.length));
  const header = `${"ID".padEnd(idW)}  ${"FRAMEWORK".padEnd(fwW)}  ${"STATUS".padEnd(stW)}  ACTIVE`;
  const lines = [header];
  for (const r of rows) {
    const mark = r.id === activeId ? "*" : "";
    lines.push(`${r.id.padEnd(idW)}  ${r.framework.padEnd(fwW)}  ${r.status.padEnd(stW)}  ${mark}`);
  }
  return lines.join("\n");
}

export function formatList(index) {
  const rows = Object.values(index.prototypes);
  if (rows.length === 0) return "(no prototypes yet — run `new --id <slug>`)";
  return formatTable(rows, index.active);
}

// Same table shape as `list`, but over an already-filtered row set (from
// findPrototypes) — kept separate from formatList so "no matches" reads
// differently from "no prototypes yet".
export function formatFind(rows, activeId) {
  if (rows.length === 0) return "(no matches)";
  return formatTable(rows, activeId);
}

// ---- CLI ----

function usage() {
  console.error(
    "usage: node prototype-registry.mjs <command> [options]\n" +
      "  new --id <slug> [--name <display>] [--framework phaser|three] [--keywords a,b]\n" +
      "  list\n" +
      "  find <term> [term2 ...]\n" +
      "  status [--id x] [--set active|parked|promoted|dead] [--force]\n" +
      "  switch --id <x>\n" +
      "  tag --id <x> --add a,b [--remove c,d]\n" +
      "  promote --id <x> --to godot|unity [--force]\n" +
      "  rebuild",
  );
}

// --force is a bare boolean flag (no value follows it) — everything else in
// this CLI is a valued `--flag value` pair, so it needs calling out here.
const BOOLEAN_FLAGS = new Set(["force"]);

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    if (BOOLEAN_FLAGS.has(key)) {
      out[key] = true;
      continue;
    }
    out[key] = argv[i + 1];
    i += 1;
  }
  return out;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const [cmd, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);
  try {
    if (cmd === "new") {
      if (!args.id) {
        usage();
        process.exit(1);
      }
      const keywords = args.keywords
        ? args.keywords
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
      const idx = cmdNew(PROJECT_ROOT, {
        id: args.id,
        name: args.name,
        framework: args.framework,
        keywords,
      });
      const created = idx.prototypes[args.id];
      // Scaffolding a prototype is the act that MAKES this a prototypes workspace, so
      // record the placement shape here rather than leaving it at the ambiguous default
      // (game-dir.mjs gameDirMode). Without it the placement gate cannot tell a
      // many-prototypes workspace from a single game whose dir was never chosen.
      try {
        const cfgPath = path.join(PROJECT_ROOT, ".playdreams", "config.json");
        const { gameDirMode, readConfig, setGameDir } = await import("./game-dir.mjs");
        const cfg = readConfig(PROJECT_ROOT);
        if (cfg && gameDirMode(cfg) === "unset") {
          writeFileSync(
            cfgPath,
            JSON.stringify(setGameDir(cfg, ".", { mode: "prototypes-workspace" }), null, 2) + "\n",
          );
          console.log("[prototype-registry] config.gameDirMode = prototypes-workspace");
        }
      } catch {
        /* placement recording is best-effort — it must never fail a scaffold */
      }
      console.log(
        `[prototype-registry] created prototypes/${args.id} (framework=${created.framework})`,
      );
      console.log(`[prototype-registry] active: ${idx.active}`);
      console.log(
        `[prototype-registry] next: npm install in prototypes/${args.id}, then node .playdreams/scripts/web-dev-server.mjs start --dir <its absolute path>`,
      );
    } else if (cmd === "list") {
      console.log(formatList(readIndex(PROJECT_ROOT)));
    } else if (cmd === "find") {
      const terms = rest.filter((a) => !a.startsWith("--"));
      if (terms.length === 0) {
        usage();
        process.exit(1);
      }
      const idx = readIndex(PROJECT_ROOT);
      console.log(formatFind(findPrototypes(idx, terms), idx.active));
    } else if (cmd === "status") {
      const id = args.id ?? readIndex(PROJECT_ROOT).active;
      if (!id) {
        console.error("[prototype-registry] no --id given and no active prototype set");
        process.exit(1);
      }
      if (args.set) {
        const idx = cmdSetStatus(PROJECT_ROOT, id, args.set, undefined, { force: !!args.force });
        console.log(`[prototype-registry] ${id}: status=${idx.prototypes[id].status}`);
      } else {
        const proto = readIndex(PROJECT_ROOT).prototypes[id];
        if (!proto) {
          console.error(`[prototype-registry] no such prototype: ${id}`);
          process.exit(1);
        }
        console.log(JSON.stringify(proto, null, 2));
      }
    } else if (cmd === "switch") {
      if (!args.id) {
        usage();
        process.exit(1);
      }
      const idx = cmdSwitch(PROJECT_ROOT, args.id);
      console.log(`[prototype-registry] active: ${idx.active}`);
    } else if (cmd === "tag") {
      if (!args.id || (!args.add && !args.remove)) {
        usage();
        process.exit(1);
      }
      const add = args.add
        ? args.add
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
      const remove = args.remove
        ? args.remove
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
      const idx = cmdTag(PROJECT_ROOT, args.id, { add, remove });
      console.log(
        `[prototype-registry] ${args.id}: keywords=${idx.prototypes[args.id].keywords.join(",")}`,
      );
    } else if (cmd === "promote") {
      if (!args.id || !args.to) {
        usage();
        process.exit(1);
      }
      const idx = cmdPromote(PROJECT_ROOT, args.id, args.to, { force: !!args.force });
      console.log(
        `[prototype-registry] ${args.id}: status=promoted, promotedTo=${JSON.stringify(idx.prototypes[args.id].promotedTo)}`,
      );
      console.log("[prototype-registry] registry updated only — no code was generated.");
      console.log(
        "[prototype-registry] the rebuild-pack pipeline (brief/GDD backfill, style card, asset " +
          "snapshots, mechanics spec) is Phase 4 of the web engine lane design — not built yet.",
      );
    } else if (cmd === "rebuild") {
      const idx = rebuildIndex(PROJECT_ROOT);
      console.log(
        `[prototype-registry] rebuilt registry.json (${Object.keys(idx.prototypes).length} prototypes)`,
      );
    } else {
      usage();
      process.exit(1);
    }
  } catch (e) {
    console.error(`[prototype-registry] ERROR: ${e.message}`);
    process.exit(1);
  }
}
