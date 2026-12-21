// art-studio — the art registry CLI: register hand-made or externally made art, scan, backfill
// the ledgers, list/show records, verify the tree, print the current actor.
//
//   node .playdreams/scripts/art-studio.mjs register --file <p> [--file <p>…] --origin <o>
//        [--tool t] [--provider p] [--model m] [--prompt <s> | --prompt-file <f>]
//        [--ref role=path]… [--cost-usd n] [--parent <artId>]… [--label l] [--set]
//   node .playdreams/scripts/art-studio.mjs import (--path-id <p-…> | --path <rel>) --sha256 <s>
//        --rev <r> [--dest <folder>] [--confirm-overwrite]   # a version from any working copy
//   node .playdreams/scripts/art-studio.mjs scan [--full]
//   node .playdreams/scripts/art-studio.mjs backfill [--dry-run]
//   node .playdreams/scripts/art-studio.mjs list [--json] [--location l] [--kind k] [--actor a]
//        [--model m] [--limit n]
//   node .playdreams/scripts/art-studio.mjs show <artId|path>
//   node .playdreams/scripts/art-studio.mjs verify     # verdict.mjs: 1 unregistered/changed, 2 nothing to check
//   node .playdreams/scripts/art-studio.mjs whoami
//   node .playdreams/scripts/art-studio.mjs refs migrate   # blobs/ -> committed refs/, copy only
//   node .playdreams/scripts/art-studio.mjs trash list | restore <trashId> [--workdir <dir>] | empty --yes
import "./lib/script-run.mjs";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { importVersion } from "./art-import-version.mjs";
import { refreshIndex } from "./art-index-refresh.mjs";
import { migrateRefs } from "./art-refs.mjs";
import { loadIndex, ORIGINS, pathKey } from "./art-registry.mjs";
import { backfillArt } from "./art-registry-backfill.mjs";
import {
  classifyLocation,
  locationContext,
  MEDIA_EXT,
  mediaKindOf,
  probeMedia,
  toRepoRel,
} from "./art-registry-media.mjs";
import { actorFromEnv, recordArt } from "./art-registry-record.mjs";
import { refreshArt } from "./art-registry-refresh.mjs";
import { listMedia, scanArt } from "./art-registry-scan.mjs";
import { trashCmd } from "./art-trash-cli.mjs";
import { assertOwned, cliTarget, relInside, SCRIPT_ROOT } from "./art-write-root.mjs";
import { isEntrypoint } from "./entrypoint.mjs";
import { nonEmpty, report, verdict } from "./verdict.mjs";

const MULTI = new Set(["file", "ref", "parent"]);
const BOOL = new Set(["set", "full", "dry-run", "json", "confirm-overwrite", "yes"]);

function parse(argv) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) {
      opts._.push(a);
      continue;
    }
    const k = a.slice(2);
    if (BOOL.has(k)) {
      opts[k] = true;
      continue;
    }
    const v = argv[++i];
    if (v === undefined) throw new Error(`--${k} needs a value`);
    if (MULTI.has(k)) opts[k] = [...(opts[k] ?? []), v];
    else opts[k] = v;
  }
  return opts;
}

const extOf = (p) => String(p).split(".").pop().toLowerCase();

function refOf(cwd, spec) {
  const i = spec.indexOf("=");
  if (i < 1) throw new Error(`--ref must be role=path, got "${spec}"`);
  const role = spec.slice(0, i);
  const p = spec.slice(i + 1);
  if (/^https?:\/\//i.test(p)) return { role, url: p };
  if (mediaKindOf(p) === "model")
    throw new Error(`--ref ${role}: a 3D model cannot be a reference`);
  const abs = resolve(cwd, p);
  return { role, path: abs, bytes: readFileSync(abs), mimeType: MEDIA_EXT[extOf(p)]?.mediaType };
}

function register(o, { cwd, env, stdout, stderr, home }) {
  // The records land in the cwd's checkout (art-write-root.mjs), never another one.
  const target = cliTarget({ cwd, home });
  const files = o.file ?? [];
  if (!files.length) throw new Error("register needs at least one --file");
  if (!ORIGINS.includes(o.origin)) throw new Error(`--origin must be one of ${ORIGINS.join(", ")}`);
  const text = o["prompt-file"] ? readFileSync(resolve(cwd, o["prompt-file"]), "utf8") : o.prompt;
  const costUsd = o["cost-usd"] === undefined ? null : Number(o["cost-usd"]);
  if (costUsd !== null && !Number.isFinite(costUsd)) throw new Error("--cost-usd must be a number");
  const base = {
    origin: o.origin,
    actor: actorFromEnv(env),
    generator: {
      tool: o.tool ?? "art-studio-register",
      provider: o.provider ?? null,
      model: o.model ?? null,
      op: null,
    },
    prompt: text === undefined ? null : { user: text, sent: text },
    refs: (o.ref ?? []).map((r) => refOf(cwd, r)),
    cost: costUsd === null ? null : { estUsd: null, actualUsd: costUsd, basis: "declared" },
    parents: o.parent ?? [],
    label: o.label ?? null,
    stderr,
  };
  const groups = o.set ? [files] : files.map((f) => [f]);
  let code = 0;
  for (const group of groups) {
    const abs = group.map((f) => resolve(cwd, f));
    for (const a of abs) assertOwned(target, relInside(target, a));
    const r = recordArt(target.root, { ...base, files: abs, ...(o.set ? { kind: "set" } : {}) });
    if (r.artId) stdout(`${r.artId}\n`);
    else {
      stderr(`[art-studio] not registered (${r.error}): ${group.join(", ")}\n`);
      code = 1;
    }
  }
  stderr(`[art-studio] recorded in: ${target.label}\n`);
  return code;
}

/** Import one version into the cwd's checkout (art-import-version.mjs); one line names it. */
function importCmd(o, { cwd, env, stdout, stderr, home, runGit }) {
  const target = cliTarget({ cwd, home, ...(runGit ? { runGit } : {}) });
  refreshIndex(target.root, { jobs: null }); // cached git facts only: a one-shot CLI never spawns
  const sel = o["path-id"] !== undefined ? { pathId: o["path-id"] } : { path: o.path };
  const req = { ...sel, sha256: o.sha256, rev: o.rev, dest: o.dest };
  req.confirmOverwrite = o["confirm-overwrite"] === true;
  const out = importVersion(target.root, target, req, { actor: actorFromEnv(env), jobs: null });
  stdout(`${JSON.stringify(out)}\n`);
  stderr(`[art-studio] imported into: ${target.label}\n`);
  return 0;
}

const newer = (a, b) => String(a.createdAt ?? "") >= String(b.createdAt ?? "");

/** path key -> { rel, rec, expected }: the newest live record per file, superseded ones as fallback. */
function currentByPath(records) {
  const out = new Map();
  for (const pass of [false, true])
    for (const rec of records.values()) {
      if (Boolean(rec.supersededBy) !== pass || !rec.file) continue;
      const entries = rec.file.members?.length
        ? rec.file.members.map((m) => [m.path, m.sha256])
        : [[rec.file.path, rec.file.sha256]];
      for (const [rel, expected] of entries) {
        const key = pathKey(rel);
        const cur = out.get(key);
        if (cur && (pass || !newer(rec, cur.rec))) continue;
        out.set(key, { rel, rec, expected });
      }
    }
  return out;
}

function verify(cwd, stdout, stderr) {
  const index = loadIndex(cwd);
  const current = currentByPath(index.records);
  const unregistered = listMedia(cwd).filter((rel) => !current.has(pathKey(rel)));
  const changed = [];
  for (const { rel, expected } of current.values()) {
    if (classifyLocation(rel, locationContext(cwd)) === "excluded") continue;
    let got;
    try {
      got = probeMedia(resolve(cwd, rel)).sha256;
    } catch {
      got = "missing";
    }
    if (got !== expected) changed.push({ rel, got });
  }
  stdout(`unregistered (${unregistered.length}):\n`);
  for (const rel of unregistered) stdout(`  ${rel}\n`);
  stdout(`changed (${changed.length}):\n`);
  for (const c of changed)
    stdout(`  ${c.rel}  (${c.got === "missing" ? "missing" : "sha differs"})\n`);
  // The census: every media file on disk plus every record's file. Nothing to look at is not a pass.
  const of = unregistered.length + current.size;
  const bad = unregistered.length + changed.length;
  const v =
    nonEmpty(of, UNIT, "no media files and no registry records were found to verify") ??
    verdict({ status: bad ? "fail" : "pass", checked: of, of, unit: UNIT });
  return report("art-studio", v, {
    log: (s) => stdout(`${s}\n`),
    error: (s) => stderr(`${s}\n`),
  });
}
const UNIT = "media file(s)";

function list(o, cwd, stdout) {
  const ctx = locationContext(cwd);
  const actorMatch = (a, want) =>
    !want || want === a?.type || want === a?.name || want === `${a?.type}:${a?.name}`;
  let recs = [...loadIndex(cwd).records.values()].filter(
    (r) =>
      !r.supersededBy &&
      r.file &&
      (o.location
        ? classifyLocation(r.file.path, ctx) === o.location
        : classifyLocation(r.file.path, ctx) !== "excluded") &&
      (!o.kind || r.file.kind === o.kind) &&
      (!o.model || r.generator?.model === o.model) &&
      actorMatch(r.actor, o.actor),
  );
  recs = recs.reverse().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  if (o.limit !== undefined) recs = recs.slice(0, Math.max(0, Number(o.limit) || 0));
  if (o.json) stdout(`${JSON.stringify(recs, null, 2)}\n`);
  else
    for (const r of recs)
      stdout(`${r.artId}  ${r.createdAt}  ${r.origin.padEnd(13)}  ${r.file.path}\n`);
  return 0;
}

function show(arg, cwd, stdout, stderr) {
  if (!arg) throw new Error("show needs an artId or a path");
  const { records } = loadIndex(cwd);
  let rec = records.get(arg) ?? null;
  if (!rec) {
    let key = null;
    try {
      key = pathKey(toRepoRel(cwd, arg));
    } catch {}
    for (const r of records.values()) {
      const paths = [r.file?.path, ...(r.file?.members ?? []).map((m) => m.path)];
      if (key && paths.some((p) => p && pathKey(p) === key) && (!rec || newer(r, rec))) rec = r;
    }
  }
  if (!rec) {
    stderr(`[art-studio] no record for "${arg}"\n`);
    return 1;
  }
  stdout(`${JSON.stringify(rec, null, 2)}\n`);
  return 0;
}

export function main(argv, io = {}) {
  const cwd = io.cwd ?? process.cwd();
  const env = io.env ?? process.env;
  const stdout = io.stdout ?? ((s) => process.stdout.write(s));
  const stderr = io.stderr ?? ((s) => process.stderr.write(s));
  try {
    const [cmd, ...rest] = argv;
    const o = parse(rest);
    // An injected cwd (tests) is its own project; else this script's checkout's repository.
    const home = io.home ?? (io.cwd ? io.cwd : SCRIPT_ROOT);
    if (cmd === "register") return register(o, { cwd, env, stdout, stderr, home });
    if (cmd === "import")
      return importCmd(o, { cwd, env, stdout, stderr, home, runGit: io.runGit });
    if (cmd === "scan") {
      const r = scanArt(cwd, { full: Boolean(o.full) });
      const summary = { ...r, added: r.added.length, superseded: r.superseded.length };
      stdout(`${JSON.stringify(summary)}\n`);
      return 0;
    }
    if (cmd === "backfill") {
      stdout(`${JSON.stringify(backfillArt(cwd, { dryRun: Boolean(o["dry-run"]) }))}\n`);
      return 0;
    }
    if (cmd === "list" || cmd === "show") {
      // The shared read-time refresh (art-registry-refresh.mjs). Work left is said once, on stderr,
      // so stdout keeps its shape; running the command again carries on from where it stopped.
      // `verify` is the read-only AUDIT of what is unregistered or changed, so it never refreshes.
      const r = refreshArt(cwd);
      refreshIndex(cwd, { jobs: null }); // a one-shot CLI: cached git facts only, never a spawn
      if (!r.complete)
        stderr(
          `[art-studio] scan: incomplete${r.remaining ? ` (${r.remaining.dirs} dir(s), ${r.remaining.files} file(s) left)` : ` (${r.error})`} — run again for the rest
`,
        );
    }
    if (cmd === "list") return list(o, cwd, stdout);
    if (cmd === "show") return show(o._[0], cwd, stdout, stderr);
    if (cmd === "verify") return verify(cwd, stdout, stderr);
    if (cmd === "refs" && o._[0] === "migrate") {
      stdout(`${JSON.stringify(migrateRefs(cliTarget({ cwd, home }).root))}
`);
      return 0;
    }
    if (cmd === "trash") return trashCmd(o, { cwd, home, stdout, stderr });
    if (cmd === "whoami") {
      stdout(`${JSON.stringify(actorFromEnv(env))}\n`);
      return 0;
    }
    stderr(
      "usage: art-studio.mjs register|import|scan|backfill|list|show|verify|whoami|refs migrate|trash (see --help)\n",
    );
    return 2;
  } catch (e) {
    stderr(`[art-studio] ${e?.message ?? e}\n`);
    return 1;
  }
}

if (isEntrypoint(import.meta.url)) process.exitCode = main(process.argv.slice(2));
