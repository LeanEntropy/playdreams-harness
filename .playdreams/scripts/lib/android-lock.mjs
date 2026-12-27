// One Android build at a time. Every build of a release uses the same mobile/ project, so the lock is
// held from the moment the game is copied into it until the finished app is in its own folder.
//
// The lock is a file with the ID of the process that holds it, and what makes that process one
// particular process, because Windows gives old IDs to new processes (after a restart, for example).
// A lock whose process is gone is taken over. It never expires by age: a first Gradle build can take
// many minutes. Builds are ignored by git, so the file never reaches a commit.
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runningBuild } from "./build-process.mjs";
import { ReleaseConfigError } from "./js-release-config.mjs";
import { pidAlive, readIdentitySync } from "./proc-identity.mjs";

const POLL_MS = 500;
const HALF_WRITTEN_MS = 10_000;
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function create(file, body) {
  try {
    writeFileSync(file, JSON.stringify(body), { flag: "wx" });
    return true;
  } catch (e) {
    // EPERM: Windows, while the last holder's file is still being removed.
    if (e.code === "EEXIST" || e.code === "EPERM") return false;
    throw e;
  }
}

/** The current lock, or null when it is gone. One that never got its content counts as dead. */
function read(file) {
  try {
    const text = readFileSync(file, "utf8");
    try {
      return JSON.parse(text);
    } catch {
      const { mtimeMs } = statSync(file);
      return { token: `unreadable-${mtimeMs}`, broken: Date.now() - mtimeMs > HALF_WRITTEN_MS };
    }
  } catch {
    return null;
  }
}

function dead(lock, { alive, identity }) {
  if (lock.pid === undefined) return !!lock.broken;
  if (!alive(lock.pid)) return true;
  const now = lock.identity && identity(lock.pid);
  return !!now && now !== lock.identity;
}

// Two waiting builds can both find the same dead lock. The marker carries that lock's own token, and
// the lock is read again behind it, so a slow one can never remove the lock of whoever came next.
function takeOver(file, lock) {
  const marker = `${file}.${lock.token}`;
  if (!create(marker, {})) {
    // Someone else is at it, unless they died in the middle.
    const since = statSync(marker, { throwIfNoEntry: false })?.mtimeMs;
    if (since && Date.now() - since > HALF_WRITTEN_MS) rmSync(marker, { force: true });
    return pause(POLL_MS / 10);
  }
  try {
    if (read(file)?.token === lock.token) rmSync(file, { force: true });
  } finally {
    rmSync(marker, { force: true });
  }
}

/**
 * Wait for the Android project of the release in `home`, then hold it. → a function that lets it go.
 * `what` tells others what is running. A live run is not waited for: it ends when its user ends it.
 */
export function lockAndroid(
  home,
  {
    what = "build",
    say = () => {},
    alive = pidAlive,
    identity = readIdentitySync,
    building = runningBuild,
  } = {},
) {
  const dir = join(home, "builds");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, ".android-lock");
  const mine = {
    pid: process.pid,
    identity: identity(process.pid),
    what,
    token: randomBytes(8).toString("hex"),
  };
  let told;
  let checked;
  while (!create(file, mine)) {
    const lock = read(file);
    if (!lock) continue;
    // Asking Windows who a process is takes a moment: once for each lock that is waited for.
    const known = checked === lock.token ? { alive, identity: () => null } : { alive, identity };
    checked = lock.pid === undefined ? undefined : lock.token;
    if (dead(lock, known)) {
      takeOver(file, lock);
      continue;
    }
    if (lock.what === "live run")
      throw new ReleaseConfigError(
        `a live run is using the Android project (process ${lock.pid}). End it with Ctrl+C first`,
      );
    if (told !== lock.token)
      say(`waiting for another Android build of this game to finish (process ${lock.pid ?? "?"})`);
    told = lock.token;
    pause(POLL_MS);
  }
  const release = () => {
    if (read(file)?.token === mine.token) rmSync(file, { force: true });
  };
  try {
    // A build that was stopped can leave Gradle at work in the project: its lock is dead, it is not.
    for (let left = building(home), known; left; left = building(home)) {
      if (known !== left.pid)
        say(`waiting for an earlier build that was stopped to end (process ${left.pid})`);
      known = left.pid;
      pause(POLL_MS);
    }
  } catch (e) {
    release();
    throw e;
  }
  return release;
}
