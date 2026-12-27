// Is the update's LOCAL-clone source behind the org repo? (I232) update-harness records the source it
// last installed from; a project once updated with `--source=<clone>` kept pulling from that clone,
// and a clone nobody pulls stays put: one project sat 63 releases behind, every update "succeeding".
// Policy: a recorded (not explicit) local source whose version is older than the org repo's newest
// release tag, or unreadable, is replaced by the org repo with a loud warning; an explicit --source
// is the user's choice and is never second-guessed (nor is the network asked); an unreachable org repo (offline, no access) keeps the local source
// and says the check could not run. Never throws.
import { execFileSync } from "./env-child.mjs";

const parse = (v) => (/^(\d+)\.(\d+)\.(\d+)$/.exec(String(v ?? "")) ?? []).slice(1).map(Number);
/** Numeric semver order of two `X.Y.Z` strings (negative, 0, positive). */
export function semverCmp(a, b) {
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? -1) !== (y[i] ?? -1)) return (x[i] ?? -1) - (y[i] ?? -1);
  return 0;
}

// No prompt (a private repo without credentials must fail, not hang the update), bounded time.
const realLsRemote = (repo) =>
  execFileSync("git", ["ls-remote", "--tags", "--refs", repo, "v*"], {
    encoding: "utf8",
    timeout: 20000,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });

// Share tag parsing with the updater. A failed listing must propagate there, while
// the optional local-clone freshness check below can tolerate an offline remote.
export function releaseVersions(listing) {
  const tags = String(listing).matchAll(
    /^[^\s]+\s+refs\/tags\/v((?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2})$/gm,
  );
  return [...new Set(Array.from(tags, (m) => m[1]))].sort(semverCmp);
}

/** The org repo's release versions (`vX.Y.Z` tags), sorted ascending, or null when unreachable. */
export function orgReleases(repo, { lsRemote = realLsRemote } = {}) {
  try {
    const vs = releaseVersions(lsRemote(repo));
    return vs.length ? vs : null;
  } catch {
    return null;
  }
}

export const latestRelease = (releases) => releases?.at(-1) ?? null;
/** How many releases are newer than `from`, up to and including `to`. */
export const releasesBetween = (releases, from, to) =>
  (releases ?? []).filter((v) => semverCmp(v, from) > 0 && semverCmp(v, to) <= 0).length;

/**
 * → { source, lines }: the source to update from and what to tell the user. `localVersion` is the
 * local clone's templateVersion (null when unreadable); `releases` from orgReleases.
 */
export function checkSourceFreshness({
  source,
  sourceFlag = null,
  localVersion,
  releases,
  orgRepo,
}) {
  if (source?.kind !== "local" || sourceFlag) return { source, lines: [] };
  const latest = latestRelease(releases);
  const at = localVersion ? `v${localVersion}` : "an unreadable version";
  if (!latest) {
    return {
      source,
      lines: [
        `[update] note: updating from the recorded local clone ${source.value} (${at}); could not reach ${orgRepo} to check it is current.`,
      ],
    };
  }
  if (localVersion && semverCmp(localVersion, latest) >= 0) return { source, lines: [] };
  const behind = localVersion
    ? `${releasesBetween(releases, localVersion, latest)} releases behind`
    : "of unknown age";
  return {
    source: { kind: "git", value: orgRepo },
    lines: [
      `[update] WARNING: the recorded source ${source.value} is a local clone at ${at}, ${behind} the org repo (v${latest}).`,
      `[update]   Updating from ${orgRepo} instead. To use the clone deliberately, pull it and pass --source=${source.value}.`,
    ],
  };
}
