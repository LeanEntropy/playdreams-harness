// The one secret scan for files that ship: every regular file of a folder, whatever its extension,
// searched for the secret values the harness knows, with a count of how much was read. Anything it
// could not read is a failure that names it, never a quiet pass. Every web build goes through it
// (web-run-util buildDist, env-run --web, env-bundle-scan), and so do releases (release-scan.mjs,
// which adds AAB / APK). It loads no release code, so the prototype lane can use it.
//
// LIMITS: it finds values the harness knows, not every secret. It does not look inside data a game
// compresses itself (a .gz or .zip among the files), nor for values split up or otherwise transformed.
// Results carry key NAMES and file paths only, never a value.
import nodeFs from "node:fs";
import { join, relative } from "node:path";
import { encodedForms, scanNames } from "./env-client-guard.mjs";

const MIN_LENGTH = 8;
/** The problem reported for a folder that holds no file at all. */
export const NO_FILES = "there are no files to check";

/** What to look for, from a resolveEnv() result: { needles: [[key, Buffer]], tooShort: [key] }. */
export function releaseSecrets(result) {
  const needles = [];
  const tooShort = [];
  for (const key of scanNames(result)) {
    const all = [result.env?.[key], ...(result.valuesOf?.(key) ?? []).map((v) => v.value)];
    for (const value of new Set(all.filter((v) => typeof v === "string" && v))) {
      if (value.length < MIN_LENGTH) {
        tooShort.push(key);
        continue;
      }
      for (const form of encodedForms(value)) needles.push([key, Buffer.from(form, "utf8")]);
      needles.push([key, Buffer.from(value, "utf16le")]); // Android resource tables
    }
  }
  return { needles, tooShort: [...new Set(tooShort)] };
}

export function verdictOf({ secrets, findings, problems, scanned, of }) {
  let status = "pass";
  if (findings.length || problems.length || scanned === 0 || scanned !== of) status = "fail";
  else if (!secrets.needles.length) status = "unverifiable";
  return { status, findings, problems, scanned, of, tooShort: secrets.tooShort };
}

export function matcher(secrets, findings) {
  return (file, bytes) => {
    const name = Buffer.from(file, "utf8");
    const hit = new Set();
    for (const [key, needle] of secrets.needles)
      if (!hit.has(key) && (bytes.includes(needle) || name.includes(needle))) hit.add(key);
    // A name that itself carries the value is not repeated in the report.
    const leaks = secrets.needles.some(([, n]) => name.includes(n));
    for (const key of hit) findings.push({ key, file: leaks ? "(a file name)" : file });
  };
}

/** Scan every file under `dir`. → { status, findings, problems, scanned, of, tooShort } */
export function scanFolder({ dir, secrets, fs = nodeFs }) {
  const findings = [];
  const problems = [];
  const match = matcher(secrets, findings);
  let scanned = 0;
  let of = 0;
  const walk = (at) => {
    const rel = relative(dir, at).replaceAll("\\", "/") || ".";
    let entries;
    try {
      entries = fs.readdirSync(at, { withFileTypes: true });
    } catch (e) {
      problems.push(`cannot read the folder ${rel} (${e.code ?? e.message})`);
      return;
    }
    for (const e of entries) {
      const p = join(at, e.name);
      const file = relative(dir, p).replaceAll("\\", "/");
      if (e.isDirectory()) {
        walk(p);
        continue;
      }
      of++;
      if (!e.isFile()) {
        problems.push(`${file} is a link or a special file, so what it holds was not checked`);
        continue;
      }
      try {
        match(file, fs.readFileSync(p));
        scanned++;
      } catch (err) {
        problems.push(`cannot read ${file} (${err.code ?? err.message})`);
      }
    }
  };
  walk(dir);
  if (!of && !problems.length) problems.push(NO_FILES);
  return verdictOf({ secrets, findings, problems, scanned, of });
}

/** One line for a person: what was read, and what it means. */
export function scanLine(r) {
  const read = `scanned ${r.scanned} of ${r.of} files`;
  const short = r.tooShort.length
    ? ` (${r.tooShort.join(", ")}: under ${MIN_LENGTH} characters, too short to look for)`
    : "";
  const unread = r.problems.length ? `. ${r.problems.join("; ")}` : "";
  if (r.status === "unverifiable")
    return `secrets not verified: ${read}, but no known secret value to look for${short}${unread}`;
  if (r.status === "pass") return `no known secret value found: ${read}${short}`;
  const found = r.findings.map((f) => `${f.key} in ${f.file}`);
  return `secret scan failed: ${read}. ${[...found, ...r.problems].join("; ")}`;
}

/**
 * Scan a finished build folder for the secrets of a resolveEnv() result. → { ok, line, ...scanFolder }.
 * With no secret value to look for nothing can leak, so nothing fails; `line` says it is unverified.
 */
export function scanBuild({ dir, result, fs }) {
  const secrets = releaseSecrets(result);
  const r = scanFolder({ dir, secrets, fs });
  if (!secrets.needles.length) r.status = "unverifiable";
  return { ...r, ok: r.status !== "fail", line: scanLine(r) };
}
