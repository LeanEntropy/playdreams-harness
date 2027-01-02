// What the harness knows about Codex. Hooks import it, so the one
// function that starts a program loads what it needs itself.
import nodeFs from "node:fs";
import { join } from "node:path";
import { compareVersions, versionBelow } from "./codex-families.mjs";
import { markerFor } from "./engine-manual.mjs";

/** Was this program started from a Codex session? Codex gives both names to every command it runs. */
export const inCodexSession = (env = process.env) =>
  Boolean(env.CODEX_THREAD_ID || env.CODEX_SESSION_ID);

/** The oldest Codex we recorded and tested with. Older ones get a warning, never a refusal. */
export const MIN_CODEX = "0.179.0";

/** `--host` may only be codex → {}, or { stop } with the reason; nothing may be written then. */
export function pickHost({ asked }) {
  if (asked === undefined || asked === "codex") return {};
  return { stop: "this is the PlayDreams harness for Codex. Leave out --host" };
}

const askCodexVersion = async () => {
  const { spawnSyncCmd } = await import("./env-child.mjs");
  const opts = { encoding: "utf8", timeout: 15000, windowsHide: true };
  return spawnSyncCmd("codex", ["--version"], opts).stdout;
};

/** What the user must hear about the installed Codex; null for the version we recorded. */
export async function codexVersionNote(ask = askCodexVersion) {
  const update = "npm install -g @openai/codex@latest";
  let found;
  try {
    found = /\d+\.\d+\.\d+(?:-[\w.-]+)?/.exec(await ask())?.[0];
  } catch {
    /* the same as not found */
  }
  if (!found)
    return `Codex was not found. This project needs version ${MIN_CODEX} or newer. Install it: ${update}`;
  if (versionBelow(found, MIN_CODEX))
    return `Codex ${found} is older than ${MIN_CODEX}. Checks on changed files, child agents and skills may not work. Update: ${update}`;
  if (compareVersions(found, MIN_CODEX) === 0) return null;
  return `Codex ${found} is newer than ${MIN_CODEX}, the version we recorded: untested.`;
}

/** Where a project keeps the command sources. */
export const commandsDir = () => ".playdreams/commands";

/** Where the generated file of persona `id` is. */
export const agentFile = (id) => `.agents/skills/${id}/role.md`;

export const CODEX_SKILLS = ".agents/skills";

export const CODEX_HOOKS = ".codex/hooks.json";

/** The last time each kind of event reached hooks/codex-hook.mjs: { <event>: { at, session } }. */
export const CODEX_RECEIPTS = ".playdreams/var/state/codex-hooks.json";
const RECEIPT_FRESH_MS = 2 * 60_000;

/**
 * Do the checks run? Asked by a command of the agent, which is a tool call itself: when they do, its
 * own receipt is seconds old. Only the kinds that were seen are claimed.
 */
export function codexHooksNote(root, { fsLike = nodeFs, now = Date.now() } = {}) {
  let seen = {};
  try {
    seen = JSON.parse(fsLike.readFileSync(join(root, CODEX_RECEIPTS), "utf8")) ?? {};
  } catch {
    /* none yet */
  }
  const age = (kind) => now - Date.parse(seen[kind]?.at ?? "");
  if (!(age("PreToolUse") < RECEIPT_FRESH_MS))
    return "The checks are NOT active: none ran before this command. In Codex, type /hooks and accept the PlayDreams hooks. (In your own terminal this line says nothing: ask the agent to run it.)";
  const kinds = [
    ["PreToolUse", "before a tool"],
    ["PostToolUse", "after an MCP tool or a subagent"],
    ["SessionStart", "session start"],
  ].map(([kind, name]) => `${name} ${age(kind) >= 0 ? "seen" : "not yet seen"}`);
  return `Checks: ${kinds.join(", ")}.`;
}

/** The file a canonical source becomes in a Codex project, or null. */
export function codexPathFor(rel) {
  const p = String(rel).replaceAll("\\", "/");
  let m = /^\.playdreams\/(?:(?:engines\/[^/]+\/)?skills|project-skills)\/([^/]+)\/(.+)$/.exec(p);
  if (m) return `${CODEX_SKILLS}/${m[1]}/${m[2]}`;
  m = /^\.playdreams\/commands\/([^/]+)\.md$/.exec(p);
  if (m) return `${CODEX_SKILLS}/${m[1]}/SKILL.md`;
  m = /^\.playdreams\/(?:engines\/[^/]+\/)?personas\/([^/]+)\/agent\.md$/.exec(p);
  return m ? `${CODEX_SKILLS}/${m[1]}/role.md` : null;
}

/** The settings file that makes a skill run only when the user asks for it. */
export const requestOnlyFile = (skillFile) => skillFile.replace(/SKILL\.md$/, "agents/openai.yaml");

/** The header line of a generated YAML file: the Markdown header as a `#` comment. */
export const yamlMarker = (source) => `#${markerFor(source).slice("<!--".length, -" -->".length)}`;

const HEADER = /^(?:<!--|#) GENERATED from (\.playdreams\/.+?)(?: role=\S+ base=\S+ deps=\S+)? -- /;

/**
 * True when `text`, at `rel` under .agents/skills, was written by our generator: its first body line
 * is our header and names the source of this very path. A user's copy under another name is theirs.
 */
export function isGeneratedForCodex(rel, text) {
  const body = String(text).replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "");
  const source = HEADER.exec(body)?.[1];
  const to = source && codexPathFor(source);
  return Boolean(to) && (rel === to || rel === requestOnlyFile(to));
}
