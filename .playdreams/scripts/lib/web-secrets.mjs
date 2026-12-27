// web-secrets — the check for passwords and keys around one build of a JS game (lib/build-secrets.mjs).
// Before it: the variables Vite puts into the page, and the files of src/, public/ and index.html. After
// it: the finished page, or the app that was made from it. Everything else the guards notice about the
// Vite config is a warning here: what counts is what the finished files hold.
import nodeFs, { existsSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { HARNESS_ROOT } from "../paths.mjs";
import { secretCheck, uploadStop } from "./build-secrets.mjs";
import { clientChildEnv, clientGuard } from "./env-client-guard.mjs";
import { isClientExposed } from "./env-keys.mjs";
import { EnvConfigError, resolveEnv } from "./env-layers.mjs";
import { APP_FILES } from "./godot-secrets.mjs";
import { ReleaseConfigError } from "./release-config-error.mjs";
import { knownSecrets, scanArchive, scanSource, scanTree, tidy } from "./secret-scan.mjs";
import { judgeVariable, shapesIn } from "./secret-shapes.mjs";
import { expandKey, loadViteFiles } from "./vite-env.mjs";
import { buildOutput } from "./web-build-output.mjs";

const MODE = "production";
const CODE = /\.(?:[cm]?[jt]sx?|vue|svelte|json|css|html?|glsl|wgsl)$/i;
// Beside the game in src/, and not part of the page. If one is imported after all, the finished page shows it.
const BESIDE = /(?:^|\/)(?:server|functions|api|backend|scripts|tests?|__tests__|e2e|\.[^/]*)\/$/i;
const TEST_FILE = /\.(?:test|spec)\.[^/]+$/i;

const sourceSkip = (rel) => {
  if (rel === "public/" || rel.startsWith("public/")) return false; // copied as it is
  if (rel.endsWith("/")) return !/^src\//.test(rel) || BESIDE.test(rel);
  return !(rel === "index.html" || (/^src\//.test(rel) && CODE.test(rel) && !TEST_FILE.test(rel)));
};

/** The secrets this project has, and what may not reach the game's own tools. A broken setup only warns. */
function settings(root, warn) {
  try {
    return resolveEnv({ root, warn: () => {} });
  } catch (e) {
    if (!(e instanceof EnvConfigError)) throw e;
    warn(
      `your keys could not be read, so the game was searched for key formats only: ${e.message}`,
    );
    return { env: {}, scrub: new Set() };
  }
}

/** What Vite would put into the page. → findings { file, name, sure } */
function variables(dir, { guard, known, result }) {
  const out = [];
  for (const f of guard.findings ?? []) {
    let level = f.secret ? f.level : "maybe";
    if (level === undefined && known.sure.has(f.secret))
      level = known.sure.get(f.secret) ? "sure" : "maybe";
    if (!level) continue; // it belongs in an app
    out.push({
      file: `${f.file} (${f.key})`,
      name: f.secret ?? "could not be checked",
      sure: level === "sure",
    });
  }
  const { parsed, fileOf } = loadViteFiles(dir, MODE, nodeFs);
  const env = clientChildEnv({ result });
  for (const key of new Set(
    [...Object.keys(parsed), ...Object.keys(env)].filter(isClientExposed),
  )) {
    const { value } = expandKey(key, { parsed, env });
    const level = judgeVariable(key, value);
    if (!level) continue;
    const shapes = shapesIn(value);
    const file = `${fileOf[key] ?? "the environment"} (${key})`;
    for (const name of shapes.length ? shapes : [key])
      out.push({ file, name, sure: level === "sure" });
  }
  return out;
}

/**
 * → { result, before(), site(dir, opts), app(file, opts), done(), found }. `result` is what resolveEnv()
 * gave. before(), site() and app() throw ReleaseConfigError when the user has to decide; `into` is the
 * folder that gets the set-aside files.
 */
export function webSecrets({
  root,
  sourceDir,
  mobile,
  platform,
  warn = () => {},
  result = settings(root, warn),
  guard = clientGuard,
}) {
  const appFiles = [
    ...APP_FILES.flatMap((f) => [join(root, f), join(sourceDir, f)]),
    ...(mobile ? [join(mobile, "android/app/google-services.json")] : []),
  ];
  const known = knownSecrets(root, { appFiles, env: result });
  const check = secretCheck({ root, platform, warn });
  const halt = (message) => {
    if (message) throw new ReleaseConfigError(message);
  };
  const after = (found, files, opts) => {
    const all = tidy(found);
    self.found = all.filter((f) => f.sure).map(({ file, name }) => ({ file, name }));
    halt(check.after(all, files, opts));
  };
  const self = {
    result,
    found: [],
    before() {
      const g = guard(sourceDir, { command: "build", mode: MODE, resolve: () => result });
      const vars = variables(sourceDir, { guard: g, known, result });
      halt(check.before(tidy([...vars, ...scanSource(sourceDir, known, sourceSkip)])));
    },
    site: (dir, opts) => after(scanTree(dir, known), [dir], opts),
    app(file, opts) {
      let found;
      try {
        found = scanArchive(file, known);
      } catch (e) {
        warn(`${basename(file)} was not searched for passwords and keys: ${e.message}`);
        return;
      }
      after(found, [file], opts);
    },
    /** The folders this build wrote, and what lies outside them: only what holds something is set aside. */
    outputs(dirs, into, stray = []) {
      const hits = dirs.map((dir) => [dir, tidy(scanTree(dir, known))]);
      const bad = hits.filter(([, found]) => found.some((f) => f.sure)).map(([dir]) => dir);
      const all = hits.flatMap(([dir, found]) =>
        found.map((f) => ({
          ...f,
          file: `${relative(into, dir).replaceAll("\\", "/")}/${f.file}`,
        })),
      );
      for (const { key, path, made } of stray) {
        if (!known.sure.has(key)) continue; // it belongs in an app
        const sure = known.sure.get(key);
        all.push({ file: relative(into, path).replaceAll("\\", "/"), name: key, sure });
        if (sure && made && !bad.includes(path)) bad.push(path);
      }
      after(all, bad, { into });
    },
    done: check.done,
  };
  return self;
}

/** The certain secrets inside a finished JS app, for its record: [{ file, name }]. */
export function appSecrets({ root, project, file, result }) {
  const appFiles = [join(project, "android/app/google-services.json")];
  const found = tidy(scanArchive(file, knownSecrets(root, { appFiles, env: result })));
  return found.filter((f) => f.sure).map(({ file: at, name }) => ({ file: at, name }));
}

/** Just before an upload: throws while a certain secret in `dir` is not allowed for the upload. */
export function siteUploadCheck({ root, dir, result }) {
  const found = tidy(scanTree(dir, knownSecrets(root, { env: result })));
  const stop = uploadStop(
    root,
    "web",
    found.filter((f) => f.sure),
  );
  if (stop) throw new ReleaseConfigError(stop);
  return found;
}

/**
 * `npm run build` of a prototype, where it lies: `run(result)` does it, and gives `stray` of
 * scanBuiltOutput() along. → its result, or
 * { ok: false, output } when the user has to decide about a password or key.
 */
export function guardedBuild(dir, { root = HARNESS_ROOT, script, args, guard, warn, result, run }) {
  const found = guard ? guard(dir, { command: "build", mode: MODE }) : null;
  const env = result ?? found?.result;
  try {
    const secrets = webSecrets({
      root,
      sourceDir: dir,
      platform: "web",
      warn,
      ...(env ? { result: env } : {}),
      ...(found ? { guard: () => found } : {}),
    });
    secrets.before();
    const r = run(secrets.result);
    if (!r.ok) return r;
    const { named } = buildOutput(dir, { script, args });
    const dirs = [...new Set([...named, join(dir, "dist")])].filter(
      (p) => p !== dir && existsSync(p),
    );
    secrets.outputs(dirs, dir, r.stray);
    secrets.done();
    return r;
  } catch (e) {
    if (!(e instanceof ReleaseConfigError)) throw e;
    return { ok: false, exitCode: null, output: e.message };
  }
}
