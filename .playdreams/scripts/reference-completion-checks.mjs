// reference-completion-checks — the ordered list of what a route-level completion record must hold a
// fresh PASS for. Split out of reference-vocabulary.mjs (300-line cap); re-exported there so every
// importer (reference-route, reference-completion-gate, their tests) is unchanged.

// What a route-level completion record must hold a fresh PASS for.
export const COMPLETION_CHECKS = [
  "referenceComparison",
  "perAssetAudits",
  // The smoothness audit stands on its own line and not inside `perAssetAudits`: it is the
  // one check that catches a ghosted backdrop, the comparison is blind to it, and a single
  // merged "per-asset" verdict could not tell "both ran" from "the other one ran".
  "smoothnessAudits",
  "contentRatio",
  // `sceneBinding` was here and is deliberately gone. Its route row spawned a pure library with
  // no entry guard, so it exited 0 on every run in every project state — a permanent PASS that
  // read as coverage. The audit it appeared to provide is performed by `artWired` — which imports
  // the binding logic AND is invoked with `--project`, without which art-wired builds no bindings
  // and skips the audit entirely. Both halves are load-bearing; the flag was missing for a while
  // and the audit ran nowhere. See reference-route.mjs's `artWired` row.
  "artWired",
  "playerDriven",
  // THE CONTROLS WITNESS (D10, Task 1.10). A build is not done until a REAL input reaching the game
  // moved a gameplay CONSEQUENCE — pressing Play and seeing motion proves the engine runs, not that
  // the controls work. Its producer is engine-specific and lands later (Godot 1.12, web 3.6); until
  // then the row is UNVERIFIED [cannot-judge] on every engine, so no route may reach `done`.
  "controlsWitness",
  "runtimeCapture",
  "leakageCanary",
  "gddProvenance",
  "absenceList",
  // THE MATERIALITY RULE. A game that exists only at runtime cannot be completed, and this is
  // the entry that makes completion UNREACHABLE while it is violated rather than merely
  // reported. It declares no `needs`, so there is no argument to omit and no way for it to
  // degrade into a silent N/A — the shape that let the decisive checks vanish before.
  "materiality",
  // THE UI-FIDELITY RULE. Priority 1 is DECOMPOSITION — a screen broken into individually
  // replaceable elements — and priority 2 is the skin resembling the source. Declared with no
  // `needs` for the same reason materiality is: a flat screenshot pasted as a background scores
  // 100% on a pixel comparison and zero on the capability, so this check must never be omissible.
  "uiFidelity",
  // THE CORPUS RESOLUTION RULE. A route may not call itself done while the frames its own
  // measurements cite resolve only from a session scratchpad. Unlike the two above it CANNOT be
  // a bare pass/fail: a project with nothing citing a clip has not passed this check, it has
  // never been asked it, so the row reports UNVERIFIED there and FAILS only where a citation
  // exists and its clip does not resolve. See reference-route.mjs's `corpus` row.
  "corpus",
  // THE EXTRACTION RULE, and it has the corpus row's shape for the corpus row's reason. The third
  // part of a four-part citation names a FRAME SET, and `footage-sweep.mjs` — the only producer of
  // one — is invoked by nothing automatic, deliberately (extraction is expensive and its parameters
  // are per-clip human judgement; its header records that decision). So a route could complete with
  // no extraction ever taken and nothing said so. Like `corpus` this cannot be a bare pass/fail: a
  // project whose ledger cites no extraction has not passed this check, it has never been asked it,
  // so the row reports UNVERIFIED there and FAILS only where a citation names an extraction that no
  // longer resolves to the same video and the same frames on disk.
  "extraction",
];
