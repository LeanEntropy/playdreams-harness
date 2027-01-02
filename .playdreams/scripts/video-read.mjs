#!/usr/bin/env node
// video-read — the `/read-video` composer's command surface. Eight subcommands, whose synopsis is
// `USAGE` in `video-read-argv.mjs` and is printed by `--help`: the module that owns which flags
// exist owns the text that describes them, so the two cannot drift apart.
//
// The flag NAMES, for the scripts index — which subcommand takes which is `FLAGS`/`BOOLEANS` there,
// and `--help` is the synopsis: --video --fps --width --spans --clip-id --what --resolution
// --aspect --capture-device --build-type --max-duration --max-frames --root --dir --select --force
// --write --plan --verify --work --frames --all
//
// Only init/validate/clean keep their bodies here; every other subcommand lives in its own module
// (-steps, -absence, -handoff*, -check-plan, -templates) because this file is at the 300-line rule.
//
// EXIT CODES are `verdict.mjs`'s: 0 pass, 1 fail, 2 unverifiable, 3 absent — and a usage, identifier,
// containment or cap refusal is a `fail`: the tool refused, it did not fail to look. The verdict
// assembly lives in `video-read-validate.mjs`, the refusals in `video-read-primitives.mjs`, and the
// record's own shape and rules in `video-read-record.mjs`.
import "./lib/script-run.mjs";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { listExtractions } from "./footage-sweep.mjs";
import { EXTRACTIONS_REGISTRY, HARNESS_ROOT, VIDEO_READS_DIR, videoReadDir } from "./paths.mjs";
import { ENFORCING_SCHEMA } from "./reference-measurements.mjs";
import { SCHEMA_VERSION as SPANS_SCHEMA } from "./reference-spans.mjs";
import { absent, EXIT, report, verdict } from "./verdict.mjs";
import { absenceCmd } from "./video-read-absence.mjs";
import { listArg, need, parseArgv, USAGE } from "./video-read-argv.mjs";
import { checkPlanCmd } from "./video-read-check-plan.mjs";
import { handoffCmd } from "./video-read-handoff-verdict.mjs";
import {
  acquireReadLock,
  basisFor,
  cleanWork,
  containedPath,
  deriveClipId,
  fileBytes,
  idProblems,
  installCancelHandlers,
  refuse,
  releaseReadLock,
  rmContained,
  sha256File,
  VideoReadError,
} from "./video-read-primitives.mjs";
import {
  BUILD_TYPES,
  CAPS,
  capProblems,
  capsUnchecked,
  loadRecord,
  newRecord,
  parseRateArg,
  parseSpansArg,
  projectedFrames,
  saveRecord,
} from "./video-read-record.mjs";
import { runSteps } from "./video-read-steps.mjs";
import { templateCmd } from "./video-read-templates.mjs";
import { validateRead } from "./video-read-validate.mjs";

const TOOL = "video-read";
const say = (l) => console.log(`[${TOOL}] ${l}`);
const warn = (l) => console.error(`[${TOOL}] [!] ${l}`);
const abs = (unit, reason) => ({ code: EXIT.absent, v: absent(reason, { unit }) });
const bad = (unit, detail) => ({ code: EXIT.fail, v: verdict({ status: "fail", unit, detail }) });

// ── init ─────────────────────────────────────────────────────────────────────
function init(argv) {
  const a = parseArgv("init", argv);
  const root = path.resolve(a.root ?? HARNESS_ROOT);
  const video = path.resolve(need(a, "video", "init"));
  if (!existsSync(video)) return abs("video file(s)", `--video ${video} does not exist`);

  // REQUIRED on purpose (D7): a caller that picks the basis itself invents what the citation traces.
  const basis = {
    fps: parseRateArg(need(a, "fps", "init"), "fps"),
    width: parseRateArg(need(a, "width", "init"), "width"),
    ...parseSpansArg(need(a, "spans", "init")),
  };

  const clipId = a["clip-id"] ?? deriveClipId(video);
  // Never silently repaired: the id lands in every frame filename.
  if (!clipId) refuse(`"${path.basename(video)}" kebab-cases to no legal clip id — pass --clip-id`);
  const idBad = idProblems(clipId, "--clip-id");
  if (idBad.length) refuse(idBad.join(" | "));

  const readRoot = path.join(root, videoReadDir(clipId));
  mkdirSync(readRoot, { recursive: true });
  const lock = acquireReadLock(readRoot);
  const uninstall = installCancelHandlers(lock);
  try {
    const source = {
      path: video,
      sha256: sha256File(video),
      bytes: fileBytes(video),
      resolution: a.resolution ?? null,
      aspect: a.aspect ?? null,
      captureDevice: a["capture-device"] ?? null,
      buildType: a["build-type"] ?? null,
      exclusions: [],
    };
    if (source.buildType !== null && !BUILD_TYPES.includes(source.buildType))
      refuse(`--build-type must be one of ${BUILD_TYPES.join(" | ")}`);

    // COLLISION: the same id over DIFFERENT bytes is refused; over the SAME bytes it is a re-read.
    const prior = loadRecord(readRoot);
    if (prior?.source?.sha256 && prior.source.sha256 !== source.sha256)
      refuse(
        `clip id "${clipId}" already names DIFFERENT footage — read.json records sha256 ${prior.source.sha256.slice(0, 12)}, this video hashes ${source.sha256.slice(0, 12)}. Pick another --clip-id; two reads must never share a frame namespace.`,
      );

    const fps = typeof basis.fps === "number" ? basis.fps : null;
    const caps = {
      maxDurationS: Number(a["max-duration"] ?? CAPS.maxDurationS),
      maxBytes: CAPS.maxBytes,
      maxFrames: Number(a["max-frames"] ?? CAPS.maxFrames),
      durationS: prior?.caps?.durationS ?? null,
      projectedFrames: projectedFrames(basis.spans, fps),
    };
    const overCap = capProblems(
      { bytes: source.bytes, durationS: caps.durationS, spans: basis.spans, fps },
      caps,
    );
    if (overCap.length) refuse(overCap.join(" | "));

    // `resolveFrame` probes the reference corpus's sweeps unconditionally (read-only, so containment
    // holds), so a colliding id could answer a citation with another game's frames. S1's resolver
    // already refuses a `pass` from a root outside the read; this only says it earlier.
    const refClips = Object.values(listExtractions(path.join(root, EXTRACTIONS_REGISTRY)));
    if (refClips.some((m) => m?.clipId === clipId))
      warn(
        `clip id "${clipId}" is ALSO a reference-lane clip on this box — a distinct id is cheaper than the ambiguity.`,
      );

    // EMPTY LEDGERS, never seeded from a template: the measurement TEMPLATE is deliberately invalid
    // in the fields that must be filled, and the span one is a fully-formed example span from
    // ANOTHER GAME's corpus. Created only when absent — a re-read must never wipe an authored ledger.
    seed(readRoot, "spans.json", { schemaVersion: SPANS_SCHEMA, spans: [] });
    seed(readRoot, "measurements.json", { schemaVersion: ENFORCING_SCHEMA, measurements: [] });
    mkdirSync(containedPath(readRoot, "frames"), { recursive: true });

    const dir = path.relative(root, readRoot).split(path.sep).join("/");
    const rec = prior ?? newRecord({ clipId, dir, source, basis, what: a.what ?? null, caps });
    const rebased = prior && JSON.stringify(prior.basis) !== JSON.stringify(basis);
    Object.assign(rec, {
      source: { ...source, exclusions: prior?.source?.exclusions ?? [] },
      basis,
      caps,
      what: a.what ?? prior?.what ?? null,
    });
    if (rebased) {
      warn(
        "the declared basis CHANGED — every completed step and both grids were produced under the old one and are reset. Re-run the steps.",
      );
      Object.assign(rec, {
        steps: {},
        grids: { sweep: null, layout: null, layoutNative: null },
        frameDigests: null,
      });
    }
    saveRecord(readRoot, rec);
    cleanWork(readRoot); // --work is always safe and always regenerable; it runs at the end of init

    say(
      `[V] read "${clipId}" initialized at ${readRoot}  (basis-hash ${basisFor(readRoot).short})`,
    );
    const un = capsUnchecked({ durationS: caps.durationS, spans: basis.spans, fps });
    const proj = caps.projectedFrames
      ? `${caps.projectedFrames} frames`
      : `pending ${un.length} cap(s)`;
    say(`    basis: fps=${basis.fps} width=${basis.width} spans=${basis.raw} — ${proj}`);
    say('    ledgers are EMPTY: validate reads "unverifiable" until something is measured.');
    return { code: EXIT.pass, v: null };
  } finally {
    uninstall();
    releaseReadLock(lock);
  }
}

function seed(readRoot, name, doc) {
  const file = containedPath(readRoot, name);
  if (!existsSync(file)) writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`);
}

// ── validate ─────────────────────────────────────────────────────────────────
function validate(argv) {
  const a = parseArgv("validate", argv);
  const { v, printed } = validateRead(path.resolve(need(a, "dir", "validate")));
  for (const n of printed) console.error(`[${TOOL}] ${n}`);
  return { code: EXIT[v.status], v };
}

// ── run (S3) ─────────────────────────────────────────────────────────────────
// The steps, in the ONE order that makes the refusal mean anything: sweep, spans, camera, then the
// span-set consult. A classification produced after the measurements it should have gated is worse
// than none — it looks like a check and acts on nothing.
//
// The lock is held for the whole run and the record is saved in the `finally`, so a step that
// refuses still leaves the steps that completed recorded. Cancellation releases the lock, leaves
// the partial output in `.staging/` and exits 130 — no orphaned lock, no published partial.
function runRead(argv) {
  const a = parseArgv("run", argv);
  const readRoot = path.resolve(need(a, "dir", "run"));
  const rec = loadRecord(readRoot);
  if (!rec)
    return abs("read record(s)", `${readRoot} holds no read.json — run "init" before "run"`);
  const lock = acquireReadLock(readRoot);
  const uninstall = installCancelHandlers(lock);
  try {
    const { printed } = runSteps(readRoot, rec, {
      selectedIds: listArg(a.select),
      force: !!a.force,
    });
    saveRecord(readRoot, rec); // published BEFORE the hash is read, or the hash is of the old record
    for (const l of printed) say(l);
    say(`[V] steps complete — basis-hash ${basisFor(readRoot).short}. Run "validate" next.`);
    return { code: EXIT.pass, v: null };
  } finally {
    saveRecord(readRoot, rec);
    uninstall();
    releaseReadLock(lock);
  }
}

// ── clean ────────────────────────────────────────────────────────────────────
// Nothing auto-deletes a record and there is NO time-based retention: a read is a durable artifact,
// and expiring one silently would delete the basis of a citation somebody is still holding.
function clean(argv) {
  const a = parseArgv("clean", argv);
  const readRoot = path.resolve(need(a, "dir", "clean"));
  // What makes "clean must not delete outside the read root" measured: the directory itself has to
  // resolve under this project's video-reads tree.
  containedPath(path.join(path.resolve(a.root ?? HARNESS_ROOT), VIDEO_READS_DIR), readRoot);
  if (!existsSync(readRoot)) return abs("read director(ies)", `${readRoot} does not exist`);
  if (!a.work && !a.frames && !a.all)
    refuse(
      "clean needs one of --work (regenerable scratch), --frames (the PNGs; the records stay), or --all (the whole read)",
    );

  const parts = a.all
    ? [rmContained(path.dirname(readRoot), [path.basename(readRoot)])]
    : [a.work ? cleanWork(readRoot) : [], a.frames ? rmContained(readRoot, ["frames"]) : []];
  const removed = parts.flat();
  say(
    `[V] removed ${removed.length} path(s): ${removed.map((r) => path.basename(r)).join(", ") || "(nothing to remove)"}`,
  );
  if (a.frames && !a.all)
    say(
      '    the records stay — validate now grades the sweep "regenerable" and prints its restore command.',
    );
  return { code: EXIT.pass, v: null };
}

// ── entry ────────────────────────────────────────────────────────────────────
const COMMANDS = {
  init,
  validate,
  clean,
  template: templateCmd,
  run: runRead,
  absence: absenceCmd,
  handoff: handoffCmd,
  "check-plan": checkPlanCmd,
};

const HELP = new Set(["--help", "-h", "help"]);

export function main(argv) {
  const cmd = argv[0];
  // Printed and exit 0, never routed through the unknown-subcommand refusal: a tool whose help flag
  // answers "wants one of …" has taught its first-time user that it is broken.
  if (HELP.has(cmd)) {
    console.log(USAGE);
    return { code: EXIT.pass, v: null };
  }
  if (!COMMANDS[cmd])
    return bad(
      "subcommand(s)",
      `wants one of ${Object.keys(COMMANDS).join(" | ")} (or --help), got ${JSON.stringify(cmd ?? null)}`,
    );
  try {
    return COMMANDS[cmd](argv.slice(1));
  } catch (e) {
    // Every refusal here is a VideoReadError or a plain Error from an imported validator
    // (`resolveSpans`, `readAbsenceList`). A TypeError is a BUG, never a tidy exit code.
    if (e instanceof VideoReadError || e?.constructor === Error)
      return bad("refusal(s)", e.message);
    throw e;
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const { code, v } = main(process.argv.slice(2));
  process.exit(v ? report(TOOL, v) : code);
}
