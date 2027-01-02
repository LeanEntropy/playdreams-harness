# Postcard sampler: seeded random-view visual QA for 3D worlds (engine-neutral method)

Use when judging a 3D game's or level's visual quality, scoring a build against reference or
concept images, checking that "any view looks like a postcard", or asking why polished
screenshots look better than play. Jen's `world-taste` judge step points here.

**Why.** Bookmarks get tuned until they look good; players see everything else. In one project
the best fixed bookmarks held 8.0/10 for fifty sessions while seeded random views of the same
build scored a **median 5.25, minimum 1.8, all 24 below 7**. The random view is the unit of
visual QA, and the builder never grades its own work.

## The method

1. **Reachable views only.** A view is a pose the player can actually reach, resolved by the
   game's own movement rules (walk, steer, land), from seeded random numbers and a **stratum**
   (e.g. on the vehicle, ashore, low over water, looking back, photo mode). A candidate that is not
   reachable is rejected with a reason and the next one is tried; **never teleport** into a rock,
   mid-air or past the world edge. Time of day is drawn by the day cycle, per stratum.
2. **Replay record per frame:** build, config hash, start place, initial-state hash, seed, stratum,
   hour, camera, the resolved pose, the attempt index and every rejected candidate. A seed alone
   does not replay a frame once world data or state change.
3. **Two sets.** A **fixed** regression set (same seeds every run) and a **held-out** set drawn
   fresh from a recorded nonce, covering every stratum and never tuned against. Report them
   separately; a fixed median well above the held-out median is an overfitting signal.
4. **Coverage first.** Read per-stratum coverage before scores: an empty stratum, or one that
   needed dozens of candidates, means the sample is not representative yet.
5. **Blind judge.** The judge gets only opaque ids, the images, the references and the rubric
   (`.playdreams/agent-extensions/postcard-sampler/rubric.md`): a **fresh subagent** that did not
   build the scene, or an external model **only with the user's explicit consent** (images leave
   the machine). Mix in calibration anchors (known good and bad frames); an off-calibration judge
   does not gate. Self-scores are reported, never gating.
6. **Gate on the project's own cutoffs** (median and minimum per set; there are no harness
   defaults). Log the **worst 5** with their records, fix them first next session, and replay
   them to confirm the fix on the same pose.
7. **Cheap auto flags** point at frames, they do not score them: the share of flat, low-variance
   32 px tiles (bare or flat ground), bright pixel-scale stipple in the far band (dither or
   impostor artefacts), plus the game's own probes (e.g. distant foliage brighter than the ridge
   behind it). Calibrate per project: dark night water also reads as "flat".

## What the game must provide

A small, test-mode-only hook surface: `samplePose(request) -> { ok, pose } | { ok: false, reason }`
(reachability from the game's rules), deterministic `advanceTime(ms)`, and optionally `setTime(h)`,
a camera setter, `validate()` and named probes. Captures come from a real GPU (the adapter is
named in every record); a software-rendered frame differs in precision, MSAA and extensions.

## Kits

- **Web (three.js / WebGL + Playwright):** `.playdreams/engines/web/agent-extensions/_postcard-sampler-web.md`
  (sampler, contact and pair sheets, auto flags, blind judge pack and ingest, replay).
- **Godot / Unity:** no kit yet. Apply the method with the engine's capture tooling
  (`run-capture.mjs --shot`, `unity-capture`): expose the pose sampler in the game's test hooks,
  keep the replay records yourself and use the same rubric and blind-judge rules.

## Pitfalls

- Bookmarks as evidence (the 8.0 vs 5.25 gap above). Self-scoring drifts upward.
- Seed-only replay after a world change gives a different frame: replay from the record.
- Capture output floods an asset gallery: write it under a gitignored `captures/` folder (Art
  Studio lists it under its Screenshots chip, never under All).
