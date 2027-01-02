// The Unity editor's tool server in a Codex project: a second table in .codex/config.toml, beside
// [mcp_servers.playdreams] (lib/codex-mcp-config.mjs). mcp-build.mjs writes it. Codex documents no way to
// put a variable into an address, so the address is written as it is; the key only as the NAME of its
// variable. The table carries a hash of our own lines: once the user changed one, it is theirs and stays.
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { CODEX_CONFIG_REL, eolOf, joinLines, splitLines } from "./codex-mcp-config.mjs";

/** The longest wait in our Unity skills is 9 minutes (unity-playmode-smoke). Codex's own limit is 60 s. */
export const UNITY_TOOL_SECONDS = 600;

const HEADER = /^\s*\[\s*mcp_servers\s*\.\s*(?:unity|"unity"|'unity')\s*\]\s*(?:#.*)?$/;
const ANY_HEADER = /^\s*\[/;
const SERVERS = /^\s*\[\s*mcp_servers\s*\]\s*(?:#.*)?$/;
const MARK = /^# written by mcp-build\.mjs, ([0-9a-f]{12}); change a line and the table is yours$/;
const hash = (lines) => createHash("sha256").update(lines.join("\n")).digest("hex").slice(0, 12);

/**
 * The server for Codex from the composed layout and the project's variables → { entry } | { why } | {}.
 * `why` says what is missing, without any value. {}: this project has no Unity server.
 */
export function unityEntryFor(composed, vars) {
  const server = composed?.mcpServers?.unity;
  if (!server) return {};
  const byHand = "Add it yourself with `codex mcp add`.";
  if (!server.url) return { why: `the "unity" server is a program of yours. ${byHand}` };
  const missing = [];
  const url = String(server.url).replace(/\$\{(\w+)\}/g, (_, name) => {
    if (!vars[name]) missing.push(name);
    return vars[name] ?? "";
  });
  if (missing.length)
    return {
      why: `its address is not known. Set ${missing.join(", ")} in .env, then run this again.`,
    };
  const auth = server.headers?.Authorization;
  const name = /^Bearer \$\{(\w+)\}$/.exec(auth ?? "")?.[1];
  if (auth && !name)
    return {
      why: "its key is not given as the name of a variable, and a key is never written here.",
    };
  const key = name && vars[name];
  let at;
  try {
    at = new URL(url);
  } catch {
    return { why: "its address is not a web address." };
  }
  if (!/^https?:$/.test(at.protocol)) return { why: "its address is not a web address." };
  if (at.username || at.password || at.search || at.hash || (key && url.includes(key)))
    return { why: `its address may hold a key, and a key is never written here. ${byHand}` };
  return { entry: { url, ...(name ? { keyName: name } : {}) } };
}

const tableFor = ({ url, keyName }) => {
  const lines = [
    `url = ${JSON.stringify(url)}`,
    ...(keyName ? [`bearer_token_env_var = ${JSON.stringify(keyName)}`] : []),
    `tool_timeout_sec = ${UNITY_TOOL_SECONDS}`,
  ];
  const mark = `# written by mcp-build.mjs, ${hash(lines)}; change a line and the table is yours`;
  return ["[mcp_servers.unity]", mark, ...lines];
};

/** Where a Unity server stands in the file: { from, to } when it is ours, "theirs", or null. */
function find(lines) {
  const from = lines.findIndex((l) => HEADER.test(l.text));
  let table = "";
  for (const [i, { text }] of lines.entries()) {
    if (i === from) continue;
    if (ANY_HEADER.test(text)) {
      table = SERVERS.test(text) ? "servers" : "other";
      if (/^\s*\[+\s*mcp_servers\s*\.\s*["']?unity["']?\s*[.\]]/.test(text)) return "theirs";
    } else if (!table && /^\s*mcp_servers\s*\.\s*["']?unity["']?\s*[.=]/.test(text))
      return "theirs";
    else if (table === "servers" && /^\s*["']?unity["']?\s*[.=]/.test(text)) return "theirs";
  }
  if (from < 0) return null;
  const mark = MARK.exec(lines[from + 1]?.text ?? "");
  let to = from + 2;
  while (to < lines.length && /^\w+ = /.test(lines[to].text)) to++;
  const body = lines.slice(from + 2, to).map((l) => l.text);
  if (!mark || mark[1] !== hash(body)) return "theirs";
  // A key further down, after a blank line or a comment, was added by the user.
  const next = lines.findIndex((l, i) => i >= to && !/^\s*(?:#.*)?$/.test(l.text));
  return next < 0 || ANY_HEADER.test(lines[next].text) ? { from, to } : "theirs";
}

/** `text` with our table set to `entry` → { text, theirs? }. Every other line keeps its bytes. */
export function upsertUnityServer(text, entry) {
  const lines = splitLines(text);
  const at = find(lines);
  if (at === "theirs") return { text, theirs: true };
  const eol = eolOf(lines);
  const own = tableFor(entry).map((t) => ({ text: t, eol }));
  if (at)
    return { text: joinLines([...lines.slice(0, at.from), ...own, ...lines.slice(at.to)], eol) };
  const lead = lines.length ? [...lines, { text: "", eol }] : [];
  return { text: joinLines([...lead, ...own], eol) };
}

/** `text` without our table and the blank line put before it. A table of the user's stays. */
export function removeUnityServer(text) {
  const lines = splitLines(text);
  const at = find(lines);
  if (!at || at === "theirs") return text;
  const from = lines[at.from - 1]?.text === "" ? at.from - 1 : at.from;
  return joinLines([...lines.slice(0, from), ...lines.slice(at.to)], eolOf(lines));
}

/** Brings the Unity table in line with `composed`. → the lines to print, never with a value in them. */
export function syncUnityServer(root, composed, vars, { fsLike = nodeFs } = {}) {
  const file = join(root, CODEX_CONFIG_REL);
  const old = fsLike.existsSync(file) ? String(fsLike.readFileSync(file, "utf8")) : "";
  const write = (text) => {
    if (text === old) return;
    fsLike.mkdirSync(dirname(file), { recursive: true });
    fsLike.writeFileSync(file, text);
  };
  const { entry, why } = unityEntryFor(composed, vars);
  if (!entry && !why) {
    write(removeUnityServer(old));
    return [];
  }
  if (find(splitLines(old)) === "theirs")
    return [`[mcp] ${CODEX_CONFIG_REL}: the "unity" server there is yours and was not changed.`];
  // An address that is unknown now may have been known at the last build: our table then stays.
  if (why)
    return [
      `[mcp] ${CODEX_CONFIG_REL}: the "unity" server was not written: ${why} Until then compile and test with the editor closed (scripts/unity-test.mjs, unity-build.mjs).`,
    ];
  write(upsertUnityServer(old, entry).text);
  const start = entry.keyName
    ? ` Codex takes the key from its own environment, so start it with: node .playdreams/scripts/env-run.mjs --only ${entry.keyName} -- codex`
    : "";
  return [`[mcp] ${CODEX_CONFIG_REL} has the "unity" server.${start}`];
}
