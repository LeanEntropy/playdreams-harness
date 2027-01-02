// install-sign-in — the PlayDreams line at the end of a real install (install-into, art profile
// too). No sign-in runs and nothing is asked (sign-in plan §9): a new project works with no key, and
// the PlayDreams services start on a free 7-day trial that the first hosted call mints
// (lib/pd-key-trial.mjs). --no-trial (old name --no-sign-in) writes `no_trial: true` to the per-user
// key file, so ensureTrial never mints one; sign-in still works any time. Never fails the install.
import { keyFilePath, readKeyFile, writeKeyFile } from "./pd-key-file.mjs";

export const TRIAL_LINE =
  "PlayDreams services start on a free 7-day trial. Sign in any time with Google or GitHub: the Keys page or say 'sign me in'.";
export const NO_TRIAL_LINE =
  "No trial (--no-trial): PlayDreams services stay off until you sign in with Google or GitHub: the Keys page or say 'sign me in'.";

/** True when this run asked for no trial: --no-trial, or its old name --no-sign-in. */
export const noTrialRequested = (argv = []) =>
  argv.includes("--no-trial") || argv.includes("--no-sign-in");

/**
 * The install's trial step → { status: "trial" | "no-trial" | "dry-run", warning? }. Writes the
 * no_trial marker only for --no-trial on a real install; a failed write is a warning, never a throw.
 */
export function installTrialStep({
  argv = [],
  env = process.env,
  keyFile = keyFilePath({ env }),
  dryRun = false,
  run,
} = {}) {
  if (dryRun) return { status: "dry-run" };
  if (!noTrialRequested(argv)) return { status: "trial" };
  try {
    writeKeyFile(keyFile, { ...(readKeyFile(keyFile) ?? {}), no_trial: true }, { run, env });
    return { status: "no-trial" };
  } catch (e) {
    return { status: "no-trial", warning: `could not record --no-trial: ${e?.message ?? e}` };
  }
}
