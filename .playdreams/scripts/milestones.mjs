#!/usr/bin/env node
// milestones — the ONE writer of .playdreams/var/tracking/milestones.jsonl, the phase-boundary log
// that /game-status, /promote, vfx-readiness and the store-listing skill READ but nothing wrote (every
// reader described a hand-written JSON line). One typed line per boundary crossed:
//   node .playdreams/scripts/milestones.mjs log --phase <phase> [--note "…"] [--prototype <id>] [--again]
//   node .playdreams/scripts/milestones.mjs --list
//   (both take --root <dir>; default = the MAIN checkout, like harness-insights.mjs)
// `phase` is free text in kebab-case — KNOWN_PHASES lists the ones the pipeline itself names
// (the doctrine's prototype flow logs `first-playable`; /promote appends `promoted`); the ledger's
// stage/gate names are already stamped in scope-state.json with their own timing events, so they
// are NOT repeated here. The same phase (per prototype) twice appends nothing unless --again.
// Not a gate — a writer — but its refusals speak the verdict.mjs contract: a bad phase or usage
// is `fail` (exit 1) on stderr; a logged (or already-logged) boundary is `pass` on stdout.
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { pathToFileURL } from "node:url";
import { readHarnessVersion } from "./harness-insights.mjs";
import { harnessRoot } from "./lib/repo-root.mjs";
import { MILESTONES } from "./paths.mjs";
import { report, verdict } from "./verdict.mjs";

export const KNOWN_PHASES = ["first-playable", "promoted"];
const PHASE_RE = /^[a-z0-9][a-z0-9-]*$/;

export function makeMilestone({
  phase,
  note = "",
  prototypeId = "",
  harnessVersion = "",
  now = () => new Date().toISOString(),
} = {}) {
  const p = String(phase ?? "").trim();
  if (!p) throw new Error("phase is required");
  if (!PHASE_RE.test(p))
    throw new Error(
      `phase must be kebab-case (a-z, 0-9, -): "${p}". The pipeline names: ${KNOWN_PHASES.join(", ")}`,
    );
  const rec = { ts: now(), phase: p };
  if (String(note).trim()) rec.note = String(note).trim();
  if (String(prototypeId).trim()) rec.prototypeId = String(prototypeId).trim();
  rec.harnessVersion = harnessVersion;
  return rec;
}

/** Valid rows (JSON with a `phase`), file order. Junk lines are skipped, never fatal. */
export function parseMilestones(text) {
  const out = [];
  for (const line of String(text ?? "").split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (r && typeof r.phase === "string") out.push(r);
    } catch {
      /* not a milestone */
    }
  }
  return out;
}

const sameBoundary = (a, b) =>
  a.phase === b.phase && (a.prototypeId ?? "") === (b.prototypeId ?? "");

/** Append one line under `root`. `{skipped, reason}` when this boundary is already logged. */
export function appendMilestone(record, { root = ".", fsLike = nodeFs, again = false } = {}) {
  const file = nodePath.join(root, MILESTONES);
  const existing = fsLike.existsSync(file)
    ? parseMilestones(fsLike.readFileSync(file, "utf8"))
    : [];
  const prior = existing.find((r) => sameBoundary(r, record));
  if (prior && !again)
    return {
      skipped: true,
      reason: `${record.phase}${record.prototypeId ? ` [${record.prototypeId}]` : ""} already logged at ${prior.ts} — pass --again to log it a second time`,
    };
  fsLike.mkdirSync(nodePath.dirname(file), { recursive: true });
  fsLike.appendFileSync(file, `${JSON.stringify(record)}\n`);
  return { path: file, record };
}

/** `--list` lines: `<date> <phase> [prototypeId] — note`. */
export function renderMilestones(text) {
  const rows = parseMilestones(text);
  if (!rows.length) return ["(no milestones logged)"];
  return rows.map((r) => {
    let line = `${String(r.ts).slice(0, 10)} ${r.phase}`;
    if (r.prototypeId) line += ` [${r.prototypeId}]`;
    if (r.note) line += ` — ${r.note}`;
    return line;
  });
}

const USAGE =
  'usage: milestones.mjs log --phase <kebab-case> [--note "…"] [--prototype <id>] [--again] [--root <dir>]\n' +
  `       milestones.mjs --list [--root <dir>]\n  phases the pipeline names: ${KNOWN_PHASES.join(", ")}`;

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const fail = (reason) => process.exit(report("milestones", verdict({ status: "fail", reason })));
  const take = (flag) => {
    const at = argv.indexOf(flag);
    if (at === -1) return undefined;
    const v = argv[at + 1];
    if (v === undefined || v.startsWith("--")) fail(`${flag} requires a value`);
    argv.splice(at, 2);
    return v;
  };
  const root = take("--root") ?? harnessRoot();
  if (argv.includes("--list")) {
    const file = nodePath.join(root, MILESTONES);
    const text = nodeFs.existsSync(file) ? nodeFs.readFileSync(file, "utf8") : "";
    console.log(renderMilestones(text).join("\n"));
    process.exit(0);
  }
  if (argv[0] !== "log") fail(USAGE);
  const phase = take("--phase");
  if (!phase) fail(`log requires --phase <kebab-case>\n${USAGE}`);
  const note = take("--note") ?? "";
  const prototypeId = take("--prototype") ?? "";
  const again = argv.includes("--again");
  let record;
  try {
    record = makeMilestone({ phase, note, prototypeId, harnessVersion: readHarnessVersion(root) });
  } catch (err) {
    fail(err.message);
  }
  const r = appendMilestone(record, { root, again });
  const detail = r.skipped ? r.reason : `logged ${record.phase} -> ${r.path}`;
  const v = verdict({ status: "pass", checked: 1, of: 1, unit: "milestone(s)", detail });
  process.exit(report("milestones", v));
}
