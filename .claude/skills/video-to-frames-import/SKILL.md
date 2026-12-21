---
name: video-to-frames-import
description: Jen turns a user-supplied AI-generated video clip into a clean, registered sprite-frame animation and wires the Godot or Unity playback. Run when a character or entity needs an animated loop, attack or death sequence rather than a static pose ("turn this mp4 into a walk cycle", "animate this character").
globs: ["art/anim/**", "**/*.mp4", ".playdreams/var/jen/art-direction.json"]
---
<!-- GENERATED from .playdreams/skills/video-to-frames-import/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Video → Frames Import (Jen)

A **production METHOD inside the GenAI art source** — never a fourth art source, and never part of
the three-way art-source ask. Full doctrine, the honest ceiling, and the failure/symptom table:
**`.playdreams/agent-extensions/_video-to-frames.md`** — read it before the first run on a project.

Record it per category, not globally: `assetMapping.<category>.method = "video-to-frames"` in
`art-direction.json` (sibling to `"procedural-bake"`).

## Before you start — the three questions that change every later step

1. **Loop or one-shot?** A loop (idle, walk, hover) needs a seam that doesn't pop. A one-shot
   (death, throw, transformation) doesn't — but an **attack** one-shot needs an event frame.
2. **Does the subject hold or shed anything?** A prop, a gun, flung debris, a detached limb. This
   picks the matte mode, and it is the single most common **silent** failure.
3. **Must it line up with an existing animation?** If the character already has an idle, every other
   clip must be scaled and offset to match it or it pops the instant it swaps.

## Route it away if it isn't this

- Static single pose → `jen-generate.mjs`. Stop here. **Only add `jen-remove-bg.mjs` for a flat-key backend** (google/Nano Banana, runcomfy/FLUX, comfyui-local) or for art the harness did not generate; the `openai`/gpt-image-2 path returns NATIVE alpha already cropped, and chroma-keying it would delete legitimate key-colored pixels inside the subject. `generate()` tells you which: `needsBgRemoval`.
- Ambient/procedural motion (particles, breathing, shake, UI juice) → the zero-dep `_draw`/`_process`
  VFX recipes. **That stays the default for anything that isn't a painted character.** Stop here.
- Hand-painted frames on a non-magenta background → the hard chroma key will fail. Say so; don't run
  this pipeline on it.
- No clip yet? **The harness has no video-generation backend.** Ask the user to generate one
  externally and give them the Step-0 prompt rules below. Never initiate or budget a video generation.

## Steps

### 1. Preflight ffmpeg (always, before promising anything)

```bash
node .playdreams/scripts/jen-frames-ffmpeg.mjs
```

`[V]` prints the binary it found. `[X]` prints a per-OS install hint (`winget install --id
Gyan.FFmpeg -e` / `brew install ffmpeg` / `sudo apt install ffmpeg`) and the locations it tried —
report that to the user and stop; do not proceed as if it were present. `FFMPEG_BIN` overrides
discovery.

### 2. Brief the clip (only if it doesn't exist yet)

Give the user these rules verbatim — getting them wrong costs more than any amount of cleanup:
**flat magenta `#FF00FF` background · still camera, subject centered, no camera movement, no scene
change · hard dark outline with no anti-aliasing on the silhouette · "subtle, seamless loop" for
loops · a held prop named explicitly and fully in frame.**

### 3. Extract + clean

```bash
node .playdreams/scripts/jen-video-to-frames.mjs --video <clip.mp4> --out art/anim/<name>_src \
  --fps <8|12|15|18> --maxdim 260 [--keep-all] [--palette-ref <sprite.png> --palette-n 24]
```

fps by content: **8** ambient loop · **12** walk/run · **15–18** death or fast attack. Never 24/30.

**Matte mode is the decision that matters.** Default `keep_main` (largest connected blob) kills
specks and background bars but **drops a held prop whose thin handle keys apart**. Answer (2) above
decides it: prop/debris/detached parts → `--keep-all`. If something vanished from the output, this
is why — re-run with `--keep-all` rather than tuning the key.

Add `--palette-ref` when the subject shimmers between frames, and point every clip of one character
at the **same** reference sprite so they stay the same character.

**Then look at the frames** — first, middle, last. Do not wire anything you haven't looked at.

### 4. Register it against the idle (if the character has other clips)

```bash
node -e "import('./.playdreams/scripts/jen-frames-register.mjs').then(async m => { /* registrationFor(clipFrame, idleFrame) */ })"
```

Use `registrationFor()` on each clip's FIRST frame vs the idle's first frame; it returns `scale`,
`offsetX`, `offsetY` plus the measurements. Report the numbers, apply them to the sprite, then tune
±2px by eye. **Never re-derive this arithmetic by hand** — it is code precisely so it can't drift
(doctrine Non-negotiable #8), and the body-vs-silhouette distinction is the part people get wrong.

If several clips share one framing, give them ONE shared scale+offset plus a small per-clip nudge;
adjust the nudge when a new clip sits off, never the shared registration.

### 5. Let the director pick the loop — the human-in-the-loop step (BLOCKING)

**Measure before you ask.** `node .playdreams/scripts/jen-frames-check.mjs --frames <dir> --suggest`
checks the numbering (a gap or duplicate fails) and prints the tightest closing windows, measured
against each window's own motion; frame 1 is skipped when it diverges. Publish the picker with the
top suggestion named. After the director picks, `--in N --out M` must pass before wiring; a fail
means the wrap pops, whatever it looked like.

```bash
node .playdreams/scripts/jen-frame-picker-publish.mjs --frames art/anim/<name>_src --clip <name> \
  --context "<what it is + where it goes>" --fps <fps> [--attack] --notify
```

`--context` is what lets you apply the pick where it came from — make it self-describing (e.g.
`"gibber loop -> scenes/enemies/hunger.tscn SpriteLoop frames_dir=res://art/anim/hunger_gibber"`).
Publish **with `--notify`**: unlike the non-blocking `art-vfx-plan` / `art-ui-templates` offers,
nothing downstream can proceed until the human answers.

Tell the user: scrub, press **i** for IN and **o** for OUT, use **loop range** to watch just the
window and **check seam** to catch a popping wrap; for an attack, park on the frame the action
**commits** and read the number off the counter. Then STOP and wait.

Read the answer back out of the reply inbox:

```bash
node .playdreams/scripts/jen-frame-picker-publish.mjs --read art-frame-picker-<name>
```

Apply it: `trimsForLoop({inFrame, outFrame, total})` → re-run step 3 with `--trim-first/--trim-last`
into the final `art/anim/<name>/`. `pingpong: true` → add `--pingpong` (the reverse run is **baked
as frames**, N → 2N−2, never a playback flag). If the event frame came off the *source video*
instead of the picker, remap it with `remapEventFrame()` — never copy the raw index.

Acknowledge the feedback when you've acted on it:
`node .playdreams/scripts/decision-companion.mjs ack --agent jen --scope session:art-frame-picker-<name> --applied-in "<clip> wired" --message "..."`

### 6. Wire the engine

Frame convention, all engines: load `f_001.png`, `f_002.png`, … **until one is missing**. Contiguous
from 001 is mandatory — a gap silently truncates the animation.

**Godot** — copy the bundled players into `<gameDir>/scripts/fx/` and set the exports:
`.playdreams/code-templates/sprite_loop.gd` (`SpriteLoop`: rest frame, `loop_start` lead-in, swarm
desync) and `sprite_death.gd` (`SpriteDeath`: one-shot at a world position, static cache,
`prewarm()`). Parent a one-shot to the **room**, not the dying entity; **prewarm at spawn**, never on
the death frame. The write-time hook checks every `.gd` edit.

**Unity 6** — pack a sheet, then emit the editor builder:

```bash
node .playdreams/scripts/jen-frames-atlas.mjs --frames art/anim/<name> --out <Unity>/Assets/Art/Anim \
  --name <name> --fps <fps> [--one-shot] [--event-frame N]
node .playdreams/scripts/emit-unity-sprite-anim.mjs <Unity>/Assets/Art/Anim/<name>.sheet.json --root .
```

Then via the unity MCP: refresh assets → run menu `PlayDreams/Sprite Anim/Build <Name>`. Looping
needs **no script** (the AnimatorController's `loopTime`); only the one-shot uses the emitted
`PlayDreams.SpriteOneShot`. This is sprite animation, not UI — introduce no UGUI.

**Web/Phaser is a KNOWN GAP** — the cleaned frames and the convention apply, but there is no bundled
playback component. Say so rather than improvising one silently.

### 7. Verify + record

- **Godot:** `node .playdreams/scripts/godot-import.mjs` `--expect <imported art dir>` → `boot-smoke` → `run-capture.mjs` → Jen verdict
  vs `art-direction.json`. **Unity:** `unity-validate` → `unity-playmode-smoke` → `unity-capture`.
- A still cannot prove motion — if the clip is a feel beat, burst-capture and run `motion-verdict.mjs`
  (see `vfx-plan-generation`, "Verifying the juice"): `static` means it never played.
- Watch for the three tells: **jitter** (registration), **shimmer** (palette), **size-pop on clip
  swap** (cross-clip registration).
- Add `art/anim/*_src/*` to the Godot export preset's `exclude_filter`, or `all_resources` bundles
  every raw frame into the build.
- Set `assetMapping.<category>.method = "video-to-frames"` in `art-direction.json` (Jen single-writes
  it) so the method is recorded where the rest of the art routing lives.

## Guardrails

- **Never present this in the art-source ask.** It is a method under GenAI, like `procedural-bake`.
- **Never initiate a video generation** — no backend, no budget line. The clip is user-supplied.
- **Never claim the pipeline can fix a bad source.** Camera drift, a clipped prop, a scene change:
  regenerate.
- **Never hand-derive the registration or event-frame math** — call the functions.
- **Never overwrite an approved asset.** Surface a refinement as a separate sample.
- **Look at the output.** Most failures in this pipeline are obvious in the image and invisible in
  the log.

## Checklist

- [ ] ffmpeg preflight reported, with the install hint if missing
- [ ] Source generated on flat magenta, centered, still camera
- [ ] Extracted at game fps (8/12/15/18), contiguous from `f_001.png`
- [ ] Matte mode chosen deliberately (`keep_main` vs `--keep-all`) against the prop question
- [ ] Palette snapped if the subject shimmers; shared reference across the character's clips
- [ ] Registered against the idle — numbers reported, not eyeballed
- [ ] Loop window picked by the human in the Companion; the reply acked
- [ ] Playback wired for the project's engine; runtime gate + capture green
- [ ] `art-direction.json` records the method; raw frames excluded from the export
