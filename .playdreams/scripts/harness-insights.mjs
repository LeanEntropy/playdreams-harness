// Harness-improvement insights captured from real project use.
// PROJECT-AGNOSTIC ONLY: observations about the *harness* (assumptions, tooling,
// docs, MCP reliability) — never project content. Appended to
// tracking/harness-insights.jsonl under the MAIN checkout's root (`--root` overrides);
// harvested back into the harness.
// See agent-extensions/_harness-insights.md. Pure fns are unit-tested.
// The pure text/log layer (fingerprints, merge, archive, queue staleness) lives in
// insights-lifecycle.mjs and is re-exported here so importers see one module.

import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { pathToFileURL } from "node:url";
import {
  archiveLines,
  classifiedStillActive,
  exportSource,
  fingerprintInsight,
  fingerprintsFromText,
  mergeInsightLines,
  renderPromotions,
  renderReport,
} from "./insights-lifecycle.mjs";

export { FAILURE_CATEGORIES, SCOPES, validateInsightFields } from "./insights-schema.mjs";

import { noteArgvOrExit } from "./insight-note-input.mjs";
import { archiveWithIds, renderResolutionTally } from "./insights-resolution.mjs";
import { parseInsightFlags, validateInsightFields } from "./insights-schema.mjs";
import { harnessRoot } from "./lib/repo-root.mjs";
import { newEventId } from "./lib/telemetry-ids.mjs";
import {
  HARNESS_INSIGHTS,
  HARNESS_INSIGHTS_PROCESSED,
  HARNESS_VERSION_FILE,
  TRACKING_DIR,
} from "./paths.mjs";
import { resolveProjectIdentity } from "./project-identity.mjs";

export {
  archiveLines,
  classifiedStillActive,
  compactInsights,
  exportSource,
  fingerprintedLines,
  fingerprintInsight,
  fingerprintsFromText,
  mergeInsightLines,
  normalizeInsightText,
  PROCESSED_CAP,
  parseIdList,
  promotionGroups,
  queueStatus,
  RECURRENCE_MIN_PROJECTS,
  renderPromotions,
  renderReport,
  reportInsights,
} from "./insights-lifecycle.mjs";

export const CATEGORIES = [
  "assumption", // a harness assumption that broke (e.g. project root != engine root)
  "mcp-reliability", // bridge drops, wait-for-ready windows, 401, modal blocks
  "skill-efficacy", // unity-validate iterations-to-green, unity-capture stale rate, ...
  "gotcha", // which documented gotcha actually fired
  "model-routing", // model x taskType fit on real work
  "figma-unity", // the Figma->Unity emitter in practice
  "doc-accuracy", // a doc that was wrong/incomplete when applied
  "friction", // had to deviate from the documented workflow
  "installer", // install/update-time failure: install-into, update-harness, seeds, projection
  "growth-practice", // NOMINATION QUEUE ONLY: a growth/economy METHOD a human may promote to doctrine
  "runtime", // the client/shell/OS the harness runs on (Claude Code, Codex, the Bash layer): log the WORKAROUND
  "tool-gap", // a capability the harness lacks, shown by work done around it (auto-filed: auto-insights.mjs)
  "discovery", // a better way: a new tool, workflow, process or technique the harness should adopt
];
const SEVERITIES = ["info", "minor", "major"];

// The harness version an insight was logged AGAINST — the baseline a later harvest needs to
// answer "was this already fixed?" without re-reading current code for every entry (13 of 200
// entries in the 2026-08-06 harvest had to be hand-classified STALE for want of it).
// `.playdreams/template-manifest.json` is the source of truth (templateVersion); the installed
// `harness-version.json` marker is the fallback for a tree that has one but no manifest.
// Unknowable => "" — a blank field is honest, a guessed version is not.
export function readHarnessVersion(root = ".", fsLike = nodeFs) {
  const read = (rel, key) => {
    try {
      const j = JSON.parse(fsLike.readFileSync(nodePath.join(root, rel), "utf8"));
      const v = j?.[key];
      return typeof v === "string" && v ? v : "";
    } catch {
      return "";
    }
  };
  return (
    read(".playdreams/template-manifest.json", "templateVersion") ||
    read(HARNESS_VERSION_FILE, "version")
  );
}

export function makeInsight({
  category,
  observation,
  suggestion = "",
  severity = "info",
  project = "",
  projectIdentity = "",
  harnessVersion = "",
  promoted,
  resolved,
  reproduced,
  fix,
  scope,
  attachment,
  now = () => new Date().toISOString(),
}) {
  if (!CATEGORIES.includes(category))
    throw new Error(`unknown category "${category}" (one of: ${CATEGORIES.join(", ")})`);
  if (!observation) throw new Error("observation is required");
  if (!SEVERITIES.includes(severity))
    throw new Error(`severity must be one of: ${SEVERITIES.join(", ")}`);
  return {
    ts: now(),
    project: String(project),
    // The STABLE identity beside the directory-derived name — what cross-project recurrence
    // counts. Omitted when unknown, so a record built without one keeps its old shape exactly.
    ...(projectIdentity ? { projectIdentity: String(projectIdentity) } : {}),
    harnessVersion: String(harnessVersion),
    category,
    observation: String(observation),
    suggestion: String(suggestion),
    severity,
    // The structured fields (scope always, the rest only when given) — insights-schema.mjs.
    ...validateInsightFields({
      category,
      observation,
      resolved,
      reproduced,
      fix,
      scope,
      promoted,
      attachment,
    }),
  };
}

// Safe optional read through an injectable fs (so tests need not provide read methods):
// missing file / absent method / read error all degrade to empty text.
function readTextSafe(fsLike, path) {
  try {
    if (typeof fsLike.existsSync === "function" && !fsLike.existsSync(path)) return "";
    if (typeof fsLike.readFileSync !== "function") return "";
    return fsLike.readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

export function appendInsight(rec, { fsLike = nodeFs, root = "." } = {}) {
  // Tag the source project (the dir name) so harvested insights carry their origin.
  const project = rec.project || nodePath.basename(nodePath.resolve(root));
  // Stamp the harness version at WRITE time — the only moment it is known for certain.
  const harnessVersion = rec.harnessVersion || readHarnessVersion(root, fsLike);
  // ...and the identity that survives a reinstall or a clone, which is what recurrence counts.
  const projectIdentity = rec.projectIdentity || resolveProjectIdentity(root, { fsLike }).identity;
  const base = makeInsight({ ...rec, project, projectIdentity, harnessVersion });
  const fingerprint = fingerprintInsight(base.category, base.observation);
  // Dedup at write time against active ∪ processed so resolved/duplicate insights don't re-surface.
  const activePath = nodePath.join(root, HARNESS_INSIGHTS);
  const processedPath = nodePath.join(root, HARNESS_INSIGHTS_PROCESSED);
  const seen = fingerprintsFromText(
    readTextSafe(fsLike, activePath) + "\n" + readTextSafe(fsLike, processedPath),
  );
  if (seen.has(fingerprint)) return { skipped: true, fingerprint };
  const entry = { ...base, fingerprint, eventId: rec.eventId || newEventId() };
  const dir = nodePath.join(root, TRACKING_DIR);
  fsLike.mkdirSync(dir, { recursive: true });
  fsLike.appendFileSync(activePath, JSON.stringify(entry) + "\n");
  return entry;
}

export const USAGE = `usage: harness-insights.mjs <${CATEGORIES.join("|")}> "<observation>" ["<suggestion>"] [info|minor|major]
       optional fields: --resolved yes|no --reproduced yes|no --fix "<working step>" --scope this-project|any-project
       --root <dir> targets another checkout (default: this repo's main checkout, not the cwd)
       --note-file <path> | --stdin reads the observation (and, after a line ---, the suggestion) from a file/stdin so $ amounts survive the shell`;

const readIf = (p) => (nodeFs.existsSync(p) ? nodeFs.readFileSync(p, "utf8") : "");
const NL = "\n";
const BLANK_LINE = "";

// A harvest records its verdicts as a `*.ids` fingerprint list dropped beside the logs it
// resets (the tracking dir), then feeds that same file to `--archive --ids`. While one names
// entries still sitting in the active queue, the reset was skipped and that is decidable —
// no heuristic. With no `.ids` present this is silent rather than guessing.
function recordedHarvestOverlap(activeText, root = ".") {
  const dir = nodePath.join(root, TRACKING_DIR);
  let names = [];
  try {
    names = nodeFs.readdirSync(dir).filter((n) => n.endsWith(".ids"));
  } catch {
    return [];
  }
  return names
    .map((n) => {
      const file = nodePath.join(dir, n);
      return [file, classifiedStillActive(activeText, readIf(file)).length];
    })
    .filter(([, stuck]) => stuck > 0);
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  // THE QUEUE BELONGS TO THE REPO, NOT TO THE CWD. Written cwd-relative, an insight logged while
  // the shell was parked in a linked worktree landed in that worktree's gitignored `var/` and was
  // destroyed with `git worktree remove` — 12 of 15 insights were lost that way in one session.
  // `harnessRoot()` resolves the MAIN checkout from anywhere inside it; `--root <dir>` overrides.
  const argv = process.argv.slice(2);
  const rootAt = argv.indexOf("--root");
  let cliRoot = null;
  if (rootAt !== -1) {
    cliRoot = argv[rootAt + 1];
    if (!cliRoot || cliRoot.startsWith("--")) {
      console.error("[insight] --root requires a directory");
      process.exit(2);
    }
    argv.splice(rootAt, 2);
  }
  const queueRoot = cliRoot ?? harnessRoot();
  const [cmd, ...rest] = noteArgvOrExit(argv);
  const activePath = nodePath.join(queueRoot, HARNESS_INSIGHTS);
  const archivePath = nodePath.join(queueRoot, HARNESS_INSIGHTS_PROCESSED);
  if (cmd === "--report") {
    const text = readIf(activePath);
    // Any harvest that recorded its verdicts (a *.ids list in the tracking dir) makes "classified
    // but never archived" decidable, with no false positives.
    const reminders = recordedHarvestOverlap(text, queueRoot).map(
      ([file, stuck]) =>
        `[insight] REMINDER: ${stuck} active insight(s) are already classified in ${file} — reset with: --archive --ids ${file}`,
    );
    const archiveText = readIf(archivePath);
    const lines = renderReport(text, archiveText, { categories: CATEGORIES, reminders });
    // What past harvests DECIDED, from the archive — the share of unchecked prose is a number.
    lines.push(BLANK_LINE, ...renderResolutionTally(archiveText));
    console.log(lines.join(NL));
  } else if (cmd === "--promotions") {
    // The harvest-side recurrence rule: one project cannot see another's queue, so this view only
    // means anything HERE, in a harness repo whose queue has had projects exported into it.
    console.log(renderPromotions(exportSource(readIf(activePath), readIf(archivePath))).join(NL));
  } else if (cmd === "--export") {
    const harnessRoot = rest[0];
    if (!harnessRoot) {
      console.error("usage: harness-insights.mjs --export <harness-repo-path>");
      process.exit(2);
    }
    // Source from active ∪ processed so a full harvest still works after a central-sync compaction.
    const local = exportSource(readIf(activePath), readIf(archivePath));
    const destPath = nodePath.join(harnessRoot, HARNESS_INSIGHTS);
    const { text, added } = mergeInsightLines(readIf(destPath), local);
    nodeFs.mkdirSync(nodePath.dirname(destPath), { recursive: true });
    nodeFs.writeFileSync(destPath, text);
    console.log(`[insight] exported ${added} new insight(s) -> ${destPath}`);
  } else if (cmd === "--archive") {
    // Reset: move PROCESSED insights into the deduped archive. --ids <file> restricts the move
    // to the fingerprints a harvest resolved (everything else stays active) — use it whenever
    // the queue still holds open work. An ANNOTATED ids file (`<sha1> <verdict> form= check=`,
    // insights-resolution.mjs) is validated first and its verdicts land on the archived rows;
    // a bare list archives as before. Run from the repo whose insights you're resetting.
    const idsAt = rest.indexOf("--ids");
    let r;
    if (idsAt !== -1) {
      const idsPath = rest[idsAt + 1];
      if (!idsPath || idsPath.startsWith("--")) {
        console.error("[insight] --ids requires a file of fingerprints (one sha1 per line)");
        process.exit(2);
      }
      const out = archiveWithIds(readIf(idsPath), readIf(activePath), readIf(archivePath), {
        exists: (p) => nodeFs.existsSync(nodePath.join(queueRoot, p)),
        harvest: nodePath.basename(idsPath),
      });
      if (out.problems.length) {
        for (const p of out.problems) console.error(`[insight] ${p}`);
        process.exit(2);
      }
      r = out.result;
    } else r = archiveLines(readIf(activePath), readIf(archivePath), {});
    if (rest.includes("--dry-run")) {
      console.log(
        `[insight] dry-run: would archive ${r.movedCount} (${r.addedCount} new), keep ${r.keptCount} active`,
      );
    } else {
      nodeFs.mkdirSync(nodePath.dirname(archivePath), { recursive: true });
      nodeFs.writeFileSync(archivePath, r.archiveText);
      nodeFs.writeFileSync(activePath, r.activeText);
      console.log(
        `[insight] archived ${r.movedCount} insight(s) (${r.addedCount} new) -> ${archivePath}; ${r.keptCount} kept active`,
      );
    }
  } else if (cmd && rest.length >= 1) {
    // makeInsight / the field schema / the flag parser all throw on bad input — correct for the
    // library, wrong as a CLI surface. One clean line (the messages name the accepted values), exit 1.
    let e;
    try {
      const { positional, fields } = parseInsightFlags(rest);
      const [observation, suggestion, severity] = positional;
      e = appendInsight(
        { category: cmd, observation, suggestion, severity, ...fields },
        { root: queueRoot },
      );
    } catch (err) {
      console.error(`[insight] ${err.message}`);
      process.exit(1);
    }
    console.log(`[insight] logged ${e.category}: ${e.observation}`);
  } else {
    console.error(USAGE);
    console.error(
      "       harness-insights.mjs --report | --promotions | --export <harness-repo-path> | --archive [--ids <file>] [--dry-run]",
    );
    process.exit(2);
  }
}
