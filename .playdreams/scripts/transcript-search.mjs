#!/usr/bin/env node
// SEARCH THIS PROJECT'S OWN PAST SESSIONS. A lexical (BM25) query over the transcripts Claude
// Code already keeps for this project and its worktrees, so a needle fact from an earlier
// session — what the user said about X, which file held Y, what the error was last time Z ran —
// is one command away instead of unrecoverable once a context window has rolled.
//
// This is the retrieval half of the memory layer. A pre-compaction summary is necessarily lossy;
// it is only acceptable BECAUSE the detail it dropped is still addressable here.
//
// WHY LEXICAL. The harness is zero-dependency, so there is no embedding model and no vector
// store — and the needles are identifiers (a file path, a function name, a commit), which is
// exactly what a term index is best at. The tokenizer therefore keeps whole identifiers AND
// their parts: `res://scenes/ui/hud.tscn` is searchable as itself, as `scenes`, as `hud` and as
// `tscn`; `readTranscriptMessages` as itself, as `read`, `transcript`, `messages`.
//
// THE CURRENT SESSION IS EXCLUDED by default: its content is already in the context window of
// whoever is running this, so returning it spends tokens to say what the reader can see. WHICH
// session that is comes from `--session-id`, then CLAUDE_SESSION_ID, then the SessionStart
// records, and only then the newest-mtime guess — and the run prints which of those answered.
//
//   node .playdreams/scripts/transcript-search.mjs --build          # (re)build the index
//   node .playdreams/scripts/transcript-search.mjs --status         # what is indexed
//   node .playdreams/scripts/transcript-search.mjs "boot smoke"     # query
//     --session <id> --session-id <id> --role user|assistant --since <YYYY-MM-DD>
//     --limit N --context N --include-current --json
import "./lib/script-run.mjs";
import { existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { findLatestTranscript } from "../hooks/transcript-locate.mjs";
import { readSessionRecords } from "./session-record.mjs";
import { buildIndex, indexPaths, resolveRows, sessionIdFromPath } from "./transcript-index.mjs";
import { searchIndex, tokenize } from "./transcript-query.mjs";
import { report, unverifiable, verdict } from "./verdict.mjs";

// The query engine lives in its own module (300-line ceiling); these are the names callers and
// tests already import from here.
export { searchIndex, tokenize };

/**
 * The session(s) that count as "now", and WHERE that answer came from. Four sources, tried in
 * order of how much they actually KNOW:
 *
 *   1. `--session-id <id>` — the caller states it. Nothing beats being told.
 *   2. `CLAUDE_SESSION_ID` — the runtime states it.
 *   3. the session records the SessionStart hook wrote from the runtime's own `session_id`
 *      (scripts/session-record.mjs), newest first. Several sessions can share a project, so this
 *      is a directory of live records rather than one file.
 *   4. the mtime heuristic, unchanged, as the last resort: the newest transcript for this root
 *      plus the newest file in the manifest.
 *
 * (4) alone was the whole rule, and it is a GUESS: with two concurrent sessions the
 * older-but-still-live caller excluded the OTHER session and searched its own rows — precisely
 * inverted. It stays only because it is right often enough when nothing better is available, and
 * the caller is now told which source answered.
 */
export function currentSessionIds(root = process.cwd(), opts = {}) {
  const { sessionId = null, env = process.env } = opts;
  if (sessionId) return { ids: [String(sessionId)], source: "--session-id" };
  if (env?.CLAUDE_SESSION_ID)
    return { ids: [String(env.CLAUDE_SESSION_ID)], source: "CLAUDE_SESSION_ID" };

  const recorded = readSessionRecords(root).map((r) => r.sessionId);
  if (recorded.length) return { ids: [recorded[0]], source: "session record" };

  const out = [];
  const latest = findLatestTranscript(root);
  if (latest) out.push(sessionIdFromPath(latest));
  const p = indexPaths(root);
  if (existsSync(p.manifest)) {
    try {
      const files = Object.values(JSON.parse(readFileSync(p.manifest, "utf8")).files ?? {});
      const newest = files.sort((a, b) => b.mtimeMs - a.mtimeMs)[0];
      if (newest) out.push(newest.sessionId);
    } catch {
      /* a corrupt manifest excludes nothing, which is the safe direction */
    }
  }
  return { ids: [...new Set(out)], source: "newest-mtime guess" };
}

function parseArgs(argv) {
  const o = { limit: 10, context: 0, json: false, includeCurrent: false, words: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") o.json = true;
    else if (a === "--include-current") o.includeCurrent = true;
    else if (a === "--build") o.build = true;
    else if (a === "--status") o.status = true;
    else if (a === "--session") o.session = argv[++i];
    else if (a === "--session-id") o.sessionId = argv[++i];
    else if (a === "--role") o.role = argv[++i];
    else if (a === "--since") o.since = argv[++i];
    else if (a === "--limit") o.limit = Number(argv[++i]) || 10;
    else if (a === "--context") o.context = Number(argv[++i]) || 0;
    else o.words.push(a);
  }
  o.query = o.words.join(" ");
  return o;
}

function printStatus(root) {
  const p = indexPaths(root);
  if (!existsSync(p.manifest)) {
    console.log("No transcript index. Build it: transcript-search.mjs --build");
    return unverifiable("no transcript index — build it with --build");
  }
  const m = JSON.parse(readFileSync(p.manifest, "utf8"));
  const rowsFile = resolveRows(root, m);
  const bytes = rowsFile ? readFileSync(rowsFile).length : 0;
  console.log(`Transcript index  ${p.dir}`);
  console.log(`  built    ${m.builtAt}`);
  console.log(`  sessions ${Object.keys(m.files || {}).length}   rows ${m.rowCount}`);
  console.log(`  size     ${(bytes / 1024 / 1024).toFixed(2)} MB`);
  console.log(`  roots    ${(m.roots || []).join("\n           ")}`);
  const sessions = Object.keys(m.files || {}).length;
  return sessions
    ? verdict({ status: "pass", checked: sessions, of: sessions, unit: "indexed session(s)" })
    : unverifiable("the index exists but holds no sessions");
}

async function main(argv, root = process.cwd()) {
  const o = parseArgs(argv);
  if (o.build) {
    const { stats } = await buildIndex({ root });
    console.log(
      `Indexed ${stats.indexed}/${stats.candidates} transcript(s): ${stats.rows} rows, ` +
        `${(stats.indexBytes / 1024 / 1024).toFixed(2)} MB index, ` +
        `${(stats.bytesRead / 1024 / 1024).toFixed(1)} MB read (${stats.reused} unchanged), ` +
        `${(stats.ms / 1000).toFixed(1)}s.`,
    );
    // Indexing nothing is the vacuous pass this contract exists to refuse: no candidate
    // transcripts means the locator found nothing, not that the corpus is up to date.
    return stats.candidates
      ? verdict({
          status: "pass",
          checked: stats.indexed,
          of: stats.candidates,
          unit: "transcript(s)",
        })
      : unverifiable("no candidate transcripts found to index");
  }
  if (o.status) return printStatus(root);
  if (!o.query) {
    usage();
    return verdict({
      status: "fail",
      checked: 0,
      of: 0,
      unit: "argument(s)",
      reason: "no query given",
    });
  }

  const current = o.includeCurrent
    ? { ids: [], source: "--include-current" }
    : currentSessionIds(root, { sessionId: o.sessionId });
  const excludeSessions = current.ids;
  if (!o.json)
    console.log(
      `[transcript-search] current session via ${current.source}` +
        `${current.ids.length ? `: ${current.ids.join(", ")}` : " (none identified)"}`,
    );
  const res = await searchIndex(o.query, { ...o, root, excludeSessions });
  // A search that RAN over a real index and matched nothing is a completed census, not a
  // failure — the messages were all looked at. Only a missing or unusable index is undecided,
  // and that is `unverifiable`: the corpus is there, the instrument is not.
  const searched = () =>
    verdict({
      status: "pass",
      checked: res.manifest.rowCount,
      of: res.manifest.rowCount,
      unit: "indexed message(s)",
      detail: `${res.hits.length} hit(s)`,
    });
  if (o.json) {
    console.log(JSON.stringify({ query: o.query, excludeSessions, ...res }, null, 2));
    return res.error ? unverifiable(res.error) : searched();
  }
  if (res.error) {
    console.log(res.error);
    return unverifiable(res.error);
  }
  if (!res.hits.length) {
    console.log(`No match for "${o.query}" in ${res.manifest.rowCount} indexed messages.`);
    return searched();
  }
  for (const [i, h] of res.hits.entries()) {
    console.log(`[${i + 1}] ${h.score}  ${h.ts || "(no ts)"}  ${h.role}  session ${h.sessionId}`);
    console.log(`    ${h.snippet}`);
    for (const c of h.context ?? []) console.log(`    · ${c.role}:${c.line} ${c.text}`);
    console.log(`    ${h.source}`);
  }
  return searched();
}

function usage() {
  console.log(
    "usage: transcript-search.mjs --build | --status | <query> " +
      "[--session id] [--session-id id] [--role user|assistant] [--since YYYY-MM-DD] " +
      "[--limit N] [--context N] [--include-current] [--json]",
  );
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href)
  main(process.argv.slice(2)).then((v) => {
    process.exitCode = report("transcript-search", v);
  });

export { main, parseArgs };
