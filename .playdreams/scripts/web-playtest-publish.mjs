// Publishes a web-lane prototype's `dist/` build as a Companion PLAYTEST
// session — the web-lane analog of the Godot playtest-round recipe
// (_companion.md "Playtest rounds"): a `play` block + a couple of `question`
// blocks, then a Companion rebuild. WITHOUT --notify by default.
//
// The `play` block's iframe `src` is project-relative and companion-serve.mjs
// serves the whole PROJECT ROOT (never a prototype's own dist/ as its
// webroot), but Vite emits root-absolute asset refs (`src="/assets/x.js"`) by
// default — those 404 once the build is embedded at any path but the site
// root. So this COPIES the prototype's dist/ into a companion-owned,
// reproducible location (`.playdreams/var/web/companion-builds/<prototypeId>/`,
// gitignored like the rest of `.playdreams/var/web/`) and rewrites the COPY's
// root-absolute `src=`/`href=` refs to relative ones — safe served from
// anywhere under the project root. The prototype's own dist/ is untouched;
// no template or runner is edited.
//
//   node web-playtest-publish.mjs --prototype <id> --dir <abs-prototype-dir>
//     [--no-build] [--question "text"]... [--title "..."] [--summary "..."]
//     [--caption "..."] [--width N] [--height N] [--agent civi|jen]
//     [--session-id <id>] [--group <g>] [--notify] [--root <dir>]
//
// --no-build reuses an existing dist/ (must already exist); the default
// builds fresh (mirrors run-web-capture/run-web-smoke's dist-mode convention:
// verification runs against a fresh build, not a possibly-stale one).
import "./lib/script-run.mjs";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  inlineMapMessage,
  isMapFile,
  leftOutLine,
  mapsIn,
  withoutMapLink,
} from "./lib/source-maps.mjs";
import { COMPANION_DIR, VAR_DIR } from "./paths.mjs";
import { buildSite, notifyText, notifyUrl } from "./render-companion-site.mjs";
import { buildDist } from "./web-run-util.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
// Mirrors web-dev-server.mjs / prototype-registry.mjs: two dirs up from
// .playdreams/scripts/ is the project this copy of the script lives in.
export const HARNESS_ROOT = path.resolve(here, "..", "..");

export function buildDirFor(prototypeId, root = HARNESS_ROOT) {
  return path.join(root, VAR_DIR, "web", "companion-builds", prototypeId);
}

// Rewrite Vite's root-absolute `src="/..."` / `href="/..."` references (the
// default `base: "/"` build output) to relative ones, so the copied build
// boots correctly served from anywhere under the project root, not just its
// own webroot. Pure string transform; only touches `src=`/`href=` attribute
// values starting with a single `/` — never `//cdn...` (protocol-relative) or
// an absolute `http(s)://` URL.
export function rewriteRootAssetPaths(html) {
  return String(html ?? "").replace(/(\s(?:src|href)=")\/(?!\/)/g, "$1./");
}

// The copy is for testers, so it carries no source code: map files stay in dist/, and a script's last
// line no longer names one.
function copyDirRecursive(srcDir, destDir) {
  mkdirSync(destDir, { recursive: true });
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    const s = path.join(srcDir, entry.name);
    const d = path.join(destDir, entry.name);
    if (entry.isDirectory()) copyDirRecursive(s, d);
    else if (isMapFile(s)) console.error(`[web-playtest] ${leftOutLine(s)}`);
    else if (/\.(?:[cm]?js|css)$/i.test(entry.name))
      writeFileSync(d, withoutMapLink(readFileSync(s)));
    else copyFileSync(s, d);
  }
}

// Copy `<prototypeDir>/dist/` into the companion build location for
// `prototypeId`, rewriting the copy's index.html in place. Throws if dist/
// wasn't built, or if a file in it holds its own source map. Returns the
// absolute paths of the copy dir + its index.html.
export function publishBuildAssets(prototypeDir, prototypeId, root = HARNESS_ROOT) {
  const distDir = path.join(prototypeDir, "dist");
  const distIndex = path.join(distDir, "index.html");
  if (!existsSync(distIndex)) {
    throw new Error(
      `no dist/index.html in ${prototypeDir} — build the prototype first (npm run build), or drop --no-build`,
    );
  }
  const inline = mapsIn(distDir).find((f) => !isMapFile(path.join(distDir, f)));
  if (inline) throw new Error(inlineMapMessage(path.join(distDir, inline)));
  const destDir = buildDirFor(prototypeId, root);
  rmSync(destDir, { recursive: true, force: true }); // drop any stale prior copy
  copyDirRecursive(distDir, destDir);
  const indexPath = path.join(destDir, "index.html");
  writeFileSync(indexPath, rewriteRootAssetPaths(readFileSync(indexPath, "utf8")));
  return { destDir, indexPath };
}

// Project-relative, forward-slash path — companion asset refs are always
// project-relative (see companion-blocks.mjs's assetUrl).
export function toProjectRelative(root, absPath) {
  return path.relative(root, absPath).split(path.sep).join("/");
}

// The design doc's default playtest questions (_companion.md "Round
// discipline") for when the caller supplies none of its own.
export function defaultQuestions() {
  return [
    { id: "impression", q: "Overall impression?", kind: "text" },
    { id: "moment", q: "What moment stood out?", kind: "text" },
    { id: "play-again", q: "Would you play again? Why?", kind: "choice", options: ["yes", "no"] },
  ];
}

// Build the session JSON doc (mode "playtest" — companion-sessions.mjs
// already renders `play` + `questions` for this mode unchanged). `updatedAt`
// is deliberately left unset: sessions have no central writer to stamp it, so
// the build derives recency from the file's mtime instead (see
// companion-sessions.mjs's listSessions).
export function buildPlaytestSession({
  id,
  prototypeId,
  title,
  changeSummary,
  playSrc,
  playCaption,
  width,
  height,
  questions,
  agent = "civi",
  group,
} = {}) {
  return {
    id,
    mode: "playtest",
    agent,
    title: title ?? `Playtest — ${prototypeId}`,
    question: "Play it, then answer a couple of quick questions.",
    ...(changeSummary ? { context: [changeSummary] } : {}),
    play: {
      src: playSrc,
      caption: playCaption ?? `${prototypeId} — try it`,
      ...(Number.isFinite(width) ? { width } : {}),
      ...(Number.isFinite(height) ? { height } : {}),
    },
    questions: questions?.length ? questions : defaultQuestions(),
    group: group ?? prototypeId,
  };
}

export function writeSessionFile(root, session) {
  const dir = path.join(root, COMPANION_DIR, "sessions");
  mkdirSync(dir, { recursive: true });
  const p = path.join(dir, `${session.id}.session.json`);
  writeFileSync(p, `${JSON.stringify(session, null, 2)}\n`);
  return p;
}

// The whole publish flow: optional fresh build -> copy+rewrite dist -> write
// the session -> (CLI only) rebuild the Companion site. `runBuild` is
// injectable so tests never actually shell out to npm.
export function publishPlaytest(opts = {}) {
  const {
    prototypeId,
    prototypeDir,
    root = HARNESS_ROOT,
    build = true,
    title,
    changeSummary,
    caption,
    width,
    height,
    questions,
    agent,
    sessionId,
    group,
    runBuild = (dir) => buildDist(dir),
  } = opts;
  if (!prototypeId) throw new Error("--prototype is required");
  if (!prototypeDir) throw new Error("--dir is required");

  if (build) {
    const r = runBuild(prototypeDir);
    if (!r.ok) throw new Error(`npm run build failed (exit ${r.exitCode}):\n${r.output}`);
  }
  const { indexPath } = publishBuildAssets(prototypeDir, prototypeId, root);
  const playSrc = toProjectRelative(root, indexPath);
  const id = sessionId ?? `${prototypeId}-playtest`;
  const session = buildPlaytestSession({
    id,
    prototypeId,
    title,
    changeSummary,
    playSrc,
    playCaption: caption,
    width,
    height,
    questions,
    agent,
    group,
  });
  const sessionPath = writeSessionFile(root, session);
  return { session, sessionPath, playSrc };
}

// ---- CLI ----

function usage() {
  console.error(
    "usage: node web-playtest-publish.mjs --prototype <id> --dir <abs-prototype-dir>\n" +
      '  [--no-build] [--question "text"]... [--title "..."] [--summary "..."]\n' +
      '  [--caption "..."] [--width N] [--height N] [--agent civi|jen]\n' +
      "  [--session-id <id>] [--group <g>] [--notify] [--root <dir>]",
  );
}

// Tiny local flag parser: everything is `--flag value` except the boolean
// `--no-build` / `--notify` and the repeatable `--question` (collected into
// an array — the shared web-run-util parseFlags can't accumulate repeats).
function parseArgv(argv) {
  const out = { questions: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--no-build" || a === "--notify") {
      out[a.slice(2)] = true;
      continue;
    }
    if (a === "--question") {
      out.questions.push(argv[++i]);
      continue;
    }
    if (a.startsWith("--")) {
      out[a.slice(2)] = argv[++i];
    }
  }
  return out;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const args = parseArgv(process.argv.slice(2));
  if (!args.prototype || !args.dir) {
    usage();
    process.exit(1);
  } else {
    try {
      const root = args.root ? path.resolve(args.root) : HARNESS_ROOT;
      const questions = args.questions.length
        ? args.questions.map((q, i) => ({ id: `q${i + 1}`, q, kind: "text" }))
        : undefined;
      const result = publishPlaytest({
        prototypeId: args.prototype,
        prototypeDir: path.resolve(args.dir),
        root,
        build: !args["no-build"],
        title: args.title,
        changeSummary: args.summary,
        caption: args.caption,
        width: args.width ? Number(args.width) : undefined,
        height: args.height ? Number(args.height) : undefined,
        agent: args.agent,
        sessionId: args["session-id"],
        group: args.group,
        questions,
      });
      const indexPath = buildSite(path.join(root, COMPANION_DIR));
      console.log(`[web-playtest-publish] session -> ${result.sessionPath}`);
      console.log(`[web-playtest-publish] play src -> ${result.playSrc}`);
      console.log(indexPath);
      if (args.notify) {
        try {
          const { loadJenConfig } = await import("./jen-config.mjs");
          const cfg = loadJenConfig(".");
          const { notify, formatNotifySkip } = await import("./notify.mjs");
          const r = await notify({ text: notifyText(process.env) }, cfg);
          // An unsent notify is LOUD (stderr banner), never a one-line skip: a silent
          // no-op leaves a playtest round waiting where nobody sees it.
          if (r.sent) console.log("[web-playtest-publish] telegram notified");
          else
            console.error(
              formatNotifySkip({ reason: r.reason, url: notifyUrl(process.env), what: "playtest" }),
            );
        } catch (e) {
          console.error(`[web-playtest-publish] notify failed: ${e.message}`);
        }
      }
    } catch (e) {
      console.error(`[web-playtest-publish] ERROR: ${e.message}`);
      process.exit(1);
    }
  }
}
