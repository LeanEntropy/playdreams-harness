#!/usr/bin/env node
// feature-reference — integrated-screen references: propose candidates, approve one (owner), and
// record approved assets. Layout + verifier: lib/feature-reference-core.mjs.
//
//   propose --feature <ID> --scenario <s>… [--width <px>] [--root <dir>]
//       captures each scenario as a fixed-fps burst (lib/feature-burst.mjs), downscales the frames
//       (default 180 px wide) into docs/features/<ID>/reference/candidate-<n>/<s>/ with events.json and
//       a sha256 manifest, and writes candidate-<n>/review.html (candidate beside the approved
//       reference) — the orchestrator publishes that page to the owner. It then appends a
//       `reference-proposed` event (candidate, per-scenario manifest digests, page path + sha256):
//       the frozen subject any approval binds to.
//   approve --feature <ID> --candidate <n> (--source <seq|feedback id> | --source-quote @-|<words>)
//       requires the candidate's current digests to equal its reference-proposed event, and a source
//       that is owner feedback on THIS feature recorded after that proposal (or an owner prompt typed
//       after it) — never another approval event. Appends `reference-approved` {proposalSeq, …},
//       promotes candidate-<n> to reference/approved/ (re-verified after the move) and writes
//       reference.integrated { id, commit, approvalEvent, scenarios } through the contract store.
//   approve-asset --feature <ID> --path <file> (--source … | --source-quote …)
//       records `asset-approved` with the file's sha256 and the contract's reference.assets entry —
//       separate from the integrated reference. The file must lie inside the project root; the source
//       must be owner feedback on this feature or an owner prompt.
// EXIT (verdict.mjs): 0 done · 1 refused / usage · 2 unverifiable (capture failed, lock busy) · 3 no contract.
import "./lib/script-run.mjs";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import { ownerSource, parseFlags, usage } from "./feature-events.mjs";
import { resolveGameRoot } from "./game-dir.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { loadEnvInto } from "./lib/env-layers.mjs";
import { burstLabel, captureScenarioBurst } from "./lib/feature-burst.mjs";
import { loadScenario } from "./lib/feature-checks-core.mjs";
import { assertFeatureId } from "./lib/feature-contract-core.mjs";
import { readContract, writeContract } from "./lib/feature-contract-store.mjs";
import { appendEvents, eventsRoot, isOwnerFeedback } from "./lib/feature-events-store.mjs";
import { approve } from "./lib/feature-reference-approve.mjs";
import * as R from "./lib/feature-reference-core.mjs";
import { reviewPage } from "./lib/feature-reference-page.mjs";
import { scenarioRel } from "./lib/feature-scenario.mjs";
import { harnessRoot } from "./lib/repo-root.mjs";
import { decodePng, encodePng } from "./png-codec.mjs";
import { runCapture } from "./run-capture.mjs";
import { downscale } from "./sequence-verdict.mjs";
import { EXIT } from "./verdict.mjs";

const FLAGS = [
  "root",
  "feature",
  "scenario",
  "width",
  "candidate",
  "source",
  "source-quote",
  "path",
];
const fail = (code, msg) => Object.assign(new Error(msg), { code });

function headCommit(root) {
  try {
    return String(
      execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: root,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }),
    ).trim();
  } catch {
    return null;
  }
}

const nextCandidate = (root, feature) => {
  let names = [];
  try {
    names = readdirSync(join(root, R.referenceRel(feature)));
  } catch {}
  return 1 + names.reduce((m, n) => Math.max(m, Number(/^candidate-(\d+)$/.exec(n)?.[1] ?? 0)), 0);
};

async function propose(root, flags, inject) {
  const feature = flags.feature;
  const names = String(flags.scenario ?? "")
    .split(",")
    .filter(Boolean);
  if (!names.length) throw usage("propose needs --scenario <name>…");
  const width = flags.width ? Number(flags.width) : 180;
  if (!Number.isInteger(width) || width < 16 || width > 1024)
    throw usage("--width must be 16..1024");
  const specs = names.map((name) => {
    const s = loadScenario(root, feature, { target: scenarioRel(feature, name), kind: "scenario" });
    if (s.error) throw usage(s.error);
    return s;
  });
  if (!inject.godotBin) loadEnvInto(root);
  const projectDir = inject.projectDir ?? resolveGameRoot(root);
  const n = nextCandidate(root, feature);
  const dir = join(root, R.candidateRel(feature, n));
  const shas = {};
  for (const { spec, name } of specs) {
    const cap = await captureScenarioBurst({
      projectDir,
      spec,
      label: burstLabel("ref", feature, name),
      godotBin: inject.godotBin ?? process.env.GODOT_BIN ?? "godot",
      runCaptureFn: inject.runCaptureFn ?? runCapture,
      ...(inject.userDirFn ? { userDirFn: inject.userDirFn } : {}),
    });
    if (!cap.ok) throw fail("UNVERIFIABLE", `scenario ${name}: ${cap.reason}`);
    const sd = join(dir, name);
    mkdirSync(sd, { recursive: true });
    const frames = cap.burst.frames.map((f, i) => {
      const png = `f${String(i).padStart(3, "0")}.png`;
      writeFileSync(join(sd, png), encodePng(downscale(decodePng(readFileSync(f.path)), width)));
      return { png, frame: f.frame, tMs: f.tMs };
    });
    writeFileSync(
      join(sd, "events.json"),
      `${JSON.stringify({ fixedFps: cap.burst.fixedFps, frames, events: cap.burst.events }, null, 2)}\n`,
    );
    const text = R.manifestText(R.buildManifest(sd));
    writeFileSync(join(sd, "manifest.json"), text);
    shas[name] = R.sha256(text);
  }
  const meta = {
    feature,
    n,
    commit: headCommit(root),
    at: new Date().toISOString(),
    scenarios: shas,
  };
  writeFileSync(join(dir, "candidate.json"), `${JSON.stringify(meta, null, 2)}\n`);
  const page = reviewPage(root, feature, n, names);
  // The proposal is the subject an approval binds to: the per-scenario manifest digests the owner is
  // shown, frozen in the append-only store (the candidate dir itself stays writable).
  const [prop] = appendEvents(eventsRoot(root), [
    {
      kind: "reference-proposed",
      feature,
      candidate: n,
      scenarios: shas,
      commit: meta.commit,
      page: relative(root, page).replaceAll("\\", "/"),
      pageSha256: R.sha256(readFileSync(page)),
    },
  ]);
  return `candidate ${n} proposed (event seq ${prop.seq}); the owner approves it with a line that is exactly "${R.approvalToken(feature, n)}"
${relative(root, dir)} (${names.join(", ")})\nreview page (publish it to the owner): ${page}`;
}

// An asset approval rests on the owner's own words about THIS feature, never on another approval.
function assetSource(root, existing, flags, readStdin, feature) {
  const src = ownerSource(root, existing, flags, readStdin, "approve-asset");
  if (src.sourcePrompt) return src;
  const e = existing.find((x) => x.seq === src.sourceSeq);
  if (!isOwnerFeedback(e) || e.feature !== feature)
    throw usage(
      `--source ${flags.source}: must be owner feedback on ${feature} (or --source-quote)`,
    );
  return src;
}

function approveAsset(root, flags, readStdin) {
  const p = flags.path;
  if (!p) throw usage("approve-asset needs --path <file>");
  const abs = resolve(root, p);
  let real;
  try {
    real = realpathSync(abs);
  } catch {
    throw usage(`--path ${p} does not exist`);
  }
  const base = realpathSync(root);
  if (!(real === base || real.startsWith(base + sep)) || !statSync(real).isFile())
    throw usage(`--path ${p} must be a file inside the project root`);
  const rel = relative(base, real).replaceAll("\\", "/");
  const sha = R.sha256(readFileSync(real));
  const [row] = appendEvents(eventsRoot(root), (existing) => [
    {
      kind: "asset-approved",
      feature: flags.feature,
      asset: rel,
      sha256: sha,
      ...assetSource(root, existing, flags, readStdin, flags.feature),
      note: null,
    },
  ]);
  writeContract(root, flags.feature, (c) =>
    R.upsertAsset(c, { path: rel, sha256: sha, approvalEvent: row.seq }),
  );
  return `asset ${rel} approved (sha256 ${sha.slice(0, 12)}, event seq ${row.seq})`;
}

/** Run once. Returns { code, out, err }; never exits. */
export async function run(
  argv,
  { cwd = process.cwd(), readStdin = () => readFileSync(0, "utf8"), inject = {} } = {},
) {
  try {
    const { cmd, flags } = parseFlags(argv, FLAGS, [], ["scenario"]);
    if (!["propose", "approve", "approve-asset"].includes(cmd))
      throw usage("usage: feature-reference.mjs propose|approve|approve-asset --feature <ID> …");
    assertFeatureId(flags.feature);
    const root = harnessRoot(flags.root ?? cwd);
    if (!readContract(root, flags.feature))
      return {
        code: EXIT.absent,
        out: "",
        err: `feature-reference: no contract for ${flags.feature}`,
      };
    const out =
      cmd === "propose"
        ? await propose(root, flags, inject)
        : cmd === "approve"
          ? approve(root, flags, readStdin)
          : approveAsset(root, flags, readStdin);
    return { code: EXIT.pass, out, err: "" };
  } catch (e) {
    const unv =
      e.code === "UNVERIFIABLE" || e.code === "LOCK_BUSY" || e.code === "LOCK_UNVERIFIABLE";
    return {
      code: unv ? EXIT.unverifiable : EXIT.fail,
      out: "",
      err: `feature-reference: ${e.message}`,
    };
  }
}

if (isEntrypoint(import.meta.url)) {
  const r = await run(process.argv.slice(2));
  if (r.out) process.stdout.write(`${r.out}\n`);
  if (r.err) process.stderr.write(`${r.err}\n`);
  process.exitCode = r.code;
}
