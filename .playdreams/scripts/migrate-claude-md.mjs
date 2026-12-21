import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { pathToFileURL } from "node:url";
import { hashContent, STOCK_HASHES_PATH } from "./install-into.mjs";
import { readTrack, TRACK_CLAUDE_MARKER } from "./lib/engine-track.mjs";

export const DOCTRINE_PATH = ".playdreams/harness-doctrine.md";
export const IMPORT_LINE = "@.playdreams/harness-doctrine.md";
export const ROUTING_MARKER = "<!-- GENERATED:model-routing";

// A track engine (web) ships a slim CLAUDE.md with a track region instead of the doctrine split,
// so it is never "legacy": only whether its track region is present.
export function migrationStatus(claudeMdContent, { track = null } = {}) {
  if (claudeMdContent == null) return "no-claude-md";
  if (track) return claudeMdContent.includes(TRACK_CLAUDE_MARKER) ? "track-ok" : "track-missing";
  return claudeMdContent.includes(IMPORT_LINE) ? "already-split" : "legacy";
}

export function verifyMigration({
  root = process.cwd(),
  readFile = (p) => nodeFs.readFileSync(p, "utf8"),
  exists = (p) => nodeFs.existsSync(p),
} = {}) {
  const problems = [];
  const claudeAbs = nodePath.join(root, "CLAUDE.md");
  if (!exists(claudeAbs)) return { ok: false, problems: ["CLAUDE.md is missing"] };
  const claude = readFile(claudeAbs);
  if (!claude.includes(IMPORT_LINE))
    problems.push("CLAUDE.md is missing the doctrine @import line");
  if (!claude.includes(ROUTING_MARKER))
    problems.push("CLAUDE.md lost the GENERATED:model-routing markers");

  const doctrineAbs = nodePath.join(root, DOCTRINE_PATH);
  if (!exists(doctrineAbs)) {
    problems.push(`${DOCTRINE_PATH} is missing`);
    return { ok: problems.length === 0, problems };
  }
  const stockAbs = nodePath.join(root, STOCK_HASHES_PATH);
  if (exists(stockAbs)) {
    const stock = JSON.parse(readFile(stockAbs));
    const known = stock[DOCTRINE_PATH] ?? [];
    if (!known.includes(hashContent(readFile(doctrineAbs))))
      problems.push(
        `${DOCTRINE_PATH} was modified from shipped stock (game content may have leaked in)`,
      );
  }
  return { ok: problems.length === 0, problems };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const mode = process.argv.includes("--verify") ? "verify" : "check";
  const root = process.cwd();
  if (mode === "check") {
    const abs = nodePath.join(root, "CLAUDE.md");
    const content = nodeFs.existsSync(abs) ? nodeFs.readFileSync(abs, "utf8") : null;
    let engine = null;
    try {
      engine = JSON.parse(
        nodeFs.readFileSync(nodePath.join(root, ".playdreams/config.json"), "utf8"),
      ).engine;
    } catch {
      /* no/unreadable config — treated as track-less */
    }
    const status = migrationStatus(content, { track: readTrack(nodeFs, root, engine) });
    if (status === "track-ok")
      console.log(`[migrate] status: n/a (${engine} track — track region present)`);
    else if (status === "track-missing")
      console.log(
        `[migrate] status: n/a (${engine} track — track region missing; run node .playdreams/scripts/engine-track.mjs ${engine})`,
      );
    else console.log(`[migrate] status: ${status}`);
    process.exit(0);
  }
  const { ok, problems } = verifyMigration({ root });
  if (ok) {
    console.log("[migrate] [V] verified: split is well-formed and doctrine matches stock");
    process.exit(0);
  }
  for (const p of problems) console.log(`[migrate] [X] ${p}`);
  process.exit(1);
}
