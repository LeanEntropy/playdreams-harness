// Archive (never delete) central insights a harvest has already resolved, so
// `telemetry-report.mjs --central` stops re-surfacing them. Mirrors the LOCAL side,
// which moves processed insights into a processed log rather than destroying them:
// here the `insights` rows stay put and a fingerprint-keyed `processed_insights`
// side table hides them from /report by default (?includeProcessed=1 shows them).
//
//   node .playdreams/scripts/telemetry-archive-insights.mjs --harvest <harvest-id> \
//     [--note <disposition>] <harvest>-processed.ids <harvest>-fixed.ids --remote
//
// An .ids file is the harvest's own output: one line per resolved insight, the
// fingerprint first ("<sha1>  <id> <category>/<severity>"); `#` lines are comments.
//
// With no --remote/--local it is a DRY RUN: prints the SQL it would execute.
//
// WHY wrangler and not a new authenticated Worker route: archiving is a MUTATION of
// owner-only data. The Worker has exactly two keys — INGEST_KEY (shipped in every
// harness install, write-append only) and REPORT_KEY (owner-only, read). A mutating
// route would need a third auth surface (or would overload REPORT_KEY with write
// scope, so a leaked read token could rewrite history). `wrangler d1 execute` is
// ALREADY owner-only — it runs under the owner's Cloudflare login — so driving it
// adds no auth surface at all. The trade-off (an operator needs wrangler installed)
// is free: the same operator already deploys the Worker with it.
//
// Inserts are BATCHED into multi-row VALUES statements (default 50 rows each), so
// 136 fingerprints are 3 wrangler calls, not 136. INSERT OR IGNORE keeps it
// idempotent — re-archiving the same harvest is a no-op. No DELETE, no DROP, ever.
//
// Each batch goes through `--command`, not `--file`: on --remote, wrangler routes a
// --file through D1's IMPORT api (it warns "your D1 database will be unavailable")
// and that path was observed to hang indefinitely here, while --command uses the
// plain query api and returns in under a second. Statements are therefore emitted
// on ONE line (a newline would break the cmd.exe command line) and length-guarded.
import "./lib/script-run.mjs";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSyncCmd } from "./lib/env-child.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, "..", "..");
export const WRANGLER_CONFIG = ".playdreams/cloudflare/telemetry-worker/wrangler.toml";
export const DATABASE = "playdreams-telemetry";
export const DEFAULT_BATCH = 50;
// cmd.exe's command line caps at 8191 chars; leave room for the wrangler prefix.
export const MAX_COMMAND_CHARS = 6000;

const FINGERPRINT = /^[0-9a-f]{40}$/i;
// harvest/note are interpolated into SQL text; keep them to characters that can never
// terminate a string literal or a statement. Values come from the operator's own CLI,
// but a typo'd quote should fail loudly rather than produce half-valid SQL.
const SAFE_LABEL = /^[A-Za-z0-9 ._:/-]*$/;

// One .ids line = "<sha1>  <id> <category>/<severity>" (or a bare sha1). Blank lines and
// `#` comments are skipped; the fingerprint is the first whitespace-delimited token.
// Anything that is not a 40-char hex sha1 is a hard error — silently dropping a malformed
// line would under-archive and the insight would keep resurfacing with no signal.
export function parseIds(text, label = "<ids>") {
  const out = [];
  const lines = String(text).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith("#")) continue;
    const token = line.split(/\s+/)[0];
    if (!FINGERPRINT.test(token))
      throw new Error(`${label}:${i + 1}: not a sha1 fingerprint: ${JSON.stringify(token)}`);
    out.push(token.toLowerCase());
  }
  return out;
}

// Union of several id lists, first-seen order preserved (stable output => reviewable diff).
export function dedupeIds(lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists)
    for (const fp of list) {
      const k = fp.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(k);
    }
  return out;
}

const lit = (s) => `'${String(s).replace(/'/g, "''")}'`;

export function chunk(items, size = DEFAULT_BATCH) {
  if (!(size > 0)) throw new Error("batch size must be > 0");
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

// Batched, idempotent, append-only. Returns one statement per chunk.
export function buildStatements({
  fingerprints,
  harvest = "",
  note = "",
  batchSize = DEFAULT_BATCH,
}) {
  for (const [name, value] of [
    ["harvest", harvest],
    ["note", note],
  ])
    if (!SAFE_LABEL.test(String(value)))
      throw new Error(
        `--${name} may only contain letters, digits, space and . _ : / - — got ${JSON.stringify(value)}`,
      );
  const bad = fingerprints.find((f) => !FINGERPRINT.test(f));
  if (bad) throw new Error(`not a sha1 fingerprint: ${JSON.stringify(bad)}`);
  return chunk(fingerprints, batchSize).map((batch) => {
    const stmt =
      "INSERT OR IGNORE INTO processed_insights (fingerprint, harvest, note) VALUES " +
      batch.map((f) => `(${lit(f.toLowerCase())}, ${lit(harvest)}, ${lit(note)})`).join(", ") +
      ";";
    if (stmt.length > MAX_COMMAND_CHARS)
      throw new Error(
        `batch statement is ${stmt.length} chars (limit ${MAX_COMMAND_CHARS}) — lower --batch`,
      );
    return stmt;
  });
}

export function buildSql(opts) {
  return `${buildStatements(opts).join("\n")}\n`;
}

// No shell: execStatements spawns through spawnSyncCmd (wrangler.cmd runs via lib/win-cmd.mjs's
// escaped cmd.exe line), so the SQL travels as ONE verbatim argv element. The metacharacter refusal
// stays as defence in depth: buildStatements only ever emits [A-Za-z0-9 '(),;._:/-] on a single
// line, starting with "INSERT" so wrangler's own parser can't mistake it for a flag.
export function wranglerArgs({ sql, remote }) {
  if (/["\n\r%^&|<>]/.test(sql)) throw new Error("refusing to run SQL with shell metacharacters");
  return [
    "d1",
    "execute",
    DATABASE,
    "--config",
    WRANGLER_CONFIG,
    "--command",
    sql,
    remote ? "--remote" : "--local",
    "-y",
  ];
}

// One wrangler call per BATCH (not per fingerprint). Stops at the first failure —
// earlier batches are already committed, and a re-run is a no-op for them.
export function execStatements({ statements, remote, root = ROOT, run = spawnSyncCmd }) {
  const outs = [];
  for (const [i, sql] of statements.entries()) {
    let r;
    try {
      r = run("wrangler", wranglerArgs({ sql, remote }), {
        cwd: root,
        encoding: "utf8",
        timeout: 120000,
      });
    } catch (e) {
      return { ok: false, done: i, out: `could not run wrangler (${e.code ?? e.message})` };
    }
    const out = `${r?.stdout ?? ""}${r?.stderr ?? ""}`.trim();
    if (r?.error)
      return {
        ok: false,
        done: i,
        out:
          r.error.code === "ENOENT"
            ? "wrangler not found — npm i -g wrangler && wrangler login"
            : r.error.message,
      };
    if (r?.status !== 0) return { ok: false, done: i, out };
    outs.push(out);
  }
  return { ok: true, done: statements.length, out: outs.join("\n") };
}

function main(argv) {
  const flag = (name, dflt = "") => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? (argv[i + 1] ?? dflt) : dflt;
  };
  const files = argv.filter((a) => !a.startsWith("--") && !isConsumed(argv, a));
  const harvest = flag("harvest");
  const note = flag("note");
  const batchSize = Number(flag("batch", String(DEFAULT_BATCH)));
  const remote = argv.includes("--remote");
  const local = argv.includes("--local");
  if (!files.length) {
    console.error(
      "usage: telemetry-archive-insights.mjs --harvest <id> [--note <text>] [--batch N] [--remote|--local] <ids-file...>",
    );
    return 2;
  }
  const lists = files.map((f) => parseIds(readFileSync(resolve(ROOT, f), "utf8"), f));
  const fingerprints = dedupeIds(lists);
  const statements = buildStatements({ fingerprints, harvest, note, batchSize });
  console.log(
    `[archive] ${files.length} file(s), ${lists.reduce((n, l) => n + l.length, 0)} ids, ${fingerprints.length} deduped -> ${statements.length} statement(s)`,
  );
  if (!remote && !local) {
    console.log("[archive] dry run (pass --remote or --local to execute):\n");
    console.log(buildSql({ fingerprints, harvest, note, batchSize }));
    return 0;
  }
  const { ok, done, out } = execStatements({ statements, remote });
  console.log(out);
  if (!ok) {
    console.error(`[archive] wrangler failed on statement ${done + 1}/${statements.length}`);
    return 1;
  }
  console.log(
    `[archive] archived ${fingerprints.length} fingerprint(s) on ${remote ? "remote" : "local"} D1`,
  );
  return 0;
}

// A positional is "consumed" when it is the value of a preceding --flag.
function isConsumed(argv, value) {
  const i = argv.indexOf(value);
  const prev = i > 0 ? argv[i - 1] : "";
  return ["--harvest", "--note", "--batch"].includes(prev);
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  // A rejected --harvest/--note or a malformed fingerprint is OPERATOR ERROR, so it exits with the
  // sentence that says how to fix it — not a Node stack trace. Seven separate insights in the
  // 2026-08-13 harvest reported exactly that failure shape on run-log.mjs; repeating it in a script
  // written during the same pass would be its own joke.
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (e) {
    console.error(`[archive] ${e.message}`);
    console.error(
      "usage: telemetry-archive-insights.mjs --harvest <id> [--note <text>] [--batch N] [--remote|--local] <ids-file...>",
    );
    process.exit(1);
  }
}
