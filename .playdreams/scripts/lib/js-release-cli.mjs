// The shared front door of the JS release commands: unknown flags, the project root, and one
// plain line instead of a stack trace for anything the user can put right. --help is answered before
// this, from each script's header comment (lib/script-run.mjs).
import { resolve } from "node:path";
import { HARNESS_ROOT } from "../paths.mjs";
import { report, verdict } from "../verdict.mjs";
import { EnvConfigError } from "./env-layers.mjs";
import { ReleaseConfigError } from "./js-release-config.mjs";
import { parseRunnerArgs } from "./runner-cli.mjs";

/**
 * Run a command line. `main({ flags, positional })` returns the exit code; `flags.root` is set.
 * `spec` is runner-cli's: { values, booleans }.
 */
export async function runReleaseCli({ tool, argv, spec, main }) {
  const { error, flags, positional } = parseRunnerArgs(argv, spec);
  const refuse = (reason) =>
    report(
      tool,
      verdict({ status: "fail", reason: `${reason}. Run with --help to see the options` }),
    );
  if (error) return refuse(error);
  try {
    return await main({
      flags: { ...flags, root: resolve(flags.root ?? HARNESS_ROOT) },
      positional,
      refuse,
    });
  } catch (e) {
    if (e instanceof ReleaseConfigError || e instanceof EnvConfigError)
      return report(tool, verdict({ status: "fail", reason: e.message }));
    throw e;
  }
}
