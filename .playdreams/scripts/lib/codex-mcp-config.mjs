// The Codex project config for the unified `playdreams` server (plan decision 10): mcp-build.mjs
// writes `.codex/config.toml` `[mcp_servers.playdreams]` with `command = "node"` and the composed
// args. Only that table's `command` and `args` keys are ours: every other key, table and comment in
// the file is kept byte for byte, so a user's own Codex settings survive every recompose. The
// rollback (legacy layout) removes the playdreams table and its subtables, nothing else. Codex
// loads a project config only for a trusted project; it has no channels, so chat there is pull-only
// (`chat_read`). Zero deps, no spawn; the only fs touch is the one file inside the project.
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { unifiedPrefixOf } from "./mcp-renamed.mjs";

export const CODEX_CONFIG_REL = ".codex/config.toml";

/** One line for install/build output: Codex ignores a project config until the project is trusted. */
export const CODEX_TRUST_HINT =
  "Codex: start `codex` in this project folder (or any folder inside it) and answer yes to its trust prompt — Codex ignores .codex/config.toml (and the playdreams server) in an untrusted project. Declined before? Remove this project's [projects] entry from your Codex user config, then restart codex.";
const HEADER = /^\s*\[\s*mcp_servers\s*\.\s*(?:playdreams|"playdreams")\s*\]\s*(?:#.*)?$/;
const SUB_HEADER = /^\s*\[\s*mcp_servers\s*\.\s*(?:playdreams|"playdreams")\s*\./;
const ANY_HEADER = /^\s*\[/;
const OWN_KEY = /^\s*(command|args)\s*=/;

const tomlString = (s) => JSON.stringify(String(s));

// Codex spawns a stdio server in the SESSION cwd, and that can be any folder inside the project: it
// reads `.codex/config.toml` from parent folders and the git root too, and its `cwd` key is taken
// verbatim (a relative one resolves against that same session cwd). So the bare relative script
// path fails from `Game/` or any subfolder. This `node -e` launcher takes the composed script path
// as argv[1], finds the nearest ancestor of the cwd that holds it, chdirs there (the project root,
// where Claude starts the server too), sets argv[1] absolute so the server's entry check passes,
// and imports it. Outside any project it names the script on stderr and exits 1.
export const CODEX_LAUNCHER = [
  "const{existsSync}=require('fs'),P=require('path'),{pathToFileURL}=require('url');",
  "const rel=process.argv[1];let d=process.cwd();",
  "for(;;){const s=P.join(d,rel);",
  "if(existsSync(s)){process.chdir(d);process.argv[1]=s;import(pathToFileURL(s).href);break}",
  "const up=P.dirname(d);",
  "if(up===d){console.error('[playdreams] '+rel+' not found in '+process.cwd()+' or any parent folder; start codex inside the project');process.exit(1)}",
  "d=up}",
].join("");

/**
 * `{ command, args }` for Codex from the composed .mcp.json, or null unless it is the unified
 * layout (a playdreams server and no pd- server it replaces). The legacy layout keeps playdreams
 * beside the pd- servers, but the pre-unified harness generated no Codex MCP table at all.
 */
export function codexEntryFor(composed) {
  const servers = composed?.mcpServers ?? {};
  const e = servers.playdreams;
  if (!e || !Array.isArray(e.args)) return null;
  if (Object.keys(servers).some((n) => unifiedPrefixOf(n))) return null;
  return { command: "node", args: ["-e", CODEX_LAUNCHER, "--", ...e.args.map(String)] };
}

// Lines keep their own ending, so a CRLF, LF or mixed file round-trips byte for byte: every kept
// line is written back with its own EOL, and a line we add takes the file's first EOL (LF if none).
function splitLines(text) {
  const parts = String(text ?? "").match(/[^\n]*\n|[^\n]+$/g) ?? [];
  return parts.map((p) => {
    if (p.endsWith("\r\n")) return { text: p.slice(0, -2), eol: "\r\n" };
    if (p.endsWith("\n")) return { text: p.slice(0, -1), eol: "\n" };
    return { text: p, eol: "" };
  });
}
const eolOf = (lines) => lines.find((l) => l.eol)?.eol ?? "\n";
const joinLines = (lines, eol) => lines.map((l) => l.text + (l.eol || eol)).join("");

/** Body lines of the table with our two keys removed (a multi-line `args = [` array included). */
function foreignLines(body) {
  const out = [];
  let inArray = false;
  for (const line of body) {
    if (inArray) {
      if (line.text.includes("]")) inArray = false;
      continue;
    }
    if (OWN_KEY.test(line.text)) {
      if (/^\s*args\s*=\s*\[/.test(line.text) && !line.text.includes("]")) inArray = true;
      continue;
    }
    out.push(line);
  }
  return out;
}

/** `text` with the playdreams table's command/args set to `entry`. Pure and idempotent. */
export function upsertCodexServer(text, entry) {
  const lines = splitLines(text);
  const eol = eolOf(lines);
  const own = [
    "[mcp_servers.playdreams]",
    `command = ${tomlString(entry.command)}`,
    `args = [${entry.args.map(tomlString).join(", ")}]`,
  ].map((t) => ({ text: t, eol }));
  const start = lines.findIndex((l) => HEADER.test(l.text));
  if (start === -1) {
    const lead = lines.length ? [...lines, { text: "", eol }] : [];
    return joinLines([...lead, ...own], eol);
  }
  let end = lines.findIndex((l, i) => i > start && ANY_HEADER.test(l.text));
  if (end === -1) end = lines.length;
  const kept = foreignLines(lines.slice(start + 1, end));
  return joinLines([...lines.slice(0, start), ...own, ...kept, ...lines.slice(end)], eol);
}

/**
 * `text` without the playdreams table and its `[mcp_servers.playdreams.*]` subtables (a subtable
 * alone would declare a command-less server Codex refuses), plus the one blank line upsert put
 * before a table it appended at the end. Every other line is kept. Pure and idempotent.
 */
export function removeCodexServer(text) {
  const src = String(text ?? "");
  const lines = splitLines(src);
  const out = [];
  let skipping = false;
  for (const line of lines) {
    if (ANY_HEADER.test(line.text)) skipping = HEADER.test(line.text) || SUB_HEADER.test(line.text);
    if (!skipping) out.push(line);
  }
  if (out.length === lines.length) return src;
  while (out.length && out.at(-1).text === "") out.pop();
  return out.length ? joinLines(out, eolOf(lines)) : "";
}

// The accepted Codex reviewer selection (lib/codex-models.mjs SELECTION_FILE), spelled out here to
// keep this module dependency-free.
const CODEX_SELECTION_REL = ".playdreams/var/state/codex-models.json";

/**
 * True when the project uses Codex, so a new `.codex/` root dir is expected: `.codex/` already
 * exists, `.playdreams/config.json` opts in with `"codex": { "mcp": true }`, a Codex reviewer
 * model was accepted, or it is the art profile (a standalone install whose one surface is the
 * playdreams server, shipped for Codex too). Otherwise mcp-build never creates the dir.
 */
export function codexInUse(root, fsLike = nodeFs) {
  const exists = (rel) => {
    try {
      fsLike.statSync(join(root, rel));
      return true;
    } catch {
      return false;
    }
  };
  if (exists(".codex") || exists(CODEX_SELECTION_REL)) return true;
  try {
    const cfg = JSON.parse(fsLike.readFileSync(join(root, ".playdreams/config.json"), "utf8"));
    return cfg?.codex?.mcp === true || cfg?.installProfile === "art";
  } catch {
    return false;
  }
}

/** mcp-build's one line when it did not create the Codex config. */
export const CODEX_SKIPPED_LINE = `[mcp] skipped ${CODEX_CONFIG_REL}: Codex is not in use here (no .codex/ dir, no accepted Codex reviewer). To use Codex with the playdreams server, set "codex": { "mcp": true } in .playdreams/config.json and rerun mcp-build.mjs.`;

/**
 * Bring the project's Codex config in line with `composed`, in both directions: a composed
 * playdreams server upserts its table; none (the legacy layout, which generated no Codex MCP
 * table) removes it, and a file left empty is deleted. A project not using Codex (codexInUse)
 * gets no new file: `skipped: true`. `check` reads only. → { inSync, wrote, skipped? }.
 */
export function syncCodexConfig(root, composed, { check = false, fsLike = nodeFs } = {}) {
  const entry = codexEntryFor(composed);
  const p = join(root, CODEX_CONFIG_REL);
  let cur = null;
  try {
    cur = fsLike.readFileSync(p, "utf8");
  } catch (err) {
    if (err?.code !== "ENOENT") throw err;
  }
  if (!entry && cur === null) return { inSync: true, wrote: false };
  if (cur === null && !codexInUse(root, fsLike))
    return { inSync: true, wrote: false, skipped: true };
  const next = entry ? upsertCodexServer(cur ?? "", entry) : removeCodexServer(cur);
  // Byte for byte: the transforms keep each line's own EOL, so no normalising here either.
  const inSync = cur !== null && next === cur;
  if (inSync || check) return { inSync, wrote: false };
  if (!entry && next === "") {
    fsLike.rmSync(p, { force: true });
    return { inSync: false, wrote: true };
  }
  fsLike.mkdirSync(dirname(p), { recursive: true });
  fsLike.writeFileSync(p, next);
  return { inSync: false, wrote: true };
}

// mcp-build's report line after syncCodexConfig wrote. Keyed by codexEntryFor, the same predicate the
// sync uses: the legacy layout (the rollback) still lists playdreams, but its table is REMOVED.
export function codexChangeLine(composed) {
  return `[mcp] ${codexEntryFor(composed) ? "wrote" : "removed"} ${CODEX_CONFIG_REL} [mcp_servers.playdreams]`;
}
