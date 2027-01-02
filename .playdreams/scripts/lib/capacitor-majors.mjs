// The one place that says which Capacitor versions the harness uses and what each needs. Raise a
// number here only after a real build with it. Sources: Capacitor's npm packages and project
// templates, and Google's Android Gradle Plugin release notes (read 2026-12-22).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** The major a new project gets. Decision D1: change this one line. */
export const DEFAULT_MAJOR = 9;

export const MAJORS = Object.freeze({
  8: {
    version: "8.7.1", // core, android and cli are always released together
    app: "8.1.3", // @capacitor/app
    node: "22",
    java: 21,
    androidStudio: "2025.2.1",
    compileSdk: 36,
    buildTools: "35.0.0",
  },
  9: {
    version: "9.2.0",
    app: "9.0.3",
    node: "24",
    java: 21,
    androidStudio: "2026.1.4",
    compileSdk: 37,
    buildTools: "36.0.0",
  },
});

export const SUPPORTED = Object.keys(MAJORS).map(Number);

/** The exact npm versions a new project of this major gets. The CLI is a tool, not part of the app. */
export function packagesFor(major) {
  const { version, app } = MAJORS[major];
  return {
    dependencies: {
      "@capacitor/android": version,
      "@capacitor/app": app,
      "@capacitor/core": version,
    },
    devDependencies: { "@capacitor/cli": version },
  };
}

const numbers = (v) =>
  String(v)
    .split(/[.-]/)
    .map((n) => Number.parseInt(n, 10) || 0);

/** Is version `have` at or above `need`? Compared by number, part by part. */
export function atLeast(have, need) {
  const [a, b] = [numbers(have), numbers(need)];
  for (let i = 0; i < Math.max(a.length, b.length); i++)
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return true;
}

const PACKAGES = ["@capacitor/core", "@capacitor/cli", "@capacitor/android"];
const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

/** The major `mobile/` was made for, installed or not. Null when nothing in it says. */
export function recordedMajor(mobileDir) {
  const pin = readJson(join(mobileDir, "package.json"))?.dependencies?.["@capacitor/core"];
  return resolveMajor(mobileDir).major ?? (/^\d+\./.test(pin ?? "") ? numbers(pin)[0] : null);
}

/**
 * Which Capacitor a project really uses. The lockfile is the record; what is installed must match it.
 * → { status, major, version, reason }, with verdict.mjs statuses: `absent` when it is not installed,
 * `unverifiable` for a major newer than the table. `major` is null when nothing names one.
 */
export function resolveMajor(mobileDir) {
  const answer = (status, version, reason) => ({
    status,
    version: version ?? null,
    major: version ? numbers(version)[0] : null,
    reason,
  });
  const lockFile = join(mobileDir, "package-lock.json");
  const lock = readJson(lockFile);
  const installed = PACKAGES.map(
    (n) => readJson(join(mobileDir, "node_modules", n, "package.json"))?.version,
  );
  if (!lock) {
    if (existsSync(lockFile)) return answer("fail", null, `${lockFile} cannot be read`);
    return installed.some(Boolean)
      ? answer("fail", null, `${lockFile} is missing. It records the exact versions: restore it`)
      : answer("absent", null, `Capacitor is not set up in ${mobileDir}`);
  }
  const locked = PACKAGES.map((n) => lock.packages?.[`node_modules/${n}`]?.version);
  const [version] = locked;
  if (locked.some((v) => !v || v !== version))
    return answer(
      "fail",
      null,
      `core, cli and android must be the same version. The lockfile has ${locked.map((v) => v ?? "none").join(", ")}`,
    );
  const missing = PACKAGES.filter((_, i) => !installed[i]);
  if (missing.length)
    return answer(
      "absent",
      version,
      `${missing.join(", ")} not installed. Run "npm ci" in ${mobileDir}`,
    );
  const off = PACKAGES.findIndex((_, i) => installed[i] !== version);
  if (off !== -1)
    return answer(
      "fail",
      version,
      `${PACKAGES[off]} ${installed[off]} is installed, but the lockfile says ${version}. Run "npm ci" in ${mobileDir}`,
    );
  const major = numbers(version)[0];
  if (major < SUPPORTED[0])
    return answer(
      "fail",
      version,
      `Capacitor ${version} is too old. Run "npx cap migrate" one major at a time, up to ${SUPPORTED[0]} or newer`,
    );
  if (!MAJORS[major])
    return answer(
      "unverifiable",
      version,
      `Capacitor ${version} has not been tested with the harness`,
    );
  return answer("pass", version, "");
}
