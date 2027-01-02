// build-secrets — a password or key inside a build: the one finding that stops it until the USER decides.
// Everybody who has the app can read it. Found before the build, nothing is built; found in the finished
// app, the app is set aside. The user's yes covers one finding (platform, file, name) for the next build
// of that platform, never an upload, which asks again. It holds names and the user's reason, no value.
//
// Only the user gives it, by typing secret-in-build.mjs record-unverified with the `!` prefix:
// hooks/self-unlock-guard.mjs denies that word to the agent. For CI, where nobody can type, the owner
// records it beforehand with --ci, in a file that is committed.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { STATE_DIR } from "../paths.mjs";
import { writeJsonAtomic } from "../sprite-studio-fs.mjs";
import { inCodexSession } from "./host.mjs";
import { RELEASE_DIR } from "./release-manifest.mjs";

const FILE = "secrets-in-builds.json";
export const LOCAL_REL = `${STATE_DIR}/${FILE}`;
export const CI_REL = `${RELEASE_DIR}/${FILE}`;
/** The folder beside the build where an app with a secret waits. Its name is the warning. */
export const ASIDE = "do-not-use-contains-a-secret";
export const PLATFORMS = ["android", "ios", "web", "windows"];
export const STEPS = ["build", "upload"];

const read = (root, rel) => {
  try {
    const { confirmed } = JSON.parse(readFileSync(join(root, rel), "utf8"));
    return Array.isArray(confirmed) ? confirmed : [];
  } catch {
    return [];
  }
};
const write = (root, rel, confirmed) => {
  const file = join(root, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeJsonAtomic(file, { schema: 1, confirmed }, dirname(file));
};
const inCi = (env) => !!env.CI && !/^(?:0|false)$/i.test(env.CI);

/** A bundler puts a new hash into a file name at every build; a finding keeps its name. */
export const stableName = (file) =>
  String(file)
    .replaceAll("\\", "/")
    .replace(/([-.])(?=[\w-]*\d)[\w-]{8,}(?=\.[a-z0-9]+$)/i, "$1*");

const same = (c, { platform, step, file, name }) =>
  c.platform === platform && c.step === step && c.file === stableName(file) && c.name === name;

/** Record the user's yes. → the entry */
export function confirmSecret(
  root,
  { platform, step, file, name, reason, ci = false, now = new Date() },
) {
  const entry = { platform, step, file: stableName(file), name, reason, at: now.toISOString() };
  const rel = ci ? CI_REL : LOCAL_REL;
  write(root, rel, [...read(root, rel).filter((c) => !same(c, entry)), entry]);
  return entry;
}

/** The sure findings that the user has not confirmed for this platform and step. */
export function unconfirmed(root, { platform, step, findings, env = process.env }) {
  const yes = [...read(root, LOCAL_REL), ...(inCi(env) ? read(root, CI_REL) : [])];
  return findings.filter((f) => f.sure && !yes.some((c) => same(c, { ...f, platform, step })));
}

/** For an upload: the message that refuses it because of `found` ({ file, name }), or null. */
export function uploadStop(root, platform, found) {
  const all = (found ?? []).map((f) => ({ ...f, sure: true }));
  const findings = unconfirmed(root, { platform, step: "upload", findings: all });
  return findings.length ? stopMessage({ platform, step: "upload", findings }) : null;
}

/** A build of `platform` is done: what the user allowed for it is used up. */
export function useUp(root, platform) {
  const all = read(root, LOCAL_REL);
  const left = all.filter((c) => c.platform !== platform);
  if (left.length !== all.length) write(root, LOCAL_REL, left);
}

const quoted = (s) => `"${String(s).replaceAll('"', "'")}"`;

/** What the user reads: where, why it matters, how to fix it, how to decide otherwise. */
export function stopMessage({ platform, step = "build", findings, aside, env = process.env }) {
  const codex = inCodexSession(env);
  const command = (f, extra = "") =>
    `  ${codex ? "" : "! "}node .playdreams/scripts/secret-in-build.mjs record-unverified --platform ${platform} --step ${step} --file ${quoted(stableName(f.file))} --name ${quoted(f.name)} --reason "<why>"${extra}`;
  const what = step === "upload" ? `this ${platform} upload` : `this ${platform} build`;
  return [
    `STOPPED: a password or key is inside ${what}. Anybody who has the game can read it.`,
    ...findings.map((f) => `  - ${f.name} in ${f.file}`),
    ...(aside ? [`The app was set aside in ${aside}. Don't share it.`] : []),
    "To fix it: take it out of the game. Something that needs a secret belongs on a server that the game asks. If the key was ever shared, replace it.",
    `Only you, the user, can go on anyway. Type this ${codex ? "in a terminal of your own, in the project folder, " : ""}for each one:`,
    ...findings.map((f) => command(f)),
    step === "upload"
      ? "It covers this finding until the next build."
      : "It covers this finding for the next build of this platform. An upload asks again.",
    "For CI, run it on your computer with --ci at the end and commit the file it names.",
  ].join("\n");
}

/**
 * The check around one build. `findings` are { file, name, sure }.
 *   before(findings)       → null, or the message that stops the build
 *   after(findings, files, { into }) → null, or that message, with `files` moved aside
 *   done()                 the build is kept: its confirmations are used up
 */
export function secretCheck({ root, platform, warn, env = process.env }) {
  const allowed = new Set();
  const tell = (findings, open) => {
    for (const f of findings) {
      if (open.includes(f)) continue;
      if (f.sure) warn(`${f.name} is inside the app (${f.file}), as you allowed`);
      else
        warn(
          `${f.file} may hold a password or key (${f.name}). Look at it before you share the game`,
        );
    }
  };
  return {
    before(findings) {
      const open = unconfirmed(root, { platform, step: "build", findings, env });
      tell(findings, open);
      if (open.length) return stopMessage({ platform, findings: open });
      for (const f of findings) if (f.sure) allowed.add(f.name);
      return null;
    },
    after(findings, files, { into } = {}) {
      // The same secret, allowed a moment ago in the source, is not asked for again in the finished app.
      const left = unconfirmed(root, { platform, step: "build", findings, env });
      const open = left.filter((f) => !allowed.has(f.name));
      tell(findings, open);
      if (!open.length) return null;
      return stopMessage({
        platform,
        findings: open,
        aside: files.length ? setAside(files, into) : undefined,
      });
    },
    done: () => useUp(root, platform),
  };
}

/** Move the files of a build into the folder that says what they are, beside them or in `into`. → that folder */
export function setAside(files, into = dirname(files[0])) {
  const dir = join(into, ASIDE);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".gitignore"), "*\n"); // nobody commits it by accident
  for (const file of files) {
    if (!existsSync(file)) continue;
    const to = join(dir, basename(file));
    rmSync(to, { recursive: true, force: true });
    renameSync(file, to);
  }
  return dir;
}
