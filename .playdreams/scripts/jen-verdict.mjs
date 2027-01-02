// jen-verdict — record Jen's verdict on a captured UI as the `art` section of feature-verify.json.
// The ONLY writer of that section; the turn-end art gate (hooks/art-verdict-gate.mjs) reads it.
//
//   node .playdreams/scripts/jen-verdict.mjs --verdict accepted|rejected --png <abs pngPath> \
//     [--scope still|cycle|scene] [--feature <id>] [--root <dir>] \
//     [--number "<name>=<value>@measured:<command>" | --number "<name>=<value>@eyeballed"]...
//
// NUMBERS (optional, repeatable). Every number Jen quotes in a verdict says how it was obtained:
// `measured` carries the command that produced it (jen-color-check, jen-value-map, ...); `eyeballed`
// is her estimate. A malformed spec, or `measured` with no command, is refused before anything is
// written. The record carries `numbers: [{ name, value, label, command? }]` only when given.
//
// SCOPE (optional). A still/master image, an animation cycle and a composed scene are separate review
// scopes: a pass on one never approves another (scopeSatisfies). The record carries `scope` only when
// given; an unscoped (legacy) record keeps its old meaning. The turn-end art gate judges the running
// game's capture, so it requires `scene` and refuses a `still` or `cycle` record.
//
// The PNG must be the one Jen actually judged AND the one the capture runner recorded: it is refused
// unless it equals the latest `capture.pngPath` in feature-verify.json (doctrine: always use the
// returned capture path), and refused if its bytes no longer match the capture's recorded
// pngSha256 (a swapped frame); a capture with no well-formed 64-hex pngSha256 is unverifiable.
// There is deliberately no override — re-run the capture instead. Only Jen may run this CLI
// (hooks/art-record-guard.mjs, PreToolUse).
// A missing / unreadable / non-PNG file, or no capture record at all, is UNVERIFIABLE (exit 2).
//
// The record: { verdict, pngPath, featureId, uiDigest, uiFiles, reviewer: "jen", at } stamped by
// stampFreshness with the same provenance path as capture (source revision + pngSha256). `uiDigest`
// is ui-digest.mjs's hash over the Jen-class files at verdict time, so any later UI edit makes the
// record stale. Exit (lib/verdict-outcome.mjs): 0 accepted + recorded; 1 verdict-no (rejected and
// recorded, or an accept the CTA check refuses) — also a usage error or a refused PNG, as before;
// 2 unverifiable; 4 tool-failed (the record could not be written, or the script crashed).
import "./lib/script-run.mjs";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import {
  HARNESS_ROOT,
  readFeatureId,
  stampFreshness,
  verifyPathFor,
  writeVerifyRecord,
} from "./feature-verify-record.mjs";
import { ctaMapCheck } from "./jen-cta-contrast.mjs";
import { attributionFields, liveAttribution } from "./lib/persona-rev.mjs";
import { parseNumber } from "./lib/verdict-numbers.mjs";
import { installCrashGuard, reportOutcome, withOutcome } from "./lib/verdict-outcome.mjs";
import { readJsonSafe } from "./paths.mjs";
import { uiDigest } from "./ui-digest.mjs";
import { report, unverifiable, verdict } from "./verdict.mjs";

const TOOL = "jen-verdict";
const VERDICTS = ["accepted", "rejected"];
export const SCOPES = ["still", "cycle", "scene"];
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const USAGE =
  'usage: jen-verdict.mjs --verdict accepted|rejected --png <abs pngPath> [--scope still|cycle|scene] [--feature <id>] [--root <dir>] [--number "<name>=<value>@measured:<command>|@eyeballed"]...';

/** Does a record of scope `recorded` satisfy a check that needs scope `required`? Scopes never stand
 * in for each other; an unscoped (legacy) record satisfies any check. */
export const scopeSatisfies = (recorded, required) =>
  recorded === undefined || recorded === null || recorded === required;

const fail = (reason) => verdict({ status: "fail", reason, unit: "verdict(s)" });
const samePath = (a, b) => {
  const n = (p) => path.resolve(String(p));
  return process.platform === "win32" ? n(a).toLowerCase() === n(b).toLowerCase() : n(a) === n(b);
};

function readPng(p) {
  try {
    if (!statSync(p).isFile()) return { error: `${p} is not a file` };
    const buf = readFileSync(p);
    if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_MAGIC))
      return { error: `${p} is not a PNG (bad signature)` };
    return { buf };
  } catch (e) {
    return { error: `cannot read ${p}: ${e.code ?? e.message}` };
  }
}

/** Decide + write. Returns a verdict object (never throws on bad input). */
export function recordJenVerdict({
  verdict: v,
  png,
  feature,
  scope,
  numbers,
  root = HARNESS_ROOT,
  now = () => new Date(),
}) {
  if (!VERDICTS.includes(v)) return fail(`--verdict must be accepted|rejected, got ${v ?? "none"}`);
  if (scope !== undefined && !SCOPES.includes(scope))
    return fail(`--scope must be ${SCOPES.join("|")}, got ${scope === true ? "none" : scope}`);
  const parsedNumbers = (numbers ?? []).map(parseNumber);
  const badNumber = parsedNumbers.find((n) => n.error);
  if (badNumber) return fail(badNumber.error);
  if (!png || png === true) return unverifiable(`no --png given — ${USAGE}`);
  const pngPath = path.resolve(String(png));
  const read = readPng(pngPath);
  if (read.error) return unverifiable(`the PNG Jen judged cannot be read: ${read.error}`);
  const capture = readJsonSafe(verifyPathFor(root), null)?.capture;
  if (!capture?.pngPath)
    return unverifiable(
      "no capture record in feature-verify.json — run the capture (run-capture.mjs | run-web-capture.mjs | unity-capture) and judge the pngPath it returns",
    );
  if (!samePath(capture.pngPath, pngPath))
    return fail(
      `--png ${pngPath} is not the latest capture (${capture.pngPath}) — Jen must judge the frame the capture runner recorded`,
    );
  const recordedSha = capture.provenance?.pngSha256;
  // A capture with no well-formed byte binding cannot prove this PNG is the frame it recorded.
  if (typeof recordedSha !== "string" || !/^[0-9a-f]{64}$/.test(recordedSha))
    return unverifiable(
      "the capture record carries no well-formed provenance.pngSha256 — the frame is not bound to its bytes; re-run the capture (it stamps the sha) and judge its pngPath",
    );
  if (createHash("sha256").update(read.buf).digest("hex") !== recordedSha)
    return fail(
      `the PNG bytes no longer match the capture record's pngSha256 (${recordedSha.slice(0, 12)}) — the frame was swapped; re-run the capture`,
    );
  const featureId = feature && feature !== true ? String(feature) : readFeatureId(root);
  if (!featureId) return unverifiable("no --feature given and the ledger has no active feature id");
  // A32: a screen Jen declared in cta-map.json is accepted only with a readable CTA (contrast vs its
  // backdrop, hierarchy vs the secondary) — measured on this exact capture. Rejections always record.
  const cta = v === "accepted" ? ctaMapCheck(root, pngPath) : null;
  if (cta?.status === "fail")
    return withOutcome(
      fail(`CTA contrast: ${cta.findings.join("; ")}`),
      "verdict-no",
      "cta-contrast",
    );
  if (cta?.status === "unverifiable")
    return unverifiable(`CTA contrast could not be measured: ${cta.findings.join("; ")}`);
  const digest = uiDigest(root, { trustCache: false }); // the verdict binds EXACT bytes, never the cache
  const record = stampFreshness(
    {
      verdict: v,
      ...(scope ? { scope } : {}),
      ...(parsedNumbers.length ? { numbers: parsedNumbers } : {}),
      pngPath,
      featureId,
      uiDigest: digest.uiDigest,
      uiFiles: digest.uiFiles,
      policy: digest.policy,
      reviewer: "jen",
      at: now().toISOString(),
      // Jen's working revision, read live from her projected marker (agent base/role-layer 10.2).
      ...attributionFields(liveAttribution("jen", { root })),
    },
    { featureId, root, pngPath, now },
  );
  const w = writeVerifyRecord("art", record, { root });
  if (!w.ok)
    return withOutcome(
      fail(`could not write the art record: ${w.error}`),
      "tool-failed",
      "write-failed",
    );
  const detail = `${digest.uiFiles} Jen-class file(s), uiDigest ${digest.uiDigest.slice(0, 12)}`;
  if (v === "rejected")
    return withOutcome(
      fail(`recorded Jen's REJECTED verdict for ${featureId} (${detail}) — fix and re-capture`),
      "verdict-no",
      "rejected",
    );
  return verdict({
    status: "pass",
    checked: 1,
    of: 1,
    unit: "verdict(s)",
    subject: featureId,
    detail: `accepted — ${detail}`,
  });
}

function parse(argv) {
  const get = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? (argv[i + 1] ?? true) : undefined;
  };
  return {
    verdict: get("verdict"),
    png: get("png"),
    scope: get("scope"),
    feature: get("feature"),
    root: get("root"),
    numbers: argv.flatMap((a, i) => (a === "--number" ? [argv[i + 1]] : [])),
  };
}

if (isEntrypoint(import.meta.url)) {
  installCrashGuard(TOOL);
  const a = parse(process.argv.slice(2));
  const root = a.root && a.root !== true ? path.resolve(a.root) : HARNESS_ROOT;
  process.exit(reportOutcome(report, TOOL, recordJenVerdict({ ...a, root })));
}
