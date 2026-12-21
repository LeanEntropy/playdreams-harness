// leakage-canary-terms-cli — the CLI half of leakage-canary-terms.mjs, split out for the 300-line
// cap. leakage-canary-terms.mjs's entry guard delegates here:
// `import("./leakage-canary-terms-cli.mjs").then((m) => m.runCli(process.argv.slice(2)))`.
// The library (candidates, corpusNgrams, observedNgrams, toFragment, …) stays there and is imported
// back here. The CLI leaves through LITERAL exit codes (0 success / 2 usage) — it emits a config
// fragment, not a gate verdict, so it is outside the verdict.mjs computed-exit contract.
import "./lib/script-run.mjs";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { candidates } from "./leakage-canary-decl.mjs";
import {
  corpusNgrams,
  DEFAULT_POLICY,
  observedNgrams,
  OBSERVED_DROP_WARN,
  toFragment,
} from "./leakage-canary-terms.mjs";
import { repoRoot as repoRootFrom } from "./paths.mjs";
import { adapterFor, bundledCorporaFor } from "./reference-engine-adapter.mjs";

export function runCli(argv) {
  const arg = (n) => {
    const i = argv.indexOf(n);
    if (i < 0) return null;
    if (i + 1 >= argv.length) {
      console.error(`[canary-terms] ${n} needs a value`);
      process.exit(2);
    }
    return argv[i + 1];
  };
  const root = arg("--root");
  if (!root || !existsSync(root)) {
    console.error("[canary-terms] --root <reference-project-dir> is required and must exist");
    process.exit(2);
  }
  // The engine steers which build dirs the harvest skips and which bundled corpora are generic. It
  // defaults to godot (the reference lane's only current engine); an unsupported one is refused loud.
  const engine = arg("--engine") ?? "godot";
  try {
    adapterFor(engine);
  } catch (e) {
    console.error(`[canary-terms] ${e.message}`);
    process.exit(2);
  }
  const c = candidates(root, { engine });
  const gather = (flag, build = corpusNgrams) => {
    const out = [];
    for (const [i, a] of argv.entries()) {
      if (a !== flag) continue;
      const p = argv[i + 1];
      if (!p || !existsSync(p)) {
        console.error(`[canary-terms] ${flag} path does not exist: ${p}`);
        process.exit(2);
      }
      out.push({ root: p, ngrams: build(p) });
    }
    return out;
  };
  // --exclude-common is REPEATABLE and should name several unrelated projects in the same engine,
  // not just the build: excluding against one build only removes what that build happens to use.
  const corpora = gather("--exclude-common");
  // The harness's own bundled corpus for this engine — engineering recipes, templates, code shared to
  // every project. Generic by construction and always available, so there is no excuse for generating
  // terms with no generic corpus at all. bundledCorporaFor(engine) selects the right one per engine.
  if (argv.includes("--exclude-bundled"))
    for (const d of bundledCorporaFor(engine)) {
      const p = join(repoRootFrom(import.meta.url), d);
      if (existsSync(p)) corpora.push({ root: d, ngrams: corpusNgrams(p) });
    }
  // The FOOTAGE-DERIVED OBSERVATION RECORD — screen inventory, clip analysis, capability matrix,
  // extracted-screen JSON. Anything nameable from watching the video is knowable WITHOUT source
  // access, so it can never be evidence of a leak. See leakage-canary-terms.mjs for why this is the
  // dominant false-positive source and for the one way to misuse it.
  const observed = gather("--exclude-observed", observedNgrams);
  if (corpora.length === 0)
    console.error(
      "[canary-terms] WARNING: no generic corpus. Word-count and kind filters still apply, but " +
        "nothing measured what is GENERIC to this engine. Pass --exclude-bundled at minimum.",
    );
  else if (corpora.length < 2)
    console.error(
      "[canary-terms] WARNING: only 1 generic corpus. One project is too thin an exclusion set — " +
        "a term absent from it is not thereby distinctive. Add --exclude-bundled and/or more projects.",
    );
  if (observed.length === 0)
    console.error(
      "[canary-terms] WARNING: no --exclude-observed record. MEASURED: every adjudicated false " +
        "positive on the first armed run was vocabulary an analyst could name from the video " +
        "(a combo callout, a confetti shape). Without this, expect the same.",
    );
  const policy = {
    ...DEFAULT_POLICY,
    ...(arg("--min-words") ? { minWordCount: Number(arg("--min-words")) } : {}),
    ...(arg("--symbol-min-words")
      ? {
          kindMinWords: {
            ...DEFAULT_POLICY.kindMinWords,
            symbol: Number(arg("--symbol-min-words")),
          },
        }
      : {}),
    ...(arg("--kinds") ? { kinds: arg("--kinds").split(",") } : {}),
  };
  const frag = toFragment(c, { salt: arg("--salt") ?? "", policy, corpora, observed });
  const s = frag.selection;
  console.error(
    `[canary-terms] ${s.candidates} candidate(s) -> ${s.kept} term(s) | dropped: kind ${s.dropped.kind}, ` +
      `min-words ${s.dropped.minWords}, observed ${s.dropped.observed}, corpus ${s.dropped.corpus} | ` +
      `by kind ${JSON.stringify(s.byKind)}`,
  );
  // THE ONE WAY TO MISUSE --exclude-observed is to point it at the builder's whole output, which
  // would exclude everything the builder wrote and leave a canary that cannot fire. It is not
  // thresholdable into a hard error (a genuinely footage-heavy project may legitimately drop a
  // lot), so it is measured and said out loud rather than silently accepted.
  const survived = s.kept + s.dropped.observed;
  if (survived > 0 && s.dropped.observed / survived > OBSERVED_DROP_WARN)
    console.error(
      `[canary-terms] WARNING: --exclude-observed removed ${Math.round((100 * s.dropped.observed) / survived)}% ` +
        "of otherwise-surviving terms. Point it ONLY at the footage-derived observation record " +
        "(screen inventory, clip analysis, capability matrix) — never at the builder's own output, " +
        "which would leave a canary that cannot fire.",
    );
  const out = arg("--out");
  if (out) {
    writeFileSync(out, `${JSON.stringify(frag, null, 2)}\n`);
    console.error(`[canary-terms] -> ${out}`);
  } else console.log(JSON.stringify(frag, null, 2));
  process.exit(0);
}
