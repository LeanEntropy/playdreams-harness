// secret-scan — looks for passwords and keys in what a build will pack, and in the finished app.
// → findings { file, name, sure } (lib/secret-shapes.mjs says what is sure). Never a value.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { readAabEntriesBytes } from "../audit-package-io.mjs";
import { scanNames } from "./env-client-guard.mjs";
import { EnvConfigError, resolveEnv } from "./env-layers.mjs";
import { releaseSecrets } from "./output-scan.mjs";
import { judgeKnown, shapesIn } from "./secret-shapes.mjs";

const CHUNK = 32 * 1024 * 1024;
const OVERLAP = 16 * 1024;
const MAX_SOURCE = 5 * 1024 * 1024;
// Compiled engine and library code: it holds sample keys of its own, never the game's.
const COMPILED = /\.(?:so|dex|wasm|dll|exe|dylib|a|node|jar)$/i;
// A key file or an env file has no business in an app, whatever is in it.
const KEY_FILE =
  /(?:^|\/)(?:\.env(?:\.(?!example$|sample$|template$)[\w.-]+)?|[^/]+\.(?:jks|keystore|p12|pfx|p8))$/i;
const GOOGLE_KEY = /AIza[\w-]{35}/g;

/** The secrets the harness knows for this project. `appKeys` are values that belong in an app. */
export function knownSecrets(root, { appFiles = [], env } = {}) {
  let result = env;
  try {
    result ??= resolveEnv({ root, warn: () => {} });
  } catch (e) {
    if (!(e instanceof EnvConfigError)) throw e;
    result = { env: {}, scrub: new Set() };
  }
  const appKeys = new Set();
  for (const file of appFiles)
    try {
      for (const [key] of readFileSync(file, "utf8").matchAll(GOOGLE_KEY)) appKeys.add(key);
    } catch {
      // no such file
    }
  const sure = new Map();
  for (const key of scanNames(result)) {
    const values = [result.env?.[key], ...(result.valuesOf?.(key) ?? []).map((v) => v.value)];
    const answers = values.filter(Boolean).map((v) => judgeKnown(key, v, appKeys));
    if (answers.includes("sure")) sure.set(key, true);
    else if (answers.includes("maybe")) sure.set(key, false);
  }
  const { needles } = releaseSecrets(result);
  return { sure, needles: needles.filter(([key]) => sure.has(key)) };
}

function* windows(bytes) {
  for (let at = 0; at < bytes.length; at += CHUNK)
    yield bytes.subarray(at, at + CHUNK + OVERLAP).toString("latin1");
}

/** What one file holds. `packed` false: a source file, which may lie beside the app. */
export function scanBytes(file, bytes, known) {
  const out = new Map();
  if (KEY_FILE.test(file)) out.set(`the file ${basename(file)}`, true);
  for (const [key, needle] of known.needles)
    if (!out.has(key) && bytes.includes(needle)) out.set(key, known.sure.get(key));
  if (!COMPILED.test(file))
    for (const text of windows(bytes)) for (const name of shapesIn(text)) out.set(name, true);
  return [...out].map(([name, sure]) => ({ file, name, sure }));
}

/** Every entry of a finished AAB, APK, IPA or ZIP. */
export const scanArchive = (file, known) =>
  readAabEntriesBytes(file, { match: () => true }).flatMap((e) =>
    scanBytes(e.name, e.bytes, known),
  );

function* walk(dir, skip, at = dir) {
  for (const e of readdirSync(at, { withFileTypes: true })) {
    const path = join(at, e.name);
    const rel = relative(dir, path).replaceAll("\\", "/");
    if (skip(e.isDirectory() ? `${rel}/` : rel, path)) continue;
    if (e.isDirectory()) yield* walk(dir, skip, path);
    else if (e.isFile()) yield { path, rel };
  }
}

/** Every file of a finished folder. `skip(rel, path)` leaves files or folders ("name/") out. */
export function scanTree(dir, known, { skip = () => false, max = Number.POSITIVE_INFINITY } = {}) {
  const findings = [];
  for (const { path, rel } of walk(dir, skip)) {
    if (KEY_FILE.test(rel))
      findings.push({ file: rel, name: `the file ${basename(rel)}`, sure: true });
    else if (statSync(path).size <= max)
      findings.push(...scanBytes(rel, readFileSync(path), known));
  }
  return findings;
}

/** The game's own files before a build. The large ones are looked at in the finished app. */
export const scanSource = (dir, known, skip) => scanTree(dir, known, { skip, max: MAX_SOURCE });

/** One finding per file and name, the sure ones first. */
export function tidy(findings) {
  const seen = new Map();
  for (const f of findings) {
    const key = `${f.file}\0${f.name}`;
    if (!seen.get(key)?.sure) seen.set(key, f);
  }
  return [...seen.values()].sort((a, b) => Number(b.sure) - Number(a.sure));
}
