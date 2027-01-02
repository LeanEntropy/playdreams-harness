// What projection-build.mjs writes. Skills, commands and roles become skills under
// .agents/skills; commands run only on request. AGENTS.md gets one short block, .codex/hooks.json
// our hook entries; everything else in those two files is the user's and stays byte for byte.
//
// The source texts are written for Codex. The build adds the name of a command, the engine in the path
// of its manual, and the `$` before the name of a skill the project has.
import { join } from "node:path";
import { AFTER_TOOLS, CHECKS, listFor } from "../../hooks/lib/codex-checks.mjs";
import {
  mergeHookEntries,
  parseSettingsText,
  serializeSettings,
} from "../settings-hooks-merge.mjs";
import { agentsBlock, BLOCK_BEGIN, BLOCK_END } from "./codex-block.mjs";
import { CODEX_LAUNCHER } from "./codex-mcp-config.mjs";
import { markerFor } from "./engine-manual.mjs";
import { readTrack } from "./engine-track.mjs";
import {
  CODEX_HOOKS,
  CODEX_SKILLS,
  codexPathFor,
  commandsDir,
  isGeneratedForCodex,
  requestOnlyFile,
  yamlMarker,
} from "./host.mjs";
import { composePersona } from "./persona-compose.mjs";

const names = (fsLike, root, dir) =>
  fsLike.existsSync(join(root, dir)) ? fsLike.readdirSync(join(root, dir)).map(String) : [];

/** The project's engine; a config without one is read as web. */
export const engineIn = (fsLike, root) => {
  const text = read(fsLike, root, ".playdreams/config.json");
  return (text && JSON.parse(text).engine) || "web";
};

const engineSkills = (fsLike, root, engine) =>
  readTrack(fsLike, root, engine)?.skills ??
  ["skills", `engines/${engine}/skills`].flatMap((d) => names(fsLike, root, `.playdreams/${d}`));

/**
 * The names of the commands a Codex project has: its engine's track, else those it was given. A
 * command that only starts the skill of its own name is left out: on Codex both would be that skill.
 */
export const codexCommands = (fsLike, root, engine = engineIn(fsLike, root)) => {
  const skills = engineSkills(fsLike, root, engine);
  return (readTrack(fsLike, root, engine)?.commands ?? names(fsLike, root, commandsDir()))
    .filter((file) => file.endsWith(".md"))
    .map((file) => file.replace(/\.md$/, ""))
    .filter((name) => !skills.includes(name));
};

// Every name the user can call: the commands, and the skills of this engine.
function callable(fsLike, root) {
  const engine = engineIn(fsLike, root);
  return [...codexCommands(fsLike, root, engine), ...engineSkills(fsLike, root, engine)];
}

// `/name` becomes `$name`, for the commands and skills that exist here.
const dollarNames = (text, { fsLike, root }) =>
  text
    .replaceAll(
      "engines/<engine>/doctrine.md",
      () => `engines/${engineIn(fsLike, root)}/doctrine.md`,
    )
    .replace(
      new RegExp(`(?<![\\w./>*-])/(${callable(fsLike, root).join("|")})(?![\\w/-]|\\.\\w)`, "g"),
      (_, name) => `$${name}`,
    );

// --- the block in AGENTS.md ------------------------------------------------------------------

export { BLOCK_BEGIN, BLOCK_END };
export const AGENTS_FILE = "AGENTS.md";
const AGENTS_LIMIT = 32 * 1024; // Codex reads no more and cuts the end without a word

export const NEW_AGENTS = "# This game: your own rules\n";
const count = (text, s) => text.split(s).length - 1;

/** `text` without our block; null when the markers are damaged or doubled (then touch nothing). */
export function withoutBlock(text) {
  const begins = count(text, BLOCK_BEGIN);
  const ends = count(text, BLOCK_END);
  if (!begins && !ends) return text;
  const from = text.indexOf(BLOCK_BEGIN);
  const to = text.indexOf(BLOCK_END);
  if (begins !== 1 || ends !== 1 || to < from) return null;
  return text.slice(0, from) + text.slice(to + BLOCK_END.length).replace(/^\r?\n(\r?\n)?/, "");
}

/** `text` with our block first and every other byte kept; null when the markers are damaged. */
export function withBlock(text, engine = "web") {
  const own = withoutBlock(text);
  if (own === null) return null;
  const bom = own.startsWith("\uFEFF") ? "\uFEFF" : "";
  const eol = /\r?\n/.exec(text)?.[0] ?? "\n";
  return bom + `${agentsBlock(engine)}\n\n`.replaceAll("\n", () => eol) + own.slice(bom.length);
}

// --- the hook entries ------------------------------------------------------------------------

// Codex asks the user to accept a hook again when its text changes, so this line must stay the same
// in every release and for every engine. It finds the project root from any folder inside it.
const lineFor = (file) => `node -e "${CODEX_LAUNCHER}" -- .playdreams/hooks/${file}`;
export const HOOK_COMMAND = lineFor("codex-hook.mjs");
// An entry of its own: after a cut-off update the translator may be the wrong version.
export const RECOVER_COMMAND = lineFor("update-recover.mjs");

const group = (more, matcher = "") => [
  { matcher, hooks: [{ type: "command", command: HOOK_COMMAND, timeout: 30, ...more }] },
];
/** Our entries for .codex/hooks.json: one for each event on the project's list (lib/codex-checks.mjs). */
export function hookEntries(list) {
  const hooks = Object.fromEntries(Object.keys(CHECKS[list]).map((event) => [event, group()]));
  hooks.PreToolUse = group({ onFailure: "block" });
  hooks.PostToolUse = group({}, AFTER_TOOLS);
  hooks.SessionStart[0].hooks.unshift({ type: "command", command: RECOVER_COMMAND, timeout: 60 });
  return { hooks };
}

/** { text } for .codex/hooks.json from its old text (null = no file), or { manual: reason }. */
export function withHooks(old, list) {
  const text = old ?? "{}\n";
  const parsed = parseSettingsText(text);
  if (!parsed.ok) return { manual: `it cannot be read as JSON (${parsed.reason})` };
  const { value, format } = parsed;
  const keepsBytes = serializeSettings(value, format) === text || old === null;
  const res = mergeHookEntries({
    target: value,
    stock: hookEntries(list),
    hookExists: () => true, // an entry that is not ours is the user's, whatever it runs
  });
  if (res.error) return { manual: res.error };
  if (!res.changes.length) return { text };
  if (!keepsBytes) return { manual: "writing it would change the layout of your own entries" };
  return { text: serializeSettings(value, format) };
}

// --- the target ------------------------------------------------------------------------------

function read(fsLike, root, rel) {
  const abs = join(root, rel);
  return fsLike.existsSync(abs) ? String(fsLike.readFileSync(abs, "utf8")) : null;
}
const skillDir = (file) => file.split("/").slice(0, 3).join("/");

export const CodexTarget = {
  name: () => "codex",
  folder: ".agents/",
  pruneRoots: [CODEX_SKILLS],
  pathFor: codexPathFor,
  isGenerated: isGeneratedForCodex,

  /** The command sources; skills and roles come from the common list. */
  sources: (fsLike, root) =>
    codexCommands(fsLike, root)
      .map((n) => `${commandsDir()}/${n}.md`)
      .filter((rel) => fsLike.existsSync(join(root, rel))),

  transform(content, rel, models, ctx) {
    const to = codexPathFor(rel);
    // A project skill is the user's own text, and only Markdown is written for a reader.
    if (rel.startsWith(".playdreams/project-skills/") || !rel.endsWith(".md"))
      return ctx.mark(content, rel);
    const crlf = content.includes("\r\n");
    const back = (text) => (crlf ? text.replaceAll("\n", "\r\n") : text);
    const text = content.replaceAll("\r\n", "\n");
    if (to.endsWith("/role.md")) {
      const c = composePersona({ ...ctx, rel, text, models });
      if (c.legacy) throw new Error(`${rel}: a persona without \`layer: role\` has no Codex form`);
      const { role, base, deps } = c.revs;
      const marker = markerFor(`${rel} role=${role} base=${base} deps=${deps}`);
      return back(`${marker}\n\n${dollarNames(c.rest.trimStart(), ctx)}`);
    }
    const out = rel.startsWith(`${commandsDir()}/`)
      ? text.replace(/^---\n/, () => `---\nname: ${to.split("/")[2]}\n`)
      : text;
    return ctx.mark(back(dollarNames(out, ctx)), rel);
  },

  /** The files beside the 1:1 list: { outputs: [source, file, text][], notes: string[] }. */
  extras(fsLike, root) {
    const outputs = CodexTarget.sources(fsLike, root).map((rel) => [
      rel,
      requestOnlyFile(codexPathFor(rel)),
      `${yamlMarker(rel)}\npolicy:\n  allow_implicit_invocation: false\n`,
    ]);
    const notes = [];
    const agents = withBlock(read(fsLike, root, AGENTS_FILE) ?? NEW_AGENTS, engineIn(fsLike, root));
    if (agents === null)
      notes.push(
        `${AGENTS_FILE} was NOT changed: its PLAYDREAMS BEGIN and END lines are damaged or doubled. Delete them and run this again.`,
      );
    else {
      outputs.push(["the harness block", AGENTS_FILE, agents]);
      const size = Buffer.byteLength(agents);
      if (size > AGENTS_LIMIT)
        notes.push(
          `${AGENTS_FILE} has ${size} bytes. Codex reads ${AGENTS_LIMIT} and cuts the end.`,
        );
    }
    if (fsLike.existsSync(join(root, "AGENTS.override.md")))
      notes.push(`AGENTS.override.md hides ${AGENTS_FILE}: Codex does not see the harness block.`);
    const hooks = withHooks(read(fsLike, root, CODEX_HOOKS), listFor(root));
    if (hooks.manual)
      notes.push(
        `${CODEX_HOOKS} was NOT changed: ${hooks.manual}. The checks run only with these entries, add them by hand:\n${JSON.stringify(hookEntries(listFor(root)), null, 2)}`,
      );
    else outputs.push(["the harness hooks", CODEX_HOOKS, hooks.text]);
    return { outputs, notes };
  },

  /** `outputs` without the skills whose name a user's own skill has; each one adds a note. */
  keepUserSkills(fsLike, root, outputs, notes) {
    const files = outputs.map(([, file]) => file).filter((f) => f.startsWith(`${CODEX_SKILLS}/`));
    const theirs = [...new Set(files.map(skillDir))].filter((dir) => {
      const text = read(fsLike, root, `${dir}/SKILL.md`);
      return text !== null && !isGeneratedForCodex(`${dir}/SKILL.md`, text);
    });
    for (const dir of theirs)
      notes.push(`${dir} is your own skill and stays. Rename it to get the harness's.`);
    return outputs.filter(([, file]) => !theirs.includes(skillDir(file)));
  },
};
