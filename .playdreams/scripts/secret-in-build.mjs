// secret-in-build: the USER lets a build go on although a password or key is inside it. One finding, one
// platform, the next build (or, with --step upload, the upload of the build that is there). Names only:
// the value is never asked for, shown or stored (lib/build-secrets.mjs).
//
//   ! node .playdreams/scripts/secret-in-build.mjs record-unverified --platform <android|ios|web|windows>
//       --step <build|upload> --file "<file>" --name "<name>" --reason "<why>" [--ci]
//
// The message that stopped the build shows the exact line. The user types it with the `!` prefix;
// hooks/self-unlock-guard.mjs denies it to the agent. On Codex the user types it, without the `!`, in a
// terminal of their own. --ci keeps the yes for every build on a CI server,
// in a file to commit, until it is taken out of that file. --root <dir> is the project.
import "./lib/script-run.mjs";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import { CI_REL, confirmSecret, PLATFORMS, STEPS } from "./lib/build-secrets.mjs";
import { headerUsage, helpRequested } from "./lib/cli-help.mjs";
import { inCodexSession } from "./lib/host.mjs";
import { parseRunnerArgs } from "./lib/runner-cli.mjs";
import { repoRoot } from "./paths.mjs";
import { report, verdict } from "./verdict.mjs";

const TOOL = "secret-in-build";
const VALUES = ["platform", "step", "file", "name", "reason", "root"];

export function run(argv, home = repoRoot(import.meta.url), env = process.env) {
  const { error, flags, positional } = parseRunnerArgs(argv, { values: VALUES, booleans: ["ci"] });
  const { platform, step = "build", file, name, reason, ci = false } = flags ?? {};
  const no = (why) =>
    verdict({ status: "fail", of: 1, checked: 0, unit: "finding(s) allowed", reason: why });
  // On Codex the agent's commands are not told apart from the user's, so the yes is given outside it.
  if (inCodexSession(env))
    return no("the user types this line in a terminal of their own, not inside Codex");
  if (error) return no(error);
  if (positional.length !== 1 || positional[0] !== "record-unverified")
    return no("copy the whole line from the message that stopped the build");
  if (!PLATFORMS.includes(platform)) return no(`--platform must be one of ${PLATFORMS.join(", ")}`);
  if (!STEPS.includes(step)) return no(`--step must be one of ${STEPS.join(", ")}`);
  if (!file || !name) return no("--file and --name are missing");
  if (!reason?.trim() || reason === "<why>") return no("--reason needs a few words of your own");
  const e = confirmSecret(resolve(flags.root ?? home), { platform, step, file, name, reason, ci });
  const until = ci
    ? `every ${step} on CI, until you take it out of ${CI_REL}. Commit that file`
    : step === "upload"
      ? "the upload of the build that is there"
      : `the next ${platform} build`;
  const detail = `allowed: ${e.name} in ${e.file}, for ${until}`;
  return verdict({ status: "pass", of: 1, checked: 1, unit: "finding(s) allowed", detail });
}

if (isEntrypoint(import.meta.url)) {
  const args = process.argv.slice(2);
  if (helpRequested(args))
    console.log(`usage: ${headerUsage(readFileSync(import.meta.filename, "utf8"))}`);
  else process.exitCode = report(TOOL, run(args));
}
