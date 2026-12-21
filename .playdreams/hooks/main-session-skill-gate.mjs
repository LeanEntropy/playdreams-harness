// PreToolUse(Skill) core (plan 1.5): a skill whose frontmatter says `mainSessionOnly: true` needs a
// tool only the main interactive session has (the claude.ai Drive MCP, the Artifact tool, Chrome,
// interactive Figma auth) or is a conversation with the user (the GDS design and architecture
// workflows, plans 6.2/6.3). Inside a subagent — the hook input carries an `agent_id` — it is denied
// up front, naming the main session as the place to run it, instead of failing halfway through.
// Routed from pretool-dispatch.mjs. Reads the projected `.claude/skills/<name>/SKILL.md` Claude Code
// loads (canonical `.playdreams/skills/<name>/SKILL.md` as fallback); anything unreadable allows.
import nodeFs from "node:fs";
import { join } from "node:path";

const NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;
const FLAG_RE = /^mainSessionOnly:[ \t]*true[ \t]*$/m;

/** True when the skill's YAML frontmatter declares `mainSessionOnly: true`. */
export function isMainSessionOnly(name, { root, fsLike = nodeFs } = {}) {
  if (!NAME_RE.test(String(name ?? ""))) return false; // plugin skills (`x:y`) are not ours
  for (const rel of [".claude/skills", ".playdreams/skills"]) {
    let text;
    try {
      text = fsLike.readFileSync(join(root, rel, name, "SKILL.md"), "utf8");
    } catch {
      continue;
    }
    const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
    return Boolean(fm && FLAG_RE.test(fm[1].replace(/\r/g, "")));
  }
  return false;
}

export function decide(payload, { root, fsLike = nodeFs } = {}) {
  if (payload?.tool_name !== "Skill" || !payload.agent_id) return { block: false };
  const name = String(payload.tool_input?.skill ?? "").replace(/^\//, "");
  const base = root ?? (process.env.CLAUDE_PROJECT_DIR || payload.cwd || process.cwd());
  if (!isMainSessionOnly(name, { root: base, fsLike })) return { block: false };
  return {
    block: true,
    reason:
      `'${name}' is a main-session-only skill: it runs with the user present or needs a tool ` +
      "subagents never have (Drive, Artifact, Chrome or interactive Figma auth). Run it in the " +
      "MAIN session: hand back what you prepared and name the skill in your return so the " +
      "orchestrator (or an adopted persona) runs it there.",
  };
}
