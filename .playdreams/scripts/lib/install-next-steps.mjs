// install-next-steps — the closing words of an install, written for someone who has never used the
// harness: each step says what it is, why, and whether it is required. Pure: install-into
// passes in what happened (the trial step, git) and prints the lines.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { fileURLToPath } from "node:url";
import { readTrack, trackShipsCommand } from "./engine-track.mjs";
import { spawnSyncCmd } from "./env-child.mjs";
import { NO_TRIAL_LINE, TRIAL_LINE } from "./install-sign-in.mjs";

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
  if (trackShipsCommand(track, ".playdreams/commands/setup-game.md"))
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

const numbered = (steps) =>
  steps.flatMap((s, i) => [`  ${i + 1}. ${s[0]}`, ...s.slice(1).map((l) => `  ${l}`)]);

const codexSteps = (existingGame, engine) => [
  ...(engine === "unity"
    ? [
        [
          "Connect the Unity editor (REQUIRED for Unity)",
          "   Codex works in Unity through the Unity MCP package. Install it as described in",
          "   .playdreams/engines/unity/VERSION.md, set UNITY_MCP_URL and UNITY_MCP_TOKEN in .env, and run:",
          "   node .playdreams/scripts/mcp-build.mjs. It prints how to start Codex with the key.",
          "   With the editor closed, compile and tests work without this.",
        ],
      ]
    : []),
  [
    "Start Codex in this folder (REQUIRED)",
    "   Run: codex",
    "   Answer yes when it asks whether you trust the folder. Without that, Codex ignores the",
    "   PlayDreams tools and checks.",
  ],
  [
    "Accept the checks (REQUIRED)",
    "   In Codex, type: /hooks, and accept the PlayDreams hooks. No check runs before that.",
  ],
  ["Add your keys", "   In Codex, type: $playdreams-keys"],
  ["Open the Art Studio when you want pictures", "   In Codex, type: $art-studio"],
  existingGame
    ? ((n) => [
        n.title.replace(" (REQUIRED)", ""),
        `   In Codex, type: ${n.command.replace("/", "$")}`,
      ])(existingGameNextStep(engine))
    : ["Start your game", "   In Codex, type: $new-game, or just say what game you want to make."],
];

/**
 * → the closing lines. `trial`: installTrialStep's result (no question, no sign-in: one line).
 * `engine`: godot | unity | web. `existingGame`: the target already held a game project.
 */
export function nextStepLines({
  engine = null,
  trial,
  gitRepo = true,
  existingGame = false,
  dryRun = false,
}) {
  const steps = [];
  if (!gitRepo)
    steps.push([
      "Make this folder a git repository (REQUIRED)",
      "   The harness keeps your game's history, and its own updates, in git.",
      "   Run: git init",
    ]);
  return [
    "",
    `[install] ${trial?.status === "no-trial" ? NO_TRIAL_LINE : TRIAL_LINE}`,
    `[install] ${dryRun ? "DRY RUN finished — nothing was written. After a real install:" : "Installed. What to do next:"}`,
    ...numbered([...steps, ...codexSteps(existingGame, engine)]),
  ];
}
