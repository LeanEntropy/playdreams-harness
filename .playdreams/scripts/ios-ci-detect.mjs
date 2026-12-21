// Does this project ALREADY have an iOS release pipeline, and what is it missing?
//
// The pure detectors behind ios-ci-init.mjs's "do not write a second pipeline" refusal — split out
// (like godot-rule-detectors.mjs) so the scaffolder stays an adapter and every decision here
// unit-tests without touching disk.
//
// WHY THIS EXISTS. `ios-ci-init.mjs` scaffolds `.github/workflows/ios-testflight.yml`. Its only
// guard was `existsSync` on THAT path, which is a filename check — a project whose pipeline is
// called `ios.yml`, `release-ios.yml` or `testflight.yml` got a SECOND one written beside it, and
// which of the two an operator then runs is a coin toss. So detection keys on what a workflow DOES,
// never on what it is called, and never on a project's name, path or bundle id.
//
// AND WHY IT REPORTS A GAP RATHER THAN JUST REFUSING. A refusal that says only "you already have
// one" leaves the operator believing they are covered. The pipeline that exists may be missing the
// checks that stop a rejected or unverified build from reaching real testers, and those are exactly
// the parts nobody notices are absent — a missing gate looks identical to a passing one. So the
// refusal carries the delta.
//
// EVERY PROBE IS THREE-STATE. `present` / `absent` / `undetermined`. A workflow shells out to
// project-owned scripts this module cannot reason about, so "I could not tell" is a real answer and
// is printed as one. Guessing here would be worse than silence: an operator who is told their gate
// is fine, wrongly, stops looking at it.
import nodeFs from "node:fs";
import { join } from "node:path";

export const WORKFLOW_DIR = ".github/workflows";

// A workflow is an iOS RELEASE pipeline when it does something only an iOS release does. Split into
// strong and weak because `runs-on: macos` alone is a mac unit-test job, not a release.
const STRONG_SIGNALS = [
  [/\bxcodebuild\b/, "xcodebuild"],
  [/xcarchive\b/, "xcarchive"],
  [/\.ipa\b/, "ipa"],
  [/upload_to_testflight|\bpilot\b|altool\s+--upload-app|--upload-package/, "testflight-upload"],
  [/export-ios|platform\s*=\s*"iOS"|--export-release\s+["']?iOS/, "ios-export"],
];
const WEAK_SIGNALS = [
  [/runs-on:\s*macos/i, "macos-runner"],
  [/\bfastlane\b/, "fastlane"],
  [/\bcodesign\b|mobileprovision/i, "ios-signing"],
  [/\b(?:APPLE_)?ASC_(?:KEY_ID|ISSUER_ID|KEY_P8_BASE64)\b|\bAPPLE_TEAM_ID\b/, "apple-credentials"],
];

// A pipeline, not a filename. >=1 strong signal AND >=2 signals overall — one stray `.ipa` in a
// comment is not a pipeline, and a mac runner plus fastlane could be anything.
export function classifyWorkflow(text) {
  const src = String(text ?? "").replace(/^\s*#.*$/gm, "");
  const strong = STRONG_SIGNALS.filter(([re]) => re.test(src)).map(([, id]) => id);
  const weak = WEAK_SIGNALS.filter(([re]) => re.test(src)).map(([, id]) => id);
  const signals = [...strong, ...weak];
  return { ios: strong.length >= 1 && signals.length >= 2, signals, strong };
}

// Every workflow file GitHub would actually run, whatever it is named. Unreadable dir/file → not a
// finding: an unreadable `.github` cannot prove a pipeline is absent, and it must not be read as
// proof that one is.
export function findIosWorkflows(
  projectRoot,
  { fsLike = nodeFs, classify = classifyWorkflow } = {},
) {
  const dir = join(projectRoot, WORKFLOW_DIR);
  let names = [];
  try {
    names = fsLike.readdirSync(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names.sort()) {
    if (!/\.ya?ml$/i.test(name)) continue;
    let text = "";
    try {
      text = fsLike.readFileSync(join(dir, name), "utf8");
    } catch {
      continue;
    }
    const c = classify(text);
    if (c.ios) out.push({ rel: `${WORKFLOW_DIR}/${name}`, signals: c.signals, text });
  }
  return out;
}

// ── the capability probes ─────────────────────────────────────────────────────────────────
// Each one is a thing the scaffolded workflow does that materially changes whether a bad build can
// reach a tester. They are deliberately FEW: a long checklist of style differences would bury the
// two or three that matter, and this text is read once, by someone deciding what to port.

const firstIndex = (src, re) => {
  const m = re.exec(src);
  return m ? m.index : -1;
};

// The `run:` bodies that invoke something gate-shaped, with the step's continue-on-error state.
// Crude but honest: a YAML parse is not worth a dependency here, and every consumer of this treats
// a hit as a QUESTION to the operator rather than as a verdict.
//
// COMMENT LINES ARE DROPPED FIRST, and that is load-bearing rather than tidiness. A well-documented
// workflow NAMES its checker in the prose explaining what the pipeline proves — matching that prose
// reads a mention as an invocation, which is how this probe reported an unanswerable question about
// a pipeline whose gate is right there in the YAML. `#` starts a comment in both YAML and the shell
// bodies, so one filter covers both.
const uncommented = (src) =>
  String(src)
    .split(/\r?\n/)
    .filter((l) => !/^\s*#/.test(l))
    .join("\n");

// The listing scaffold's one-pipeline refusal (ios-ci-init --workflow listing): a workflow whose
// CODE, comments dropped, runs a listing lane. `ios` is the hit flag findIosWorkflows reads.
export const classifyListingWorkflow = (text) => {
  const lanes = uncommented(text).match(/\b(?:publish_listing|verify_listing)\b/g) ?? [];
  return { ios: lanes.length > 0, signals: [...new Set(lanes)] };
};
export const findListingWorkflows = (projectRoot, opts = {}) =>
  findIosWorkflows(projectRoot, { ...opts, classify: classifyListingWorkflow });

function gateInvocations(src) {
  const out = [];
  for (const step of uncommented(src).split(/^\s*-\s+name:/m)) {
    const soft = /continue-on-error:\s*true/.test(step);
    for (const m of step.matchAll(
      /[\w./-]*\b(?:preflight|verify|validate|audit)[\w./-]*\.(?:mjs|js|sh|py)\b/g,
    ))
      out.push({ script: m[0], soft });
  }
  return out;
}

export const CAPABILITIES = [
  {
    id: "sdk-floor",
    title: "build-SDK floor gate",
    why: "Apple rejects an upload built against an SDK older than the current floor. Without an assertion the job goes green and App Store Connect refuses the build afterwards.",
    detect(src) {
      if (/-showsdks|XCODE_SDK_FLOOR/.test(src)) return { state: "present" };
      return {
        state: "absent",
        note: /xcode-select/.test(src)
          ? "an Xcode is selected, but no minimum iphoneos SDK is ever asserted"
          : "the runner's default Xcode is used and its SDK is never checked",
      };
    },
  },
  {
    id: "preupload-artifact-verify",
    title: "artifact verification BEFORE the upload",
    why: "Once a build is on TestFlight, removing it is a manual App Store Connect chore. Checking the signed artifact is only worth anything on the near side of the upload.",
    detect(src) {
      const verify = firstIndex(
        src,
        /verify-ipa|codesign\s+(?:-v\b|--verify)|altool\s+--validate-app|\bspctl\b/,
      );
      const upload = firstIndex(src, /upload_to_testflight|altool\s+--upload-app|\bpilot\b/);
      if (verify >= 0 && (upload < 0 || verify < upload)) return { state: "present" };
      if (verify >= 0)
        return { state: "absent", note: "an artifact check exists but runs AFTER the upload" };
      return {
        state: "absent",
        note: "the .ipa goes from xcodebuild straight to the upload with nothing inspecting it",
      };
    },
  },
  {
    id: "gate-enforcement",
    title: "the readiness gate can actually fail the job",
    why: "A checker that prints a blocker and exits 0 is worse than no checker: the log says BLOCKED and the pipeline says green, so the blocker is read as advisory forever.",
    detect(src) {
      const gates = gateInvocations(src);
      if (!gates.length) return { state: "present", note: "no gate-shaped step to weaken" };
      const soft = gates.filter((g) => g.soft);
      if (soft.length)
        return {
          state: "absent",
          note: `continue-on-error on a gate step: ${soft.map((g) => g.script).join(", ")}`,
        };
      // The harness can vouch for the exit contract of its OWN scripts (they are fail-closed and
      // tested here); it cannot vouch for anyone else's. That is the whole line between a verdict
      // and a question, and it is drawn on ownership rather than on any project's name.
      const foreign = [
        ...new Set(gates.filter((g) => !/^\.playdreams\//.test(g.script)).map((g) => g.script)),
      ];
      if (!foreign.length) return { state: "present" };
      // Not decidable from the workflow. Naming the question is the whole value of this probe:
      // "does that script exit non-zero on a blocker, or does it only report?"
      return {
        state: "undetermined",
        note:
          `invokes project-owned checker(s): ${foreign.join(", ")}. ` +
          "Whether they EXIT NON-ZERO on a blocker cannot be read off the workflow — many such scripts " +
          "report by default and need an explicit flag (e.g. --check) to fail. Confirm this one does.",
      };
    },
  },
  {
    id: "external-distribution-gated",
    title: "external distribution is unreachable or gated",
    why: "Nothing in CI has seen the app run — this harness has no iOS Tier 1, because a runner has no real iOS hardware. A raw hop to external testers ships an unverified build to people and trips Beta App Review; store-testflight.mjs sends only a build a person installed, for a project that opted in, with the phrase.",
    detect(src) {
      // A RAW path: the action flag itself, or an `external:` value handed straight to a lane.
      const raw = /distribute_external|beta_app_review|\bexternal:[ \t]*(?:true\b|\$\{\{)/.test(
        src,
      );
      if (raw)
        return {
          state: "absent",
          note: "external distribution is reachable outside store-testflight.mjs (a raw lane or action flag)",
        };
      if (/\bnode\s+\S*store-testflight\.mjs\b[^\n]*--external\b/.test(src))
        return {
          state: "present",
          note: "external is reachable only through store-testflight.mjs",
        };
      return { state: "present" };
    },
  },
  {
    id: "source-preflight",
    title: "source preflight before the export",
    why: "Preset, icon, privacy/ATT, AdMob and stack mistakes are all decidable from committed source. Without a preflight they surface only after a macOS export, a signed archive and an upload — or after review rejects the build.",
    detect(src) {
      if (/\bnode\s+\S*preflight-ios\.mjs\b/.test(src)) return { state: "present" };
      return {
        state: "absent",
        note: "nothing checks the project source before the macOS export runs (node .playdreams/scripts/preflight-ios.mjs)",
      };
    },
  },
];

// Probes read the workflow's CODE, never its prose. Classification deliberately does not: detection
// is generous on purpose, because over-detecting costs a refusal the operator can override with
// --force, while under-detecting writes the second pipeline this whole module exists to prevent.
// A probe has the opposite asymmetry — crediting a gate that is only mentioned in a comment tells
// someone they are covered when they are not — so it gets the strict input.
export function probeCapabilities(text, capabilities = CAPABILITIES) {
  const src = uncommented(text ?? "");
  return capabilities.map((c) => {
    let r;
    try {
      r = c.detect(src) ?? { state: "undetermined" };
    } catch {
      r = { state: "undetermined", note: "the probe threw; treat as unknown" };
    }
    return { id: c.id, title: c.title, why: c.why, state: r.state, note: r.note ?? null };
  });
}

// The lines the CLI prints. Ordered absent > undetermined > present: the operator is here to find
// out what to port, and the things they already have are the least useful thing on the screen.
export function gapReport(found, { capabilities = CAPABILITIES } = {}) {
  const lines = [];
  for (const wf of found) {
    const probes = probeCapabilities(wf.text, capabilities);
    const rank = { absent: 0, undetermined: 1, present: 2 };
    probes.sort((a, b) => rank[a.state] - rank[b.state]);
    lines.push(`  ${wf.rel}   [${wf.signals.join(", ")}]`);
    for (const p of probes) {
      const mark = { absent: "[X]", undetermined: "[?]", present: "[V]" }[p.state];
      lines.push(`    ${mark} ${p.title}`);
      if (p.note) lines.push(`        ${p.note}`);
      if (p.state !== "present") lines.push(`        why it matters: ${p.why}`);
    }
  }
  return lines;
}
