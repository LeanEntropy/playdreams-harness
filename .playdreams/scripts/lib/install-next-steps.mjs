// install-next-steps — the closing words of an install, written for someone who has never used the
// harness: each step says what it is, why, and whether it is required. Pure: install-into and the
// art profile CLI pass in what happened (the trial step, git, the tools step) and print the lines.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { fileURLToPath } from "node:url";
import { installedAdapters } from "./editor-bridge.mjs";
import { readTrack, trackShipsCommand } from "./engine-track.mjs";
import { spawnSyncCmd } from "./env-child.mjs";
import { NO_TRIAL_LINE, TRIAL_LINE } from "./install-sign-in.mjs";
import { TOOLS_CMD } from "./install-tools-step.mjs";

/** True when `root` is inside a git work tree (one hidden, short `git rev-parse`). */
export function isGitRepo(root, { run = spawnSyncCmd } = {}) {
  try {
    const r = run("git", ["-C", nodePath.resolve(root), "rev-parse", "--is-inside-work-tree"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 10000,
      windowsHide: true,
    });
    return r?.status === 0 && String(r.stdout).trim() === "true";
  } catch {
    return false;
  }
}

const HARNESS_ROOT = nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), "../../..");

/**
 * The in-project step after installing into an existing game, from what the engine's track ships:
 * /setup-game where it ships (Godot, Unity), /civi on the web track, which ships neither /setup-game
 * nor gates. One answer for the installer, the onboarding report and the onboarding console line.
 */
export function existingGameNextStep(
  engine,
  { track = readTrack(nodeFs, HARNESS_ROOT, engine) } = {},
) {
  if (trackShipsCommand(track, ".claude/commands/setup-game.md"))
    return {
      command: "/setup-game",
      title: "Set the harness up for your game (REQUIRED)",
      why: "It studies your project and asks before it changes anything.",
    };
  return {
    command: "/civi",
    title: "Tell Civi about your game (REQUIRED)",
    why: "Civi, the game designer, studies your project with you; nothing changes until you agree.",
  };
}

/**
 * How a new game starts, from what the engine's track ships: /new-game where it ships. On the web
 * track /new-game is optional, so the step offers it beside just describing the game. A track
 * without /new-game gets the plain instruction, never a command it does not ship.
 */
export function startCommandFor(engine, { track = readTrack(nodeFs, HARNESS_ROOT, engine) } = {}) {
  const describe = "just tell Claude what game you want to make";
  if (!trackShipsCommand(track, ".claude/commands/new-game.md"))
    return { command: null, title: "Start your game", lines: [`   In Claude Code, ${describe}.`] };
  if (engine === "web")
    return {
      command: "/new-game",
      title: "Start your game",
      lines: [
        `   In Claude Code, type: /new-game, or ${describe}.`,
        "   No gates or setup questions: it builds a playable prototype right away.",
      ],
    };
  return {
    command: "/new-game",
    title: "Start your game (REQUIRED)",
    lines: [
      "   In Claude Code, type: /new-game",
      "   It asks about your idea, the engine and the platforms, then starts the design.",
    ],
  };
}

// The optional helper tools from other developers, and the engines each one serves. An engine's
// default editor bridge comes from its adapter data (lib/editor-bridge.mjs), never a name here.
const BRIDGES = installedAdapters()
  .filter((a) => a.default === true)
  .map((a) => [
    a.label ?? a.id,
    `${a.summary ?? "connects Claude to a running editor"} (off until you set "editorBridge": "${a.id}" in .playdreams/config.json and run mcp-build.mjs)`,
    [a.engine],
  ]);
const EXTERNAL_TOOLS = [
  ["context7", "looks up current documentation for code libraries", ["godot", "unity", "web"]],
  ["Figma bridge", "reads your Figma designs (needs a Figma token in .env)", ["godot", "unity"]],
  ...BRIDGES,
  ["Unity MCP CLI", "sets up the Unity editor connection", ["unity"]],
];

/**
 * → the closing lines. `trial`: installTrialStep's result (no question, no sign-in: one line).
 * `engine`: godot | unity | web | null (art profile). `existingGame`: the
 * target already held a game project. `tools`: runToolsStep's result. `unityArtPending`: the Unity
 * import rules still need the Unity project.
 */
export function nextStepLines({
  engine = null,
  profile = "full",
  trial,
  gitRepo = true,
  existingGame = false,
  tools = null,
  unityArtPending = false,
  dryRun = false,
}) {
  const steps = [];
  if (!gitRepo)
    steps.push([
      "Make this folder a git repository (REQUIRED)",
      "   The harness keeps your game's history, and its own updates, in git.",
      "   Run: git init",
    ]);
  if (engine === "unity")
    steps.push([
      "Connect the Unity editor (REQUIRED for Unity)",
      "   Claude works in Unity through the Unity MCP package. Install it as described in",
      "   .playdreams/engines/unity/VERSION.md.",
      ...(unityArtPending
        ? [
            "   Once the Unity project exists, also run: node .playdreams/scripts/unity-art-import.mjs install",
          ]
        : []),
    ]);
  steps.push([
    `${profile === "art" ? "Start" : "Restart"} Claude Code in this folder (REQUIRED)`,
    "   Claude Code loads the new commands, agents and tools only when it starts.",
    "   Run: claude",
  ]);
  // The two first steps, worded as in README, start-making-games, art-studio and sign-in-and-keys.
  // Every engine track and the art profile ship /playdreams-keys, /art-studio and the studio tools.
  steps.push(
    [
      "Add your keys",
      "   In Claude Code, type: /playdreams-keys",
      "   It opens the Keys page (or edit .env directly).",
    ],
    [
      "Open the Art Studio alongside your session",
      '   In Claude Code, type: /art-studio, or tell Claude "start the art studio"',
      "   It opens in your browser beside Claude Code, chat docked on the right; /art-studio also",
      "   starts Jen's own session in a new terminal window, so Jen answers that chat.",
      ...(profile === "art"
        ? [
            "   For live updates in the studio, start with: node .playdreams/scripts/studio-launch.mjs",
          ]
        : []),
    ],
  );
  if (profile !== "art")
    steps.push(
      existingGame
        ? ((n) => [n.title, `   In Claude Code, type: ${n.command}`, `   ${n.why}`])(
            existingGameNextStep(engine),
          )
        : ((n) => [n.title, ...n.lines])(startCommandFor(engine)),
    );
  const out = [
    "",
    `[install] ${trial?.status === "no-trial" ? NO_TRIAL_LINE : TRIAL_LINE}`,
    `[install] ${dryRun ? "DRY RUN finished — nothing was written. After a real install:" : "Installed. What to do next:"}`,
  ];
  steps.forEach((s, i) => {
    out.push(`  ${i + 1}. ${s[0]}`, ...s.slice(1).map((l) => `  ${l}`));
  });
  if (profile === "art" || !engine) return out;
  const helpers = EXTERNAL_TOOLS.filter(([, , engines]) => engines.includes(engine));
  out.push("", '  Optional: helper tools from other developers ("external tools")');
  out.push("  Claude uses them when they are installed; nothing breaks without them.");
  for (const [name, what] of helpers) out.push(`    - ${name}: ${what}`);
  if (tools?.ran && tools.ok) out.push("    [V] Installed.");
  else out.push(`    Not installed yet. Install or update them any time: ${TOOLS_CMD}`);
  if (engine === "godot") {
    out.push("", "  Optional: Godot code-search tools (three extra project-index tools)");
    out.push("    Run once: cd .playdreams/mcp-servers && npm install");
  }
  return out;
}
