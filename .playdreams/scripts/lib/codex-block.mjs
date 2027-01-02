// The block the harness writes at the top of AGENTS.md in a Codex project (lib/codex-target.mjs). It
// points at the manual and says how to read it here. At most 2 KiB: Codex loads it in every session
// and cuts a long AGENTS.md at its end.
import { CODEX_HOOKS, CODEX_SKILLS } from "./host.mjs";

export const BLOCK_BEGIN =
  "<!-- PLAYDREAMS BEGIN: written by projection-build.mjs, your own text goes below the end line -->";
export const BLOCK_END = "<!-- PLAYDREAMS END -->";

const WEB = {
  manual: "**Read `.playdreams/engines/web/manual.md` now.** It is the manual.",
  child:
    "- A subagent is a standard child agent. Give it the role file and the whole task.\n- Outside review, only when the user asks: `$claude-review`.",
};
const withDoctrine = (engine) => ({
  manual: `**Read \`.playdreams/harness-doctrine.md\` and \`.playdreams/engines/${engine}/doctrine.md\` now.**
  They are the manual.`,
  child: `- A subagent (\`Task\`) is a standard child agent. For Jen, Civi or Dani give it the role file. For code,
  its first step is \`node .playdreams/scripts/implementer-brief.mjs\` (a review: \`--kind reviewer\`).
- All agents use this session's model: skip \`model-router.mjs\`. Outside review: \`$claude-review\`.`,
});

/** The block for a project of `engine`. */
export function agentsBlock(engine) {
  const { manual, child } = engine === "web" ? WEB : withDoctrine(engine);
  return `${BLOCK_BEGIN}
# PlayDreams harness (${engine}, on Codex)

- The user's own rules in this file win over the manual. If there is a \`CLAUDE.md\`, its rules count too.
- ${manual}
- **First run \`node .playdreams/scripts/harness-status.mjs\`** and tell the user the result.

How to read it:

- \`/name\` is the skill \`$name\`.
${child}
- A role file is \`${CODEX_SKILLS}/<name>/role.md\`.
- The harness's checks are the hooks in \`${CODEX_HOOKS}\`; the user accepts them with \`/hooks\`.
- Commands run in a sandbox: no network, no writing outside this folder. \`npm install\` needs the
  network: ask to run it outside. On Windows type \`npm.cmd\` and \`npx.cmd\`.
- In the sandbox git can read, not write: ask to run \`git add\` and \`git commit\` outside.
- PowerShell: read our files with \`Get-Content -Encoding UTF8\`.
- Open the Studio with the tool \`studio_open\`, not with a command. "Not running yet": wait ten
  seconds and call it again.
- \`.agents/skills/\` is generated: change the source under \`.playdreams/\`, then run
  \`node .playdreams/scripts/projection-build.mjs\`.

Always:

- Never open \`.env\` or a key file.
- Only the user approves: spending on the Studio page, a release in their own terminal. Words typed
  here approve nothing.
- Ask questions in plain text, one at a time.
${BLOCK_END}`;
}
