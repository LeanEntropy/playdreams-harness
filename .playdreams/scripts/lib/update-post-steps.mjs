// The steps update-harness runs after a real update, once the new scripts are on disk.
//
// runPostSteps hands the run to the INSTALLED runner (scripts/post-update.mjs): the updater
// executing this is the OLD release's in-memory copy, so a list it ran itself would be the OLD
// list. Only a tree without that runner falls back to running POST_STEPS here. A failure prints
// one line naming the commands and never fails the update.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { execFileSync } from "./env-child.mjs";

export const POST_STEPS = Object.freeze([
  // Keeps .codex/config.toml current.
  [".playdreams/scripts/mcp-build.mjs"],
]);

export function runPostSteps({
  run = execFileSync,
  warn = console.warn,
  root = process.cwd(),
} = {}) {
  const runner = nodePath.join(root, ".playdreams", "scripts", "post-update.mjs");
  try {
    if (nodeFs.existsSync(runner))
      run("node", [runner, "--root", root], { cwd: root, stdio: "inherit", harnessChild: true });
    else for (const args of POST_STEPS) run("node", [...args], { stdio: "inherit" });
    return true;
  } catch {
    const cmds = POST_STEPS.map((a) => `node ${a.join(" ")}`).join(" && ");
    warn(`[update] post-update steps did not complete — run: ${cmds}`);
    return false;
  }
}
