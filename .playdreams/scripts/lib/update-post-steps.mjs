// The steps update-harness runs after a real update, once the new scripts are on disk: the layout
// migration (pre-restructure state moves under .playdreams/var/ so the flipped paths resolve;
// idempotent, Codex review #1), then the pd-gdk migration, then the unified playdreams-mcp one
// (both exit 0 whatever their probe says).
// Moved out of update-harness.mjs, which is frozen at its line ceiling.
//
// runPostSteps hands the run to the INSTALLED runner (scripts/post-update.mjs): the updater
// executing this is the OLD release's in-memory copy, so a list it ran itself would be the OLD
// list. Only a tree without that runner falls back to running POST_STEPS here. A failure prints
// one line naming the commands and never fails the update.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { execFileSync } from "./env-child.mjs";

export const POST_STEPS = Object.freeze([
  [".playdreams/scripts/migrate-layout.mjs", "--apply"],
  // Before the migrations, which edit .mcp.json: adopt a sidecar that preserves nothing of yours.
  [".playdreams/scripts/mcp-resolve.mjs", "--auto"],
  [".playdreams/scripts/migrations/pd-gdk.mjs"],
  [".playdreams/scripts/migrations/playdreams-mcp.mjs"],
  // The publish ledger moves out of Dani's var dir to var/release (lib/release-ledger-migrate.mjs).
  [".playdreams/scripts/migrations/release-ledger.mjs"],
  // The GDS production half is retired: an unfinished legacy story becomes a plan (lib/gds-story-bridge.mjs).
  [".playdreams/scripts/migrations/gds-stories.mjs"],
  // Says once which lines of the project's own iOS workflow still stop a build over a finding.
  [".playdreams/scripts/migrations/ios-workflow-notice.mjs"],
]);

// The steps for a project's install profile (config.json installProfile): a full install runs them
// all; a named profile (art) composes its own .mcp.json and settings, so only the layout step runs —
// the pd-gdk and playdreams-mcp migrations would add full-harness MCP entries it does not use.
export function postStepsFor(config) {
  const p = config?.installProfile;
  return typeof p === "string" && p !== "" && p !== "full" ? POST_STEPS.slice(0, 1) : POST_STEPS;
}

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
