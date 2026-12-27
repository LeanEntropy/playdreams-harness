// The process that Gradle builds in. Even with --no-daemon it is not the one the harness starts but a
// child of that, and it can go on after a stop. A harness build therefore lets it write down its own
// process ID and start time (build-process.init.gradle), in builds/.android-build of the release.
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { HARNESS_ROOT } from "../paths.mjs";
import { linuxBtimeMs, startMsOf } from "./permission-mode.mjs";
import { pidAlive, readIdentitySync } from "./proc-identity.mjs";
import { closeLease } from "./proc-lease.mjs";

const INIT = ".playdreams/engines/web/release/mobile/build-process.init.gradle";
// Java and the operating system give one start time with different precision: macOS in seconds.
const SAME_START_MS = process.platform === "win32" ? 10 : 2_000;

export const buildFile = (home) => join(home, "builds/.android-build");
export const initScript = () => join(HARNESS_ROOT, INIT);
export const forgetBuild = (file) => rmSync(file, { force: true });

/** The build process of the release in `home` that still runs: { pid, identity }, or null. */
export function runningBuild(home, { alive = pidAlive, identity = readIdentitySync } = {}) {
  let noted;
  try {
    noted = JSON.parse(readFileSync(buildFile(home), "utf8"));
  } catch {
    return null;
  }
  if (!alive(noted.pid)) return null;
  const now = identity(noted.pid);
  const started = startMsOf(now, { btimeMs: linuxBtimeMs() });
  // Another program that got the same ID. One that cannot be told apart counts as the build.
  if (started && noted.started && Math.abs(started - noted.started) > SAME_START_MS) return null;
  return { pid: noted.pid, identity: started && noted.started ? now : null };
}

/** End that process. One that cannot be identified for certain is left alone. → is it gone? */
export async function endBuild(home, { find = runningBuild, close = closeLease } = {}) {
  const build = find(home);
  if (!build) return true;
  const { verdict, survivors } = await close(build);
  return !survivors && verdict !== "unverifiable";
}
