// install-tools-step — install-into's last step (D1): give a freshly installed project its tools by
// running the TARGET's own `tool-currency.mjs install` (it uses what the user already has and
// installs the newest release past the release age for the rest). `--no-tools` and `--dry-run`
// skip it, so neither fetches anything. A failure never fails the install: it returns the retry
// command for the next-steps line.

import nodePath from "node:path";
import { execFileSync } from "./env-child.mjs";

export const TOOLS_CMD = "node .playdreams/scripts/tool-currency.mjs install";

/**
 * install-into's flags for external tools. `--no-tools` turns off EVERY external-tool install path:
 * the tools step and the mcp-external migration's install (install({ migrateExternal: false })).
 */
export const toolFlags = (argv) =>
  argv.includes("--no-tools")
    ? { noTools: true, migrateExternal: false }
    : { noTools: false, migrateExternal: undefined };

/** → { ran, ok, next }: `next` is the retry line, or null when every tool was handled. */
export function runToolsStep(
  targetRoot,
  { dryRun = false, noTools = false, exec = execFileSync } = {},
) {
  if (dryRun || noTools) return { ran: false, ok: false, next: TOOLS_CMD };
  try {
    exec(
      process.execPath,
      [
        nodePath.join(targetRoot, ".playdreams", "scripts", "tool-currency.mjs"),
        "install",
        "--root",
        targetRoot,
      ],
      // A harness script: env-child passes the env through; the child resolves its own config.
      {
        cwd: targetRoot,
        stdio: "inherit",
        timeout: 15 * 60_000,
        windowsHide: true,
        harnessChild: true,
      },
    );
    return { ran: true, ok: true, next: null };
  } catch {
    return { ran: true, ok: false, next: `${TOOLS_CMD} (it left a tool out; see the lines above)` };
  }
}
