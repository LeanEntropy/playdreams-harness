// Web release: the production build of a JS game, as a static folder that any host can serve.
//
//   node .playdreams/scripts/web-release.mjs init   --id <id> [--name "My Game"] [--source <folder>]
//   node .playdreams/scripts/web-release.mjs build  --id <id>
//   node .playdreams/scripts/web-release.mjs verify --id <id>   # just before an upload
//   node .playdreams/scripts/web-release.mjs smoke  --id <id>   # plays that folder in a browser
//
// `init` writes release/<id>/release.json and nothing else. `build` works on a copy of the game, so
// the prototype and its dist/ stay as they are, and puts the result in a new folder under
// release/<id>/builds/. `verify` and `smoke` look at the newest build and never rebuild it.
// What `build` notices (types, size, source maps) is a warning, and `verify` refuses that build. Only a
// password or key inside the game stops `build`, until the user allows it (secret-in-build.mjs).
// --dir <folder> keeps releases somewhere other than release/. --root <dir> is the project.
//
// Exit codes: 0 done, 1 failed or refused, 2 could not be checked, 3 there is no build yet.
import "./lib/script-run.mjs";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import { resolveEnv } from "./lib/env-layers.mjs";
import { listBuilds, openBuild, publishWebBuild, removeTree } from "./lib/js-release-builds.mjs";
import { runReleaseCli } from "./lib/js-release-cli.mjs";
import {
  createRelease,
  defaultSource,
  loadRelease,
  RELEASE_DIR,
  ReleaseConfigError,
} from "./lib/js-release-config.mjs";
import { budgetProblems, compareSite, listSite, measureSite } from "./lib/js-release-manifest.mjs";
import { buildSite } from "./lib/js-release-site.mjs";
import { releaseSecrets, scanFolder, scanLine } from "./lib/release-scan.mjs";
import { siteUploadCheck, webSecrets } from "./lib/web-secrets.mjs";
import { absent, report, unverifiable, verdict } from "./verdict.mjs";
import { applyPwa } from "./web-pwa.mjs";

const TOOL = "web-release";
const FILES = "file(s)";
const say = (msg) => console.log(`[${TOOL}] ${msg}`);
const warn = (msg) => console.warn(`[${TOOL}] warning: ${msg}`);
const fail = (reason) => report(TOOL, verdict({ status: "fail", reason, unit: FILES }));

// "Nothing known to look for" does not stop a web build, but it is never reported as clean. What was found
// is webSecrets' to judge. → { r, unread }: a problem of the scan itself, or undefined
function scanned(site, env) {
  const r = scanFolder({ dir: site, secrets: releaseSecrets(env) });
  (r.status === "pass" ? say : warn)(scanLine(r));
  return { r, unread: r.problems.length ? scanLine({ ...r, findings: [] }) : undefined };
}

export function init({ root, id, name, source, dir }) {
  const from = source ?? defaultSource(root, id);
  if (!from)
    throw new ReleaseConfigError(
      `there is no game at prototypes/${id}. Name its folder with --source <folder>`,
    );
  const made = createRelease(root, id, { source: from, name: name ?? id, dir });
  say(made.created ? `created ${made.file}` : `${made.file} already exists and was left as it is`);
  return 0;
}

export function build({ root, id, dir }) {
  const { config, home, sourceDir } = loadRelease(root, id, { dir });
  const { tmp } = openBuild(home);
  try {
    say(`building ${config.source}`);
    const secrets = webSecrets({ root, sourceDir, platform: "web", warn });
    const { base } = config.web;
    const { site, env, notes, findings } = buildSite({ root, sourceDir, tmp, base, secrets });
    const pwa = applyPwa({ site, id, name: config.name, enabled: config.web.pwa });
    for (const n of [...notes, ...pwa.notes]) warn(n);

    const files = listSite(site);
    const size = measureSite(site, files, config.web.base);
    for (const ref of size.fromHost)
      warn(`${ref} comes from your host. It is not in the build, so it was not checked`);
    const over = budgetProblems(size, config.budgets).map((p) => `over budget. ${p}`);
    findings.push(...size.missing, ...over);
    secrets.site(site, { into: join(home, "builds") });
    const { r: scan, unread } = scanned(site, env);
    if (unread) findings.push(unread);
    for (const f of findings) console.warn(`[${TOOL}] WARNING: ${f}`);
    const { initialJsGzipKB, totalMB } = size;
    writeFileSync(
      join(tmp, "manifest.json"),
      `${JSON.stringify(
        {
          schema: 1,
          id,
          version: config.version,
          base: config.web.base,
          pwa: config.web.pwa,
          initialJsGzipKB,
          totalMB,
          secrets: scan.status === "pass" ? "none found" : "not verified",
          findings,
          files,
        },
        null,
        2,
      )}\n`,
    );
    const done = publishWebBuild(home, tmp);
    say(`${files.length} files, ${totalMB} MB, first load ${initialJsGzipKB} KB of compressed JS`);
    secrets.done();
    say(
      findings.length
        ? `built, with ${findings.length} warning(s): ${join(done, "site")}. The check before an upload (verify) refuses it until they are fixed`
        : `ready to upload: ${join(done, "site")}`,
    );
    say("your host should send index.html and sw.js with Cache-Control: no-cache");
    return 0;
  } finally {
    removeTree(tmp);
  }
}

// → { site, manifest } of the newest build, or { code } when there is none that can be read.
function newest({ root, id, dir }) {
  const release = loadRelease(root, id, { dir });
  const [folder] = listBuilds(release.home, "web");
  if (!folder)
    return { code: report(TOOL, absent(`"${id}" has no web build yet`, { unit: FILES })) };
  const file = join(folder, "manifest.json");
  if (!existsSync(file)) return { code: fail(`${folder} has no manifest.json`) };
  try {
    const manifest = JSON.parse(readFileSync(file, "utf8"));
    if (!Array.isArray(manifest.files) || !manifest.files.length)
      throw new Error("it lists no files");
    return { ...release, site: join(folder, "site"), subject: basename(folder), manifest };
  } catch (e) {
    return { code: fail(`${file} cannot be read (${e.message})`) };
  }
}

// Settings changed since the build: the folder is intact, but it is not what would be built now.
function outdated({ config, manifest }) {
  const pairs = [
    ["version", manifest.version, config.version],
    ["web.base", manifest.base, config.web.base],
    ["web.pwa", manifest.pwa, config.web.pwa],
  ];
  return pairs
    .filter(([, built, now]) => built !== now)
    .map(([key, built, now]) => `${key} is ${built} in the build and ${now} in release.json`);
}

export function verify(opts) {
  const b = newest(opts);
  if (b.code !== undefined) return b.code;
  const old = outdated(b);
  if (old.length) {
    const where = opts.dir && opts.dir !== RELEASE_DIR ? ` --dir ${opts.dir}` : "";
    return fail(
      `${b.subject} is out of date: ${old.join("; ")}. Rebuild with: node .playdreams/scripts/web-release.mjs build --id ${opts.id}${where}`,
    );
  }
  const { files } = b.manifest;
  const problems = compareSite(b.site, files);
  if (problems.length)
    return fail(`${b.site} is not what was built. ${problems.slice(0, 10).join("; ")}`);
  if (b.manifest.findings?.length)
    return fail(`${b.subject} was built with problems: ${b.manifest.findings.join("; ")}`);
  const env = resolveEnv({ root: opts.root, warn: () => {} });
  for (const f of siteUploadCheck({ root: opts.root, dir: b.site, result: env }))
    warn(`${f.file} holds or may hold a password or key: ${f.name}`);
  const { unread } = scanned(b.site, env);
  if (unread) return fail(unread);
  return report(
    TOOL,
    verdict({
      status: "pass",
      checked: files.length,
      of: files.length,
      unit: FILES,
      subject: b.subject,
      detail: `unchanged since the build. Upload ${b.site}`,
    }),
  );
}

export async function smoke(opts) {
  const b = newest(opts);
  if (b.code !== undefined) return b.code;
  const { smokeSite } = await import("./lib/js-release-smoke.mjs");
  let r;
  try {
    r = await smokeSite({
      site: b.site,
      id: opts.id,
      base: b.manifest.base,
      playwrightDir: b.sourceDir,
    });
  } catch (e) {
    // Playwright frames its own advice in a box: say it in one line.
    const why = /Executable doesn't exist/.test(e.message)
      ? 'its browser is not installed. Run "npx playwright install chromium" in the game\'s folder'
      : e.message.split("\n")[0];
    return report(TOOL, unverifiable(`the browser check could not run: ${why}`));
  }
  const bad = r.passes.filter((p) => !p.ok);
  const all = { unit: "browser pass(es)", subject: b.subject, of: r.passes.length };
  if (bad.length)
    return report(
      TOOL,
      verdict({
        ...all,
        status: "fail",
        checked: r.passes.length,
        reason: bad.map((p) => `${p.name}: ${p.why}`).join(". "),
      }),
    );
  return report(
    TOOL,
    verdict({ ...all, status: "pass", checked: r.passes.length, detail: `played from ${r.url}` }),
  );
}

const COMMANDS = { init, build, verify, smoke };

export const run = (argv) =>
  runReleaseCli({
    tool: TOOL,
    argv,
    spec: { values: ["id", "name", "source", "dir", "root"] },
    main: ({ flags, positional, refuse }) => {
      const [name, ...rest] = positional;
      if (!Object.hasOwn(COMMANDS, name ?? "") || rest.length)
        return refuse(`unknown command "${positional.join(" ")}"`);
      if (!flags.id) return refuse("--id is missing");
      return COMMANDS[name]({ dir: RELEASE_DIR, ...flags });
    },
  });

if (isEntrypoint(import.meta.url)) process.exitCode = await run(process.argv.slice(2));
