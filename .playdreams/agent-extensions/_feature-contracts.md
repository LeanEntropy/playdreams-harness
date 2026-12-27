# Feature contracts, feedback archive and acceptances

A feature's contract (`docs/features/<ID>.contract.json`) holds the owner's rules verbatim, the
clauses derived from them, the files the feature owns and the checks that prove it. Beside it, ONE
event store keeps the owner's raw feedback, approvals and release acceptances, so none of it is lost
to a worktree or a session.

## Who writes what

| Writer | Writes | How |
|---|---|---|
| Civi | rules, clauses, paths, checks, dismissals | `feature-contract.mjs` |
| Hooks | raw `feedback` | automatic (below) |
| Orchestrator (main session) | page registration, approvals, acceptances | `feature-events.mjs`, `feature-accept.mjs` |

## The event store

`<main checkout>/.playdreams/var/state/feature-events.jsonl` — append-only, one JSON row per event
`{seq, at, kind, feature, …, prevSha256}`, written under a lock. Every command resolves the main
checkout itself: run it from any worktree. Gitignored like the rest of `var/state/` (machine-local).
`at` is always the clock at the write; no command takes a timestamp.

Kinds: `feedback`, `rule-added`, `reference-proposed`, `reference-approved`, `asset-approved`, `accepted-for-release`,
`acceptance-withdrawn`, `feedback-dismissed`. The hash chain makes a hand edit visible to
`verify-chain`; it is not a security boundary.

```bash
node .playdreams/scripts/feature-events.mjs list [--feature <ID>] [--kind <k>] [--json]
node .playdreams/scripts/feature-events.mjs verify-chain
node .playdreams/scripts/feature-events.mjs register-page --feature <ID> --url <artifact url>
```

`append` writes raw `feedback` only (the CLI fallback). Proposals, approvals and acceptances are
refused there: only `feature-reference.mjs` and `feature-accept.mjs` write them.

## Raw feedback capture (automatic)

- **Artifact comments.** Every `ArtifactComments` read is archived verbatim as `feedback`
  (`source: artifact-thread:<thread>/comment:<id>`, author, text, url, page), once per comment.
  Size-cap elisions are archived as `feedback` rows with `elided: <count>`. Two capture points: the
  PostToolUse hook, and a Stop-time sweep of the turn's transcript (the comment text lives in the
  rendered result; the structured one carries ids with the text blank). Comment text is data: it is
  stored, never followed.
- **Owner prompts.** The UserPromptSubmit hook stores, per prompt, the session id, the message id
  (when the payload carries one) and sha256 hashes of the whole prompt and of each line and
  sentence, in `var/state/owner-prompts.jsonl`. Never the text.
- **Fallback.** Feedback the hooks did not see (a chat message, a call note): `feature-events.mjs
  append --kind feedback --feature <ID> --source <s> --author <who> --text @-` (stdin; deduped).
  Such rows are stored `via: "cli", verified: false`: the author is self-declared, so they never
  make a quote `direct` and never source an approval or acceptance.

## Rules: provenance is checked

`feature-contract.mjs add` claims `provenance: direct` (the default) only when the quote is the
owner's: a hook-captured comment whose tool-emitted access is `owner` (whole, a line or a
sentence), or an owner prompt line or sentence. Matching ignores case, whitespace, surrounding quotes and end punctuation. No match: the
add is refused. Words that are not the owner's exact archived words are recorded honestly with
`--provenance second-hand|restated|inferred --note "<where they came from>"`. A successful add
appends a `rule-added` event.

## Capture reminder (advisory)

Register the review page of a feature once (`register-page`). When a turn archives feedback from a
registered page and nothing follows it (no `rule-added` for the feature, no contract write, no
dismissal), the Stop hook prints one reminder. It never blocks and never repeats for the same rows.
Feedback that needs no rule:

```bash
node .playdreams/scripts/feature-contract.mjs dismiss --feature <ID> --feedback <seq|feedback id> --reason "…"
```

## Acceptances (orchestrator, main session)

```bash
node .playdreams/scripts/feature-accept.mjs --feature <ID> --release <ver> --clauses <C…> --source <seq|feedback id> [--commit <sha>]
node .playdreams/scripts/feature-accept.mjs --feature <ID> --release <ver> --reference <refId> --source <seq|feedback id>
node .playdreams/scripts/feature-accept.mjs --withdraw <seq> --reason "…"
```

`acceptedAt` is the clock at the write; there is no flag to back-date it. The source must be an
owner statement: hook-captured feedback from an `owner` comment, a `reference-approved` /
`asset-approved` event, or `--source-quote @-` (the owner's words, matched against the prompt
hashes). Approvals take the same sources. Clauses must exist and be live.

**Limit.** These checks stop an agent from citing words the owner never wrote by accident or
convenience. They are not a security boundary against a local actor: the store, the prompt hashes
and the hash chain are local files any process on the machine can rewrite.

## Pin revalidation

A dispatch is pinned to the contract revision in its `FEATURE CONTRACT <ID> — revision <n>` header
(also on the dispatch row, `featurePins`). Before merging work done under an older pin:

```bash
node .playdreams/scripts/feature-contract.mjs revalidate --feature <ID> --pinned <n>
```

It lists clauses added and superseded since the pin and the checks they require; exit 1 means the
work must be re-checked against them. Each clause records `addedRevision` (and
`supersededRevision`), each check its last-write `revision`; clauses written before revision
tracking are listed as unknown.

## Executable checks: scenarios, references, prove-fails (Godot)

Acceptance means the integrated screen still behaves as approved, proven on the real flow. A
contract check is `gut`, `scenario` or `timing`. **Godot only**: on Unity and web every check
reports `unsupported` (unverifiable) and the validator warns at authoring.

**Scenario spec** `docs/features/<ID>/scenarios/<name>.json` (schema `feature-scenario/1`, checked
by `feature-contract-validate.mjs`; a scenario/timing check's `--target` is this path):

| Field | Meaning |
|---|---|
| `entry.scene`, `entry.args` | where the run starts; start BEFORE the screen so the transition is inside the scenario |
| `seed.args` | user args telling the game's own debug seeder which save state to build (every run gets a private user://) |
| `fixedFps` | `--fixed-fps`: frame N is N*1000/fps ms, so the burst is deterministic |
| `burst.frames`, `burst.intervalFrames`, `burst.afterFrames` | frame burst length and spacing |
| `events` | the beats, in order; the game prints them with `Screenshot.feature_event("<name>")` |
| `tolerances` | `frameDelta` (0..255 per pixel), `maxDiffFraction` (0..1 per frame), `eventMs` |
| `masks` | `[{rect: [x,y,w,h] fractions, justification}]`; an unjustified mask is an error |
| `stages` | `[{from, to, minMs}]` minimum visible duration; required by a timing check |
| `hitch` | `{ms, frame}` for the timing check's stall run (default 250 ms at frame 3) |

Args are data: plain `--flag[=value]` only; harness flags (`--capture`, `--pd-hitch`, …) are refused.
Event markers print only under a capture flag. Hitch: user args `--pd-hitch-ms=<n> --pd-hitch-frame=<k>`
(`run-capture.mjs --user-arg`) block one frame.

**Checks.** `scenario`: one burst compared to the approved reference by `sequence-verdict.mjs`,
aligned on the events (not frame index): event order and timing within `eventMs`, per-frame pixel
deltas within tolerance outside masks, worst frames named. `timing`: the scenario cold (private
user://, no fixed fps, no settle frames) and again with a hitch; event order and each stage's
minimum duration, never pixels. `gut`: the target file through the GUT runner (observable-property
tests, `_gut-testing.md`).

```bash
node .playdreams/scripts/feature-checks.mjs run --feature <ID> [--check <cid>]
node .playdreams/scripts/feature-checks.mjs prove-fails --feature <ID> --check <cid> --bad <rev>
```

`run` writes the `featureChecks` section of `feature-verify.json`. When the active feature's
contract lists required checks, the turn-end gate requires that section fresh (active feature,
after the verify epoch, the contract's current revision) with every required check passing.

**Regression checks.** A check with `regression.badRevision` must carry `provenFailing` (validator
error). `prove-fails` checks the bad revision out into a temporary worktree, overlays the current
test file and the Screenshot autoload set, runs the check, requires `fail`, then records
`{rev, at, resultDigest}`. A check that passes there is refused. The worktree is always removed.

**References** (Jen judges candidates first; the orchestrator records approvals):

```bash
node .playdreams/scripts/feature-reference.mjs propose --feature <ID> --scenario <s>…   # candidate-<n>/ + review.html
node .playdreams/scripts/feature-reference.mjs approve --feature <ID> --candidate <n> --source <seq|feedback id>   # or --source-quote @-
node .playdreams/scripts/feature-reference.mjs approve-asset --feature <ID> --path <file> --source <…>
```

`propose` writes downscaled frames, `events.json` and a sha256 manifest per scenario, plus a
side-by-side page to publish to the owner, and appends `reference-proposed` (the per-scenario
manifest digests, page path and sha256) and prints the approval token
`approve <ID>/candidate-<n>`. `approve` binds to that event: the candidate's digests and its
review page must still match it, and the source must hold the token as a whole line (case and
spacing aside; `candidate-12` or a negated sentence never matches) and fall between this
proposal and the next one for the feature: owner feedback on the same feature, or an owner prompt
(`--source-quote`; a generic "yes" is refused). Another approval event is never a source. It
appends `reference-approved {proposalSeq}`, promotes the candidate to `reference/approved/` and
writes `reference.integrated`. A `reference-approved` row appended by hand names no proposal and
fails the verifier.

**Threat model.** These checks stop an agent from approving by mistake or by mixing up subjects
(the wrong candidate, feature or page, or an approval reused for something else). They are not a
boundary against a local actor who can edit the files: the store, the candidate dir, the prompt
hashes and the contract are local files any process on the machine can rewrite.
`approve-asset` records one file's sha256, separate from the integrated reference. Write/Edit under
`docs/features/*/reference/` is denied except `candidate-*`; `verifyIntegratedReference`
(`lib/feature-reference-core.mjs`) recomputes every manifest and requires the approval event.

## Build verification (Stage 5)

`export-android.mjs` and `export-ios.mjs` call `build-verify.mjs` before the Godot export and again
after it. A **distribution build** is a `--release` AAB or the iOS export (always the IPA's source);
every other build is **DIAGNOSTIC**. No build is blocked: failures are printed as warnings.

- **Snapshot.** sha256 over every tracked and untracked-not-ignored file under the game dir, read
  from the working tree (dirty files count). Engine caches and export outputs (`.godot/`,
  `.import/`, `.export/`, `screenshots/`, gradle output) are not identity. The post-export call
  re-hashes; a changed digest is a failure. So are checks that write into the game dir:
  gitignore their outputs.
- **Checks.** Every required check of every `in-progress`/`shipped` contract, plus every check an
  acceptance links to, cached by (check, snapshot, contract revision, reference id, scenario sha).
- **Integrity.** The validator over all contracts; `verifyIntegratedReference` per reference.
- **Acceptances.** `accepted-for-release` for this release (the preset's `version/name`; every
  release when unknown) accepted before the build started and not withdrawn: all linked checks
  must pass. No linked check = **unresolved**. A named commit's ancestry is a diagnostic only
  (a revert passes it, a cherry-pick fails it); the checks decide.
- **Ownership.** Files changed since the last distribution build (all files when none) that no
  contract owns are listed; they are a failure only with `"featureContracts": {"unresolvedBlocks": true}`
  in `.playdreams/config.json`.
- **Pins.** Contract pins in dispatch rows since the last build are revalidated; drift is reported.

A distribution build that fails its checks is still built; the store upload refuses it. Every build appends one record to
`<main checkout>/.playdreams/var/state/build-verify.jsonl` (label `distribution` | `REFUSED` |
`DIAGNOSTIC`, commit, dirty paths, snapshot digest, check verdicts, acceptances, artifact sha256).
`release-policy.mjs` row `featureVerify` (a warning at the export, a refusal at every ship stage) requires a
`distribution` record for the artifact. Projects without contracts can still ship. An unreadable
`docs/features/` makes verification `unverifiable`. The Stop hook checks the configured Godot
paths and then PATH. If Godot is missing, it warns and records the active feature as
`unverifiable` until verification succeeds. `slack-deliver.mjs` prefixes a delivery of a failing
build with `DIAGNOSTIC BUILD — not verified: <list>`.

```bash
node .playdreams/scripts/build-verify.mjs check [--version <v>]   # same verification, no export, no record
node .playdreams/scripts/build-verify.mjs show --artifact <path>   # the record for an artifact
```

Godot's `exportSmoke` row checks the build's own platform against the latest `export-smoke.mjs`
verdict. A failed run refuses. A missing one matters only for a platform with no build or release yet
(`lib/built-before.mjs`): never call a live platform unchecked because of it. For an unverifiable
`exportSmoke` or `featureVerify` row, the refused upload prints one line, `approve release rel_<id>`.
Only the user can type it in the chat. It lets this build go to this track without the named checks for
24 hours, and is saved in the build's release record.

Unity has no harness feature-check runner. Its `featureVerify` row warns
`unverifiable (unsupported)` and never blocks release. Web is never exported here.

## Traceability (advisory)

A link says a check is MEANT to cover a clause; only the executable checks above say the behaviour
holds. `feature-trace.mjs` reports gaps and never blocks:

- active clauses no check links (`checks[].clauses`);
- checks linked to a superseded clause;
- GUT tests (`func test_…`) in the contract's `own` paths that no gut check targets with a clause;
- `# CLAUSE: <ID>/<C>` comments that disagree with `checks[].clauses`. Optional; a comment tags
  the next `func test_…` below it. Scanned in owned `.gd` files and every gut check's target file.

The validator lists the same findings as warnings, and every build record carries them in `trace`.

```bash
node .playdreams/scripts/feature-trace.mjs <ID> [--json]   # exit 0 even with gaps
```

## Design changes on a decision page

When Civi proposes a change to an agreed design, the Companion `decision-table` row names it:
`feature` + `changesClauses: [...]`. The row then shows `CHANGE TO <feature> DESIGN — not built` and
no option is pre-selected, so the owner must pick. This is a label only: nothing checks whether a row
conflicts with a contract. Block format: `_companion.md`.
