// release-attest.mjs — the CLI surface of the release attestation recorder: argument shape, the
// refusals, and the two report formats. The attestation logic itself (artifact binding, the three
// recorders, the remedy table) is release-attest-core.mjs, split out for the 300-line house limit and
// RE-EXPORTED here, so importers and tests keep ONE import site.
//
// WHY IT EXISTS. Tier 3 and Layer D gate every closed/open/production store upload and the gate is
// fail-closed, yet the only documented way to write one of those records was to call an internal
// ES-module function by hand — `release-policy.mjs` literally said "record it:
// release-verify-record.mjs recordHumanAck(...)". A mandatory gate whose remedy nobody can execute is
// not a gate, it is a wall; and a hand-written `node -e` guessing at the record shape is exactly how
// an unverified claim gets written as verified.
//
// The argument surface is where "convenient" would become "dangerous", so it is deliberately narrow:
// every fact that CAN be derived from a file is derived, half-remembered flags that would let an
// operator TYPE evidence (`--artifact-hash`, `--screenshot-hash`, `--reference-trace-sha`) are
// rejected BY NAME with the reason rather than silently ignored, and nothing is defaulted — `--who`,
// `--verdict` and `--device-type` are typed or the command refuses, naming the legal set.
import "./lib/script-run.mjs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  attestHumanDevice,
  attestLayerD,
  attestTestLab,
  DEVICE_TYPES,
  identityOf,
  REMEDIES,
  statusFor,
  VERDICTS,
} from "./release-attest-core.mjs";
import { HARNESS_ROOT, TRACKS } from "./release-verify-record.mjs";

export * from "./release-attest-core.mjs";

function printStatus(s) {
  const p = s.verdict.policy;
  console.log(`artifact   ${s.abs}`);
  console.log(`hash       ${s.hash}`);
  console.log(`identity   ${identityOf(s.record)}`);
  console.log(`policy     upload/${s.track}: ${s.verdict.ok ? "[V] satisfied" : "[X] BLOCKED"}`);
  if (p?.tier3Source) console.log(`tier 3     ${p.tier3Source}${p.tier3Attestation ?? ""}`);
  for (const w of p?.warnings ?? []) console.log(`  WARNING  ${w}`);
  if (!s.verdict.ok) {
    for (const m of p?.missing ?? []) {
      console.log(`  [X] ${m.id} — ${m.label}: ${m.reason}`);
      const fix = REMEDIES[m.id] ?? m.hint;
      if (fix) console.log(`      fix: ${fix}`);
    }
    if (!p) console.log(`  [X] ${s.verdict.reason}`);
    if (s.verdict.exception) console.log(`  ${s.verdict.exception}`);
  }
  if (p?.satisfied?.length)
    console.log(
      `satisfied  ${p.satisfied.map((x) => x.id + (x.via ? ` (${x.via})` : "")).join(", ")}`,
    );
}

// ── CLI ──────────────────────────────────────────────────────────────────────

export const USAGE = [
  "usage: release-attest.mjs <command> --artifact <aab|apk> ...",
  "",
  "  human-device  --artifact <a> --who <name> --screenshot <png> [--fail] [--track <t>]",
  "                a PERSON launched this signed artifact on a real device and saw it render",
  "  test-lab      --artifact <a> --who <name> --run-ref <matrix> --device <model> [--device <m>...]",
  `                --device-type ${DEVICE_TYPES.join("|")} --logcat <path|uri> --screenshot <png> [--fail]`,
  "                a DEVICE FARM ran it on real hardware, with screenshots + logcat retained",
  `  layer-d       --artifact <a> --verdict ${VERDICTS.join("|")} --who <name> [--companion-page <url>] [--notes ...]`,
  "                a person compared this build against the APPROVED reference trace",
  `  status        --artifact <a> [--track ${TRACKS.join("|")}] [--json]`,
  "                what the release gate still wants for this artifact, and the command for each",
  "",
  "  the artifact hash and the screenshot hash are COMPUTED from the files — there is no",
  "  --artifact-hash / --screenshot-hash, and layer-d reads the trace digest from the frozen contract.",
  "  --project <dir>  operate on another harness root (default: this installation)",
].join("\n");

const COMMON = ["project", "track", "store", "json"];
const SPECS = {
  "human-device": ["artifact", "who", "screenshot", "fail", ...COMMON],
  "test-lab": [
    "artifact",
    "who",
    "screenshot",
    "run-ref",
    "device",
    "device-type",
    "logcat",
    "fail",
    ...COMMON,
  ],
  "layer-d": ["artifact", "who", "verdict", "companion-page", "notes", ...COMMON],
  status: ["artifact", ...COMMON],
};
const BOOLEANS = new Set(["fail", "json"]);
// Flags that LOOK like they should exist and must not: rejected by name, with the reason, so a
// half-remembered invocation fails loudly instead of silently dropping the binding it meant to set.
const REFUSED_FLAGS = {
  "artifact-hash":
    "the artifact hash is computed from --artifact on disk — an attestation cannot be aimed at a build this machine does not have",
  "screenshot-hash":
    "the screenshot hash is computed from --screenshot — a hash typed by hand is not evidence anyone can corroborate",
  "reference-trace-sha":
    "layer-d reads the approved trace digest from the frozen release contract — an approval that names its own trace approves nothing",
  ts: "the timestamp is the moment the attestation is recorded, not a value an operator supplies",
};

export function parseArgs(argv, allowed) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Error(`unexpected argument "${a}"`);
    const name = a.slice(2);
    if (REFUSED_FLAGS[name]) throw new Error(`--${name} does not exist: ${REFUSED_FLAGS[name]}`);
    if (!allowed.includes(name)) throw new Error(`unknown flag --${name}`);
    if (BOOLEANS.has(name)) {
      out[name] = [true];
      continue;
    }
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) throw new Error(`--${name}: missing value`);
    out[name] ??= [];
    out[name].push(next);
    i++;
  }
  return out;
}

// One shape for every write: WHAT was recorded, and WHICH build it covers — hash, package,
// versionCode and both paths — so "which build does this record cover" is never a guess.
function report(label, r, fields = []) {
  console.log(`[V] ${label} recorded → ${r.res.path} (entry #${r.res.index})`);
  const rows = [
    ["artifact", r.hash],
    ["build", identityOf(r.record)],
    ["file", r.abs],
    ...fields,
  ].filter(([, v]) => v);
  for (const [k, v] of rows) console.log(`    ${k.padEnd(10)} ${v}`);
  for (const w of r.warnings ?? []) console.log(`    ${"WARNING".padEnd(10)} ${w}`);
}

const entryPath = process.argv[1];
if (entryPath && import.meta.url === pathToFileURL(entryPath).href) {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  if (cmd === "--help" || cmd === "-h") {
    console.log(USAGE);
    process.exit(0);
  }
  if (!cmd) {
    console.error(USAGE);
    process.exit(2);
  }
  if (!SPECS[cmd]) {
    console.error(`[release-attest] unknown command "${cmd}"`);
    console.error(USAGE);
    process.exit(2);
  }
  let args;
  try {
    args = parseArgs(argv.slice(1), SPECS[cmd]);
  } catch (e) {
    console.error(`[release-attest] ${String(e?.message ?? e)}`);
    console.error(USAGE);
    process.exit(2);
  }
  const one = (n) => args[n]?.[0];
  const root = one("project") ? path.resolve(one("project")) : HARNESS_ROOT;
  const opts = { root };
  const ok = !args.fail;
  try {
    if (cmd === "human-device") {
      const r = attestHumanDevice(
        { artifact: one("artifact"), who: one("who"), screenshot: one("screenshot"), ok },
        opts,
      );
      report(`Tier 3 human-device attestation (${ok ? "ok" : "FAILED — recorded as not ok"})`, r, [
        ["who", r.res.entry.humanVerifiedOnDevice.who],
        ["screenshot", r.shot?.path],
      ]);
    } else if (cmd === "test-lab") {
      const devices = (args.device ?? []).flatMap((d) =>
        String(d)
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean),
      );
      const r = attestTestLab(
        {
          artifact: one("artifact"),
          who: one("who"),
          runRef: one("run-ref"),
          devices,
          deviceType: one("device-type"),
          logcatRef: one("logcat"),
          screenshot: one("screenshot"),
          ok,
        },
        opts,
      );
      report(`Tier 3 test-lab attestation (${ok ? "ok" : "FAILED — recorded as not ok"})`, r, [
        ["who", one("who")],
        ["run", one("run-ref")],
        ["devices", devices.length ? `${devices.join(", ")} [${one("device-type")}]` : null],
        ["logcat", one("logcat")],
        ["screenshot", r.shot?.path],
      ]);
      console.log(
        "    NOTE       a farm claim is OPERATOR-ATTESTED: only the screenshot was corroborated on disk; the run itself is not locally verifiable.",
      );
    } else if (cmd === "layer-d") {
      const r = attestLayerD(
        {
          artifact: one("artifact"),
          verdict: one("verdict"),
          who: one("who"),
          companionPage: one("companion-page"),
          notes: one("notes"),
        },
        opts,
      );
      report(`Layer-D verdict "${one("verdict")}"`, r, [
        ["who", one("who")],
        [
          "trace",
          r.contract?.referenceTraceSha ?? "(none — rejection recorded without a frozen contract)",
        ],
      ]);
    } else {
      const track = one("track") ?? "production";
      if (!TRACKS.includes(track))
        throw new Error(
          `--track: invalid value ${JSON.stringify(track)} — expected one of: ${TRACKS.join(", ")}`,
        );
      const s = statusFor(
        { artifact: one("artifact"), track, store: one("store") ?? "play" },
        opts,
      );
      if (args.json) console.log(JSON.stringify(s.verdict, null, 2));
      else printStatus(s);
      process.exit(s.verdict.ok ? 0 : 1);
    }
    // A write command that names a track reports what is STILL missing, so the operator learns it now
    // rather than at the blocked upload.
    const track = one("track");
    if (track && cmd !== "status") {
      if (!TRACKS.includes(track))
        throw new Error(
          `--track: invalid value ${JSON.stringify(track)} — expected one of: ${TRACKS.join(", ")}`,
        );
      console.log("");
      printStatus(
        statusFor({ artifact: one("artifact"), track, store: one("store") ?? "play" }, opts),
      );
    }
  } catch (e) {
    console.error(`[release-attest] ${String(e?.message ?? e)}`);
    process.exit(1);
  }
}
