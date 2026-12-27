// Checks whether this computer can build a JS game as an Android app with Capacitor. Changes nothing.
//
//   node .playdreams/scripts/capacitor-doctor.mjs                  # before a project exists
//   node .playdreams/scripts/capacitor-doctor.mjs --capacitor 8    # the same, for Capacitor 8
//   node .playdreams/scripts/capacitor-doctor.mjs --id <id>        # one project, with its own version
//
// A debug build and a signed release are reported separately. The exit code is about the debug build;
// add --release to include the release. --root <dir> is the project, --dir <folder> its release folder.
//
// Exit codes: 0 ready, 1 something is missing, 2 something could not be checked (never reported as
// ready), 3 the project's packages are not installed.
import "./lib/script-run.mjs";
import { join } from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import {
  checkJava,
  checkNode,
  checkReleaseKey,
  checkSdk,
  checkStudio,
} from "./lib/capacitor-checks.mjs";
import { DEFAULT_MAJOR, MAJORS, resolveMajor, SUPPORTED } from "./lib/capacitor-majors.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import { resolveEnv } from "./lib/env-layers.mjs";
import { runReleaseCli } from "./lib/js-release-cli.mjs";
import { loadRelease, RELEASE_DIR, ReleaseConfigError } from "./lib/js-release-config.mjs";
import { MARK, report, verdict } from "./verdict.mjs";

const TOOL = "capacitor-doctor";
const UNIT = "check(s)";
const STUDIO_FILES = [
  "C:\\Program Files\\Android\\Android Studio\\product-info.json",
  "/Applications/Android Studio.app/Contents/Resources/product-info.json",
];
const ask = (cmd, args, opts = {}) =>
  spawnSync(cmd, args, { encoding: "utf8", timeout: 30_000, input: "", ...opts });

const ORDER = ["fail", "absent", "unverifiable"];
const worst = (rows) =>
  ORDER.find((s) => rows.some((r) => r.status === s)) ?? (rows.length ? "pass" : "unverifiable");

/**
 * Run every check for `major`. `project` is an extra row about a project's own packages.
 * → { major, rows, debug, release, studio }, each of the last three a verdict status.
 */
export function diagnose({
  major,
  env,
  project,
  node = process.versions.node,
  run = ask,
  studioFiles = STUDIO_FILES,
}) {
  const need = MAJORS[major];
  const base = { env, need, run, node, studioFiles };
  const build = [
    ...(project ? [project] : []),
    checkNode(base),
    checkJava(base),
    ...checkSdk(base),
  ];
  const studio = checkStudio(base);
  const key = checkReleaseKey(base);
  return {
    major,
    rows: [...build, key, studio],
    debug: worst(build),
    release: worst([...build, key]),
    studio: studio.status,
  };
}

/** What the exit code says. An unchecked item anywhere keeps it from being 0. */
export function exitVerdict(d, { release = false } = {}) {
  const gated = d.rows.filter((r) => r.area === "build" || (release && r.area === "release"));
  const unknown = d.rows.filter((r) => r.status === "unverifiable");
  const all = { unit: UNIT, of: d.rows.length, checked: d.rows.length - unknown.length };
  const status = worst([...gated, ...unknown]);
  const what = release ? "a signed release" : "a debug build";
  if (status === "pass")
    return verdict({ ...all, status, detail: `this computer can make ${what}` });
  const names = [...gated, ...unknown].filter((r) => r.status === status).map((r) => r.text);
  return verdict({ ...all, status, reason: [...new Set(names)].join("; ") });
}

const WORDS = {
  pass: "ready",
  fail: "not ready",
  absent: "not ready",
  unverifiable: "not verified",
};

export function render(d) {
  const lines = [`Capacitor ${d.major} (${MAJORS[d.major].version})`];
  for (const r of d.rows.filter((x) => x.area !== "studio")) {
    lines.push(`  ${MARK[r.status]} ${r.text}`);
    if (r.fix && r.status !== "pass") lines.push(`      ${r.fix}`);
  }
  const studio = d.rows.find((r) => r.area === "studio");
  lines.push(`Debug build: ${WORDS[d.debug]}`);
  lines.push(`Signed release: ${WORDS[d.release]}`);
  lines.push(`Android Studio: ${studio.text}`);
  if (d.studio !== "pass")
    lines.push("  Builds work without it. It is only needed to open the project.");
  return lines.join("\n");
}

/** The project's own major and, as a row, the state of its packages. */
function projectMajor({ root, id, dir }) {
  const { config, home } = loadRelease(root, id, { dir });
  if (!config.mobile)
    throw new ReleaseConfigError(
      `"${id}" has no Android project yet. Create it with: node .playdreams/scripts/mobile-release.mjs init --id ${id}`,
    );
  const r = resolveMajor(join(home, "mobile"));
  if (!MAJORS[r.major]) return { stop: r };
  const text = r.status === "pass" ? `Capacitor ${r.version} is installed as recorded` : r.reason;
  return { major: r.major, project: { id: "packages", area: "build", status: r.status, text } };
}

const refuse = (reason) => report(TOOL, verdict({ status: "fail", reason, unit: UNIT }));

function check({ id, dir = RELEASE_DIR, capacitor, release, root }) {
  if (id && capacitor)
    return refuse("--id uses the project's own version, so it cannot be combined with --capacitor");
  const chosen = Number(capacitor ?? DEFAULT_MAJOR);
  if (!MAJORS[chosen]) return refuse(`--capacitor must be ${SUPPORTED.join(" or ")}`);
  const target = id ? projectMajor({ root, id, dir }) : { major: chosen };
  if (target.stop) {
    const { status, reason } = target.stop;
    return report(TOOL, verdict({ status, reason, unit: UNIT }));
  }
  const { env } = resolveEnv({ root, warn: () => {} });
  const d = diagnose({ ...target, env });
  console.log(render(d));
  return report(TOOL, exitVerdict(d, { release }));
}

export const run = (argv) =>
  runReleaseCli({
    tool: TOOL,
    argv,
    spec: { values: ["id", "dir", "capacitor", "root"], booleans: ["release"] },
    main: ({ flags, positional }) =>
      positional.length ? refuse(`unexpected "${positional.join(" ")}"`) : check(flags),
  });

if (isEntrypoint(import.meta.url)) process.exitCode = await run(process.argv.slice(2));
