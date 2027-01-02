// What onboard.mjs hands to the installer and prints, split out so each piece is testable: the
// installer's argument list, the Markdown pre-flight report and the closing console lines. The
// in-project step in the last two comes from the engine's track (existingGameNextStep).
import { existingGameNextStep } from "./install-next-steps.mjs";

// The installer's whole argument list: the engine, Unity's --no-code-templates, a nested game dir
// (recorded as mode subdir) and the pass-through flags. Called only once the engine is supported.
export function installArgs({ installInto, targetRoot, engine, gameDir, passThrough = [] }) {
  const args = [installInto, targetRoot, "--engine", engine];
  if (engine === "unity") args.push("--no-code-templates");
  if (gameDir) args.push("--game-dir", gameDir);
  return [...args, ...passThrough];
}

// Unity's raw editor version and minor, when detection normalised one.
function unityEditor(r) {
  const parts = [
    r.engineEditorVersion ? `editor ${r.engineEditorVersion}` : "",
    r.engineMinor ? `minor ${r.engineMinor}` : "",
  ].filter(Boolean);
  return parts.length ? ` — ${parts.join(", ")}` : "";
}

export function renderReportMd(r) {
  const eng = `${r.engine}${r.engineVersion && r.engineVersion !== "unknown" ? ` ${r.engineVersion}` : ""}`;
  const next = existingGameNextStep(r.engine).command;
  const noGdd =
    next === "/setup-game" ? "**NO — the harness requires a current GDD (see /setup-game)**" : "no";
  return [
    "# PlayDreams onboarding — pre-flight report",
    "",
    `- **Target:** \`${r.target}\``,
    `- **Game dir:** \`${r.gameDir ?? "."}\` (${(r.gameDir ?? ".") === "." ? "repo-root" : "subdir"})`,
    `- **Engine:** ${eng} (confidence: ${r.engineConfidence}; ${r.engineSupported ? "**supported**" : "**NOT supported**"})`,
    `- **Version:** ${r.engineVersion} (${r.engineVersionClass ?? "unknown"})${unityEditor(r)}`,
    `- **Markers:** ${r.engineMarkers.join(", ") || "(none)"}`,
    `- **Is a game:** ${r.isGame ? "yes" : "**no/uncertain**"} — signals: ${r.isGameSignals.join(", ") || "(none)"}`,
    `- **GDD found:** ${r.gdd.found ? `yes — ${r.gdd.candidates.join(", ")}` : noGdd}`,
    `- **Rough stage:** ${r.stage}`,
    "",
    `Next: \`cd\` into the project, run \`codex\`, then \`${next.replace("/", "$")}\`.`,
    "",
  ].join("\n");
}

// The closing console lines.
export function doneLines(engine, targetRoot) {
  const next = existingGameNextStep(engine);
  return [
    "",
    "[onboard] DONE. Next:",
    `  cd ${targetRoot}`,
    ...(engine === "godot" ? ["  cd .playdreams/mcp-servers && npm install && cd ../.."] : []),
    "  codex",
    `  ${next.command.replace("/", "$")}   # ${next.why}`,
  ];
}
