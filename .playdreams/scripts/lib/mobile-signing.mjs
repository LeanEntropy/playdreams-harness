// Puts the harness's release rules (playdreams.gradle) into an Android project: the file itself, and
// the one line of app/build.gradle that applies it.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HARNESS_ROOT } from "../paths.mjs";

const RULES = ".playdreams/engines/web/release/mobile/playdreams.gradle";
const APPLY = "apply from: 'playdreams.gradle'";
const applied = /^[ \t]*apply\s+from:\s*['"]playdreams\.gradle['"]/m;
// Copies that earlier harness versions put there, with \n line ends: nobody's own work, so they are renewed.
const EARLIER = new Set([
  "45acee91e28b9dffb155ffa6bf745388f821ca893b290e5a85abeb36dc76c60a",
  "94ce8e0d551634d0eeaf82e15122990d3b6a92bfaa7bd0eeb005987530e4277b",
  "97aedf704e396604e342d759b01c933728b8012a415d3229da6dd2ec487942cd",
]);
const hash = (s) => createHash("sha256").update(s).digest("hex");
const text = (file) => readFileSync(file, "utf8").replaceAll("\r\n", "\n");

/** Install the rules where they are missing or old. A copy that somebody changed is used as it is. */
export function installSigning(mobile, { say = () => {}, warn = () => {} } = {}) {
  const app = join(mobile, "android/app");
  const [file, gradle] = [join(app, "playdreams.gradle"), join(app, "build.gradle")];
  const rules = text(join(HARNESS_ROOT, RULES));
  const old = existsSync(file) && EARLIER.has(hash(text(file)));
  if (old) say(`${file} was from an earlier harness version and is now the current one`);
  else if (existsSync(file) && text(file) !== rules)
    warn(
      `${file} was changed, so this build follows it and not the harness's rules. Keep your own settings in build.gradle, and delete the file to get the harness's copy back`,
    );
  const build = readFileSync(gradle, "utf8");
  if (old || !existsSync(file)) writeFileSync(file, rules);
  if (!applied.test(build)) writeFileSync(gradle, `${build.trimEnd()}\n\n${APPLY}\n`);
}
