# Postcard sampler: the web kit (three.js / WebGL + Playwright)

The method, its rules and why it exists: `.playdreams/agent-extensions/_postcard-sampler.md`.
Read that first. This file is the web kit that runs it.

## Hooks

Expose the sampler surface on `window.__POSTCARD__` (or on `__GAME_TEST__`), test mode only, or
map it onto the game's own hooks with a **hook script** kept in the project (not in the game
build): `.playdreams/agent-extensions/postcard-sampler/postcard-hooks.example.js`. The contract's
optional probe hooks (`setPose`, `samplePose`, `setTime`, `_web-template-contract.md`) are the
natural thing to map from. Note the sampler's `samplePose(request)` takes the random numbers and
the stratum and returns `{ ok, pose } | { ok: false, reason }`; the hook script adapts.

## Setup

1. Playwright is resolved from the prototype (`npm i -D @playwright/test` there). The scripts run
   from the harness; nothing is copied into the game.
2. Copy `.playdreams/agent-extensions/postcard-sampler/postcard.config.minimal.json` (or the full
   example, which is one project's values) into the prototype as `postcard.config.json` and set:
   `url`, `hooksExpr` / `hookScript`, `expectAdapter` (captures come from the real GPU in headed
   Chrome; the adapter is asserted from the game's context), **`strata`** (id, slots, camera
   ranges, optional fixed `hours`, `maxAttempts`), `time` (the day cycle, `null` without a clock),
   **`sets.fixed`** (regression seeds; the last two digits pick slot 01..N in strata order) and
   `sets.heldout.count`, `gate` (`median`, `min`: project cutoffs; without them the report is
   report-only), `flags` cutoffs, `references` (target images per stratum), `rubric`.
3. Set `outDir` under a gitignored `captures/` folder (the Gallery lists it under Screenshots only).

## Run

```bash
S=.playdreams/scripts/postcards
node $S/sample.mjs  --config <abs>/postcard.config.json --run s42 [--set fixed|heldout|both] [--limit N]
node $S/sheet.mjs   --config <abs>/postcard.config.json --run s42        # auto flags, contact.jpg, pairs.jpg
node $S/judge-pack.mjs   --config <abs>/postcard.config.json --run s42 --judge subagent
#   -> a FRESH subagent gets only: "Read <run>/judge-pack/prompt.md and follow it" (it writes scores.json)
node $S/judge-ingest.mjs --config <abs>/postcard.config.json --run s42 --judge-id <who>
node $S/replay.mjs  --config <abs>/postcard.config.json --record <run>/records/<id>.json   # re-pose one frame
```

`judge-pack.mjs --judge external` refuses without `--consent "<who agreed, when>"`: the images
leave the machine. Outputs per run: `frames/`, `records/<id>.json` (replay records),
`coverage.md`, `flags.json`, `contact.jpg`, `pairs.jpg`, `judge-pack/` (blind), `judge-key.json`
(never give it to the judge), `scores.json`, `report.md`.

The sampler takes the same machine-wide GPU lock as the real-GPU perf diagnostic
(`_realgpu-perf.md`), so a capture run never disturbs someone's perf measurement. Set
`freezeDevServer: true` (or use a production preview) when others edit the prototype: an HMR
reload mid-run spoils frames.

Kit: `.playdreams/scripts/postcards/` (shares `realgpu-perf/lib/{lock,launch,devserver}.mjs`);
`lib/` tests run anywhere, no browser or GPU.
