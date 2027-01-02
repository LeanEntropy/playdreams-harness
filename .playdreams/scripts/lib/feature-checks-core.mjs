// feature-checks-core — run a feature contract's executable checks against ONE game directory.
// `root` is where the contract, scenario specs and approved reference are read (the main checkout);
// `projectDir` is the Godot project that runs (the game dir, or a prove-fails temp worktree's).
//
//   gut      -> run-smoke's GUT runner on the target file (run-smoke.mjs runSmoke, collection strict);
//   scenario -> one fixed-fps burst of the scenario -> sequence-verdict against the approved reference;
//   timing   -> the scenario COLD (private user://, no fixed fps, no settle frames) and again with an
//               injected hitch; event order + minimum visible duration per stage, never pixels.
// Every result is pass | fail | unverifiable (+ reason). Non-Godot engines answer `unsupported`,
// which counts as unverifiable: there is no runner for them yet.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decodePng } from "../png-codec.mjs";
import { sequenceVerdict } from "../sequence-verdict.mjs";
import { burstLabel, captureScenarioBurst, timingVerdict } from "./feature-burst.mjs";
import {
  approvedRel,
  scenarioDirProblems,
  sha256,
  verifyIntegratedReference,
} from "./feature-reference-core.mjs";
import { DEFAULT_HITCH, scenarioNameOf, validateScenario } from "./feature-scenario.mjs";
import { createIsolatedUserDir } from "./isolated-user-dir.mjs";

const res = (ch, status, reason, detail = {}) => {
  const r = {
    check: ch.id,
    kind: ch.kind,
    required: ch.required !== false,
    status,
    reason,
    detail,
  };
  r.digest = sha256(JSON.stringify({ check: r.check, kind: r.kind, status, reason, detail }));
  return r;
};

/** Read + validate the scenario a check targets. Returns { spec, name } or { error }. */
export function loadScenario(root, feature, ch) {
  const name = scenarioNameOf(feature, ch.target);
  if (!name)
    return { error: `target ${ch.target} is not docs/features/${feature}/scenarios/<name>.json` };
  let spec;
  try {
    spec = JSON.parse(readFileSync(join(root, ch.target), "utf8"));
  } catch (e) {
    return { error: `cannot read scenario ${ch.target}: ${e.message}` };
  }
  const v = validateScenario(spec, { kind: ch.kind });
  if (v.errors.length) return { error: `scenario ${name} is invalid: ${v.errors.join("; ")}` };
  return { spec, name };
}

/** A captured burst record -> the decoded shape sequence-verdict takes. */
export function decodeBurst(b, read = readFileSync) {
  return { ...b, frames: b.frames.map((f) => ({ ...f, image: decodePng(read(f.path)) })) };
}

/** A stored reference scenario dir -> decoded burst (png names resolved inside the dir only). */
export function loadReferenceBurst(dir, read = readFileSync) {
  const j = JSON.parse(read(join(dir, "events.json"), "utf8"));
  const frames = (j.frames ?? []).map((f) => {
    if (!/^[A-Za-z0-9._-]+\.png$/.test(String(f.png))) throw new Error(`bad frame name ${f.png}`);
    return { image: decodePng(read(join(dir, f.png))), frame: f.frame ?? null, tMs: f.tMs ?? null };
  });
  return { fixedFps: j.fixedFps ?? null, frames, events: j.events ?? [] };
}

async function runScenario(ch, ctx) {
  const s = loadScenario(ctx.root, ctx.feature, ch);
  if (s.error) return res(ch, "unverifiable", s.error);
  const want = ctx.contract.reference?.integrated?.scenarios?.[s.name];
  if (!want)
    return res(
      ch,
      "unverifiable",
      `no approved reference for scenario ${s.name} — propose one (feature-reference.mjs propose) and get it approved`,
    );
  if (ctx.reference.status !== "pass")
    return res(
      ch,
      "unverifiable",
      `the integrated reference does not verify: ${ctx.reference.problems.join("; ")}`,
    );
  const dir = join(ctx.root, approvedRel(ctx.feature), s.name);
  const tampered = scenarioDirProblems(dir, want);
  if (tampered.length)
    return res(ch, "unverifiable", `reference ${s.name}: ${tampered.join("; ")}`);
  const cap = await ctx.capture({ spec: s.spec, label: burstLabel(ch.id, s.name) });
  if (!cap.ok) return res(ch, "unverifiable", cap.reason);
  const v = sequenceVerdict(decodeBurst(cap.burst), loadReferenceBurst(dir), s.spec);
  return res(
    ch,
    v.status,
    v.verdict.reason ?? `${v.verdict.checked} of ${v.verdict.of} frames match`,
    {
      scenario: s.name,
      offsetMs: v.offsetMs ?? null,
      events: v.events ?? [],
      worst: (v.worst ?? []).map(({ ref, cand, diffFraction, meanDelta }) => ({
        ref,
        cand,
        diffFraction,
        meanDelta,
      })),
      reasons: v.reasons,
    },
  );
}

async function runTiming(ch, ctx) {
  const s = loadScenario(ctx.root, ctx.feature, ch);
  if (s.error) return res(ch, "unverifiable", s.error);
  const runs = [];
  for (const hitch of [null, s.spec.hitch ?? DEFAULT_HITCH]) {
    const cap = await ctx.capture({
      spec: s.spec,
      label: burstLabel(ch.id, hitch ? "hitch" : "cold"),
      timing: true,
      hitch,
    });
    if (!cap.ok) return res(ch, "unverifiable", `${hitch ? "hitch" : "cold"} run: ${cap.reason}`);
    runs.push({ run: hitch ? "hitch" : "cold", hitch, ...timingVerdict(cap.burst, s.spec) });
  }
  const bad = runs.filter((r) => r.status === "fail");
  return res(
    ch,
    bad.length ? "fail" : "pass",
    bad.length
      ? bad.map((r) => `${r.run}: ${r.reasons.join("; ")}`).join(" | ")
      : "event order and stage durations hold cold and with a hitch",
    { scenario: s.name, runs },
  );
}

async function runGut(ch, ctx) {
  const [file] = String(ch.target).split("::");
  const r = await ctx.smoke({ testPathOrDir: `res://${file}` });
  const fn = String(ch.target).split("::")[1];
  if (r.ok === true)
    return res(ch, "pass", `${file} green (whole file ran; ${fn} included)`, {
      collected: r.collected ?? null,
    });
  if (r.status === "ran" || r.status === "no_tests")
    return res(
      ch,
      "fail",
      `${file}: ${r.note ?? `exit ${r.exitCode ?? "?"}, ${r.errorCount ?? 0} error(s)`}`,
      {
        collected: r.collected ?? null,
        errors: (r.errors ?? []).slice(0, 5),
      },
    );
  return res(ch, "unverifiable", `GUT did not run (${r.status}${r.note ? `: ${r.note}` : ""})`);
}

/**
 * Run the checks. opts: { root, projectDir, contract, events, checkId?, engine, godotBin,
 * runCaptureFn, runSmokeFn, userDirFn }. Returns { results, reference, snapshotDigest }.
 */
export async function runChecks(opts) {
  const { root, projectDir, contract, events = [], checkId = null, engine = "godot" } = opts;
  const feature = contract.feature;
  const all = contract.checks ?? [];
  const picked = checkId
    ? all.filter((c) => c.id === checkId)
    : all.filter((c) => c.required !== false);
  const reference = verifyIntegratedReference(root, contract, events);
  const userDirFn = opts.userDirFn ?? createIsolatedUserDir;
  const ctx = {
    root,
    feature,
    contract,
    reference,
    capture: (a) =>
      captureScenarioBurst({
        projectDir,
        godotBin: opts.godotBin,
        runCaptureFn: opts.runCaptureFn,
        userDirFn,
        ...a,
      }),
    smoke: (a) =>
      opts.runSmokeFn({
        godotBin: opts.godotBin,
        projectDir,
        requireProgress: false,
        strictCollection: true,
        bootOnlyFallback: false,
        userDirFn,
        ...a,
      }),
  };
  const results = [];
  for (const ch of picked) {
    if (engine !== "godot") {
      results.push(
        res(
          ch,
          "unverifiable",
          `unsupported: ${engine} has no feature-check runner yet (Godot only)`,
          { unsupported: true },
        ),
      );
      continue;
    }
    const run =
      ch.kind === "gut"
        ? runGut
        : ch.kind === "scenario"
          ? runScenario
          : ch.kind === "timing"
            ? runTiming
            : null;
    results.push(
      run ? await run(ch, ctx) : res(ch, "unverifiable", `unknown check kind ${ch.kind}`),
    );
  }
  const scenarioShas = {};
  for (const ch of picked)
    if (ch.kind !== "gut") {
      try {
        scenarioShas[ch.target] = sha256(readFileSync(join(root, ch.target)));
      } catch {
        scenarioShas[ch.target] = null;
      }
    }
  const snapshotDigest = sha256(
    JSON.stringify({
      contractRevision: contract.revision,
      checks: picked.map((c) => [c.id, c.kind, c.target]),
      scenarioShas,
      reference: contract.reference?.integrated ?? null,
    }),
  );
  return { results, reference, snapshotDigest };
}
