// Removing the harness from what Codex reads: files we share with the user, and the generated skills.
// Used by eject.mjs only.
import fs from "node:fs";
import path from "node:path";
import { hookFileOf, parseSettingsText, serializeSettings } from "../settings-hooks-merge.mjs";
import { CODEX_CONFIG_REL, removeCodexServer, removeGitSafe } from "./codex-mcp-config.mjs";
import { AGENTS_FILE, NEW_AGENTS, withoutBlock } from "./codex-target.mjs";
import { removeUnityServer } from "./codex-unity-server.mjs";
import { CODEX_HOOKS, CODEX_SKILLS, isGeneratedForCodex } from "./host.mjs";

// .codex/hooks.json without our entries: null = nothing of the user's is left.
function withoutHooks(text) {
  const { ok, reason, value, format } = parseSettingsText(text);
  if (!ok) throw new Error(reason);
  let found = false;
  for (const [event, groups] of Object.entries(value.hooks ?? {})) {
    const left = groups.flatMap((g) => {
      const hooks = g.hooks.filter((h) => !hookFileOf(h.command));
      if (hooks.length === g.hooks.length) return [g];
      found = true;
      return hooks.length ? [{ ...g, hooks }] : [];
    });
    if (left.length) value.hooks[event] = left;
    else delete value.hooks[event];
  }
  if (!found) return text;
  if (!Object.keys(value.hooks).length) delete value.hooks;
  return Object.keys(value).length ? serializeSettings(value, format) : null;
}

// AGENTS.md without our block: null = it held no more than the heading we wrote.
function withoutOurBlock(text) {
  const own = withoutBlock(text);
  if (own === null) throw new Error("its PLAYDREAMS BEGIN and END lines are damaged or doubled");
  if (own === text) return text;
  return ["", NEW_AGENTS.trim()].includes(own.trim()) ? null : own;
}

const SHARED = [
  [AGENTS_FILE, withoutOurBlock, "the lines between PLAYDREAMS BEGIN and END"],
  [
    CODEX_HOOKS,
    withoutHooks,
    "every entry that runs .playdreams/hooks/, or Codex may refuse to work",
  ],
  [
    CODEX_CONFIG_REL,
    (text) => removeGitSafe(removeCodexServer(removeUnityServer(text))) || null,
    "[mcp_servers.playdreams]",
  ],
];

/**
 * Our part of the files we share with the user. → { edits: [{ rel, text }], notes }: `text` is what
 * stays, null = the file goes. A link or a file that cannot be read is never touched: a note says so.
 */
export function codexPieces(root) {
  const edits = [];
  const notes = [];
  const kind = (rel) => {
    const stat = fs.lstatSync(path.join(root, rel), { throwIfNoEntry: false });
    if (!stat) return null;
    return stat.isFile() ? "file" : stat.isDirectory() ? "dir" : "link";
  };
  // The first link on the way to `rel`, itself included: what is behind it is not this project's.
  const linkOn = (rel) =>
    rel
      .split("/")
      .map((_, i, parts) => parts.slice(0, i + 1).join("/"))
      .find((p) => kind(p) === "link");
  const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
  for (const [rel, without, ours] of SHARED) {
    const link = linkOn(rel);
    try {
      if (link) throw new Error(`${link} is a link`);
      if (kind(rel) !== "file") continue;
      const text = read(rel);
      const left = without(text);
      if (left !== text) edits.push({ rel, text: left });
    } catch (error) {
      notes.push(`${rel} was not touched: ${error.message}. Take out by hand: ${ours}.`);
    }
  }
  const yours = [];
  const visit = (rel) => {
    const is = kind(rel);
    if (is === "dir")
      for (const name of fs.readdirSync(path.join(root, rel))) visit(`${rel}/${name}`);
    else if (is === "file" && isGeneratedForCodex(rel, read(rel))) edits.push({ rel, text: null });
    else if (is) yours.push(rel);
  };
  const link = linkOn(CODEX_SKILLS);
  if (link) notes.push(`${link} is a link and was not touched.`);
  else visit(CODEX_SKILLS);
  // A skill without a file of ours is named once, by its folder.
  const skill = (rel) => rel.split("/").slice(0, 3).join("/");
  const mixed = new Set(edits.map((e) => skill(e.rel)));
  const names = yours.map((rel) => (mixed.has(skill(rel)) ? rel : skill(rel)));
  if (names.length) notes.push(`Yours, stays: ${[...new Set(names)].join(", ")}`);
  return { edits, notes };
}

/** Removes the folders above `rel` that are empty now. */
export function removeEmptyFolders(root, rel) {
  for (let dir = path.posix.dirname(rel); dir !== "."; dir = path.posix.dirname(dir)) {
    const abs = path.join(root, dir);
    if (!fs.existsSync(abs)) continue;
    if (fs.readdirSync(abs).length) return;
    fs.rmdirSync(abs);
  }
}

/** What eject prints about codexPieces(). */
export function codexLines({ edits, notes }) {
  const lines = [];
  const gone = edits.filter((e) => e.text === null).map((e) => e.rel);
  const cut = edits.filter((e) => e.text !== null).map((e) => e.rel);
  const skills = gone.filter((rel) => rel.startsWith(`${CODEX_SKILLS}/`));
  if (skills.length)
    lines.push(`  ${CODEX_SKILLS}: the ${skills.length} files the harness generated go`);
  if (gone.length > skills.length)
    lines.push(
      `  Nothing of yours in them, they go: ${gone.filter((rel) => !skills.includes(rel)).join(", ")}`,
    );
  if (cut.length)
    lines.push(`  Only the harness part goes, your own text stays: ${cut.join(", ")}`);
  if (cut.includes(CODEX_CONFIG_REL))
    lines.push("    All [mcp_servers.playdreams] settings go, also those you added to it.");
  for (const note of notes) lines.push(`  ${note}`);
  return lines;
}
