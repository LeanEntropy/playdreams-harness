<!-- on-demand: Turn a user-supplied AI video clip into a registered sprite-frame animation (Godot + Unity). Read when a character/entity needs an animated loop, attack or death sequence rather than a static pose. -->
# Video → frames — the sprite-animation production method (Jen)

A **production METHOD inside the GenAI art source**, not a fourth art source. It converts a
user-supplied AI-generated video clip (Omni / Sora / Kling / ElevenLabs) into a clean, registered,
in-engine **sprite-frame animation**. It surfaces as `assetMapping.<category>.method =
"video-to-frames"` in `art-direction.json` — sibling to `"procedural-bake"` — and it must **NEVER**
appear in the three-way art-source ask (asset-bank / web CC0 / GenAI). Same product model as
`jen-bake-surfaces.mjs`: route it per category, not globally. One project can generate its
characters, bake its ground, and buy its UI.

**Jen never initiates a video generation and never spends on one.** The clip is something the user
already has, generates externally, or generates in **Art Studio's Generate modal** (the Sprites page) — a
user-clicked, budget-capped spend. She asks for the clip (with the Step-0 prompt rules below) and
processes what comes back.

Art Studio's video models (picked in the modal; each take is image-to-video from the subject's
**primary reference image**, on the forced magenta ground):

| Model | Key | Clip | Price | Frames |
|---|---|---|---|---|
| Gemini Omni 1.2 Flash | `GEMINI_API_KEY` | 3/4/5/6/8/10 s, 720p, 16:9 or 9:16, 24 fps | $0.26 to $0.75 reserved, about $0.07/s real | start, optional end |
| Wan 2.2 (RunComfy) | `RUNCOMFY_TOKEN` | 5 s, 480p, aspect follows the reference, 30 fps | $0.13/clip | start only |

Wan 2.2 is the cheaper choice for sprite motion and has produced strong loops in field use. A missing
key is refused before anything is reserved; a subject with no primary reference is refused too.

Built in Node on the harness's zero-dependency primitives: **no Python, no pip, anywhere in this
path.**

## When to use it — and when not to

**USE when** a character or entity needs an **animated sequence** — an idle/walk/hover loop, an
attack, a death burst — *and* the source is an AI-generated video the user supplies.

**DO NOT use for:**

| Instead of this | Use | Why |
|---|---|---|
| a static single-pose sprite | `jen-generate.mjs` (add `jen-remove-bg.mjs` only when it reports `needsBgRemoval` — flat-key backends and non-generated art; the `openai` native-alpha path must NOT be keyed) | one image needs no frame pipeline |
| ambient / procedural motion — particles, breathing, screen shake, UI juice | the zero-dep `_draw`/`_process` VFX recipes (`_godot-vfx-effects.md` / `_unity-vfx-effects.md`) | **this remains the default for anything that is not a painted character.** Code motion needs no art, no memory, and no import step |
| hand-painted frames on a non-magenta background | a per-image background removal pass | the chroma key here is a **hard magenta key**. It will fail on a painted/mottled/photographic background — silently keying nothing, or eating the subject |

## The honest ceiling

Say these out loud rather than discovering them in-engine:

- **Hard chroma-key only.** Magenta `#FF00FF` (tunable thresholds), no soft matte, no alpha
  estimation. A background that isn't a flat key colour is out of scope. After the matte, a
  **rim despill** (`lib/defringe.mjs`, shared with `jen-remove-bg.mjs`) runs before the downscale:
  it despills key-cast pixels in a 2 px edge band (canvas border included) and in soft glows,
  recolours a black semi-transparent rim from the art beside it, and leaves colours the opaque art
  already uses alone — a pink subject on a magenta key keeps its pink.
- **Drift correction is post-hoc and opt-in.** `jen-frames-check.mjs --align <outDir>` shifts
  frames to one grounded baseline and one body centre (`--rows each` for grounded loops such as
  idle and walk; a jump keeps one row so its arc survives) and reports before/after spreads. It
  cannot fix a camera that zooms or rotates; a still camera at generation time is still the defence.
- **It cannot rescue a bad source clip.** Wrong framing, a clipped prop, a scene change mid-clip:
  regenerate, don't post-process.
- **Web/Phaser is a KNOWN GAP.** Godot and Unity both get playback (below). The web lane gets the
  frame convention and the cleaned PNGs but no bundled playback component — wire it by hand.

## The five moves

**extract → matte → register → pick the loop → wire it up.** Most failures live in *matte* and
*register*, and each has one visible symptom:

| Symptom in-game | Cause | Stage that fixes it |
|---|---|---|
| pink/green halo around the sprite | the key only caught pure background, not its anti-aliased fringe | generous key + rim despill + premultiplied downscale |
| edges shimmer or "boil" frame to frame | RGB downscaled without alpha weighting | premultiplied BOX downscale |
| the whole subject subtly changes colour each frame | the model re-tinted it per frame | palette snap |
| a dark bar or stray specks survive | near-neutral background no colour key catches | `keep_main` |
| **a held prop vanished** | `keep_main` dropped it — it keys apart from the body | `--keep-all` |
| the animation jitters | registration drift within the clip | still camera at generation time |
| the character pops in size when the clip changes | cross-clip registration | `jen-frames-register.mjs` |

### Step 0 — the source clip (ask for these, they make cleanup nearly free)

- **Flat magenta `#FF00FF` background.** Far from skin, wood and foliage, so it keys with no halo.
  Green fights green art.
- **"still camera, subject centered, no camera movement, no scene change"** — this is what keeps
  every frame registered.
- **"hard dark outline, no anti-aliasing on the silhouette edge"** for pixel art.
- For loops: **"subtle, seamless loop"**. If the subject holds a prop, say so and ask for it fully
  in frame — a prop clipped by the frame edge cannot be matted cleanly.
- **Room to move.** When the clip starts from a start image, check it before generating:
  `node .playdreams/scripts/jen-video-to-frames.mjs --check-start <start.png>` fails unless every
  side has at least 25 % empty margin (transparent or magenta). Swings, steps and throws grow outward
  from the start pose; a subject that already crowds an edge produces a clip with clipped limbs.
- **Throws: use the near limb.** A throw from the arm on the far side of the body (away from the
  camera) hides the release behind the torso. The object appears from nowhere mid-flight, the
  release frame cannot be picked, and the hand-to-object handoff never reads in-game. Ask for the
  throw with the camera-side arm, or turn the character so the throwing arm faces the camera.
- **Two-handed weapons: state the arm count before the weapon.** Run takes made with Google's earlier model Veo
  tended to grow a third, pumping arm. Write "two arms, both on the weapon" ahead of the weapon
  in the prompt, and grade every frame for a third hand. Prefer a Wan loop pinned at both ends (same
  first and last frame): it came out clean.

### ffmpeg — the one external dependency, always preflighted

Every other stage is pure JS in this repo. ffmpeg is not optional and is never assumed:

```bash
node .playdreams/scripts/jen-frames-ffmpeg.mjs      # [V] ffmpeg: <path> / [X] + per-OS install hint
```

Discovery order: `FFMPEG_BIN` → PATH → the known install locations for the OS (Windows: winget
shims, Chocolatey, Scoop, `C:\ffmpeg\bin`, `%ProgramFiles%\ffmpeg\bin`; macOS: Homebrew including
Apple-silicon `/opt/homebrew`; Linux: `/usr/bin`, `/usr/local/bin`, `/snap/bin`). It **fails closed**
with an actionable hint (`winget install --id Gyan.FFmpeg -e` / `brew install ffmpeg` /
`sudo apt install ffmpeg`) — it never proceeds pretending the tool is there. Every invocation goes
through `execFileSync` with an **argument array**, so a path containing spaces is passed verbatim.

### Steps 1–2 — extract and clean

```bash
node .playdreams/scripts/jen-video-to-frames.mjs --video <clip.mp4> --out <frames_dir> --fps 12 --maxdim 260
node .playdreams/scripts/jen-video-to-frames.mjs --frames <raw_dir> --out <frames_dir> --keep-all
```

Game animation runs at **8–18 fps**, not 24/30: 8 ambient, 12 walk/run, 15–18 death/fast attack.
Higher just costs memory and reads uncannily smooth.

**Pick the matte mode deliberately — this is the decision that matters.** Default `keep_main` keeps
only the largest connected blob; `--keep-all` removes magenta plus the border-connected black
letterbox and keeps everything else. `keep_main` is stronger but **drops anything that keys apart
from the body**. If a prop disappeared, that is always why.

Kill inter-frame tint drift with `--palette-ref <sprite.png> --palette-n 24`; snapping several clips
of one character to the **same** reference is how they keep looking like the same character. Tune the
key with `--rmin/--bmin/--gdiff` if magenta survives or a highlight gets eaten.

**Always open two or three cleaned frames** — first, middle, last — before wiring anything. Most
failures here are visible instantly and invisible in a log.

### Step 3 — register it (code, not arithmetic-by-hand)

`jen-frames-register.mjs` implements the whole thing; do not re-derive it in prose:

- `bodyBox()` measures the **BODY, not the silhouette** — a raised arm or an out-held prop inflates
  the bounding box, and correcting for *that* makes the character visibly shrink.
- `clipScaleFor()` — size match against the idle (the idle is always the reference).
- `feetCentroid()` + `offsetXFor()` — position match on the **ground contact**, not the bbox centre.
- `feetAnchorOffsetY()` — feet-anchors a centred one-shot sheet so the corpse neither floats nor sinks.
- `registrationFor(clipFrame, idleFrame)` returns all of it at once, with the measurements.

Measurements are in pixel-index space, so expect a sub-pixel residual: **verify numerically, then
tune ±2px by eye in-engine.** Back up any file you overwrite.

### Step 4 — the human picks the loop (Companion, blocking)

Don't guess where a loop starts and ends. Publish the frames as a Companion page and let the
director scrub them:

```bash
node .playdreams/scripts/jen-frame-picker-publish.mjs --frames <frames_dir> --clip <id> \
  --context "<what it is + where it goes>" --fps 12 [--attack] --notify
node .playdreams/scripts/jen-frame-picker-publish.mjs --read art-frame-picker-<id>   # the answer
```

Jen owns the `art-*` companion partition, so the session is `art-frame-picker-<clip>`; mode is
`playtest` because that is the one session mode whose renderer emits a `play` block (the embedded
scrubber) beside `questions`. **Publish this one WITH `--notify`** — unlike the non-blocking
`art-vfx-plan` / `art-ui-templates` offers, the pipeline genuinely cannot continue until the human
answers. The answer returns through the normal **reply inbox**, keyed by question id
(`loop-in` / `loop-out` / `pingpong` / `event-frame`) — there is no token to paste.

The same widget is the contact sheet: for an attack clip, pass
`--attack` and the director parks on the frame the action **commits** (the object leaves the hand)
and reads the number straight off the counter. If a number is instead read off the **source video**,
remap it by fraction with `remapEventFrame()` — never copy the raw index; a 24fps source frame is
not a 12fps clip frame.

Apply the pick with `trimsForLoop()` → re-run the cleaner with `--trim-first/--trim-last`.
`pingpong=yes` is **baked as frames** (`--pingpong`, N → 2N−2, both endpoints excluded on the way
back), never as a playback flag — frame players run forward only.

The seam is measured, not eyeballed: `jen-frames-check.mjs --frames <dir> --in N --out M` passes
when the wrap delta is at or below the mean step inside the window. `--suggest` proposes windows.

The same run prints the **motion profile** in figure pixels (a whole-frame delta hides a small
figure): per-frame figure bbox and centroid (`--profile-json <out>` writes them), the amplitude of
each bbox edge and of the centroid (a knee pump shows as `top` travel), the median frame step, and
the loop-closure distance (last frame's figure vs the first's: max of centroid shift and largest
edge shift). With `--in/--out` the closure is graded: it **fails** when it exceeds both
`--max-loop-gap` (default **8 px**) and `--loop-gap-ratio` (default **2**) x the median step. Both
defaults are heuristics, not measured from footage — override per clip. Without a window the
closure is reported, not judged (a one-shot does not wrap). "Figure" = alpha > 0 after the magenta
key; an unmatted opaque frame, an empty frame, or a missing/unreadable frame is `unverifiable`,
never a pass (`--no-profile` skips the profile).

### Step 5 — wire it up (this is where the engines fork)

Everything above is engine-agnostic and ends at `f_001.png, f_002.png, …`.

**Save a sprite record.** Once the frames are final, save them as a sprite record
(`studio_sprite_adopt` / `studio_sprite_save`, or Open in Sprites on the clip): the committed bundle
`art/sprites/<id>/` holds the frames, per-frame durations, the source clip with in/out and its
prompt, and later exports. Re-sample or re-export from it instead of re-extracting
(`_art-studio.md` section 7b).

**The frame convention (all engines):** load `f_001.png`, `f_002.png`, … **until one is missing**.
No animation resource to maintain — add frames and they animate, remove them and it degrades to a
still. That drop-in property is why numbering must be **contiguous from 001**: a gap silently
truncates the animation, and an empty folder must fall back cleanly (which is what lets you wire the
logic *before* the art exists).

**Godot** consumes the folder directly. Copy the two bundled players into the game
(`<gameDir>/scripts/fx/`) and set their exports:

| Template | Class | For |
|---|---|---|
| `.playdreams/code-templates/sprite_loop.gd` | `SpriteLoop` | looping frames — rest frame, lead-in (`loop_start`), per-instance swarm desync, reduce-motion aware |
| `.playdreams/code-templates/sprite_death.gd` | `SpriteDeath` | one-shot at a world position that frees itself — static cache + background `prewarm()` |

Three Godot traps: parent a one-shot to the **room**, not the dying entity (it is about to
`queue_free()`); the spawn position offset **is** registration; and **prewarm a death sheet at
spawn** — loading a 70-frame set on the frame something dies measured 219 ms (13 dropped frames), and
Godot's resource cache hides it after the first kill, which is exactly why it gets misdiagnosed as a
particle problem.

> The write-time GDScript hook reports one **warning** on each template —
> `security/resource-load-variable`, for `load(<computed path>)`. That is **inherent and correct**:
> load-until-missing discovers the sequence at runtime, which `preload` cannot express. Both files
> validate with **0 errors**. Don't "fix" it into a `preload` — that would delete the drop-in
> property the whole convention is built on. The paths are engine-internal, never user input.

**Unity 6** does not want 70 loose textures — its native unit is a sliced sheet driven by an
AnimationClip. Pack, then emit (the packer refuses a folder with a numbering gap, a duplicate or an
unnumbered PNG — fix it with `jen-frames-check.mjs` first):

```bash
node .playdreams/scripts/jen-frames-atlas.mjs --frames <frames_dir> --out <Unity>/Assets/Art/Anim \
  --name <clip> --fps 12 [--one-shot] [--event-frame N]
node .playdreams/scripts/emit-unity-sprite-anim.mjs <Unity>/Assets/Art/Anim/<clip>.sheet.json --root .
# then, via the unity MCP: refresh assets -> run menu `PlayDreams/Sprite Anim/Build <Clip>`
```

This follows the established Unity emitter convention (`emit-unity-ugui` / `emit-unity-uitoolkit`):
the emitter writes a **deterministic editor builder**, and the editor produces the assets — a grid
slice via the Unity 6 `ISpriteEditorDataProvider` (point-filtered, no mipmaps, uncompressed, centre
pivot), an `AnimationClip` binding `SpriteRenderer.m_Sprite` at the contract fps, and an
`AnimatorController`. **Looping needs no script in Unity** — `loopTime` on the clip does it, so there
is no MonoBehaviour mirror of `SpriteLoop`. Only the one-shot needs code: the emitted
`PlayDreams.SpriteOneShot` component (play at a world position, feet-anchor offset, hold-last, then
free). The Unity path also dissolves the load hitch for free — one texture instead of N. Sprite
animation is **not UI**, so this introduces no UGUI; the project's UI stays UI Toolkit.

## Verify

- Look at the actual cleaned frames: no pink rim, no stray specks, prop intact. To measure the rim
  rather than eyeball it, `castFraction(rgba, w, h, { key })` in `lib/defringe.mjs` returns the
  share of outline pixels still key-cast. The tests use 5 % as a heuristic threshold on their
  fixtures; it is not an established quality bar, so read the number alongside the frames.
- Re-running the cleaner into the same folder rewrites frames in place and keeps their Godot
  `.import` sidecars, so UIDs (and every scene that references them) survive. Only frames past
  the new count are deleted, with their sidecars.
- In-engine motion check on a small figure: `motion-verdict.mjs <pngs…> --auto-bbox` (or
  `--crop x,y,w,h`) scores motion inside the figure box. Whole-frame scoring dilutes a figure
  covering a few percent of the screen into a false `static`.
- Play it in-engine and watch for **jitter** (registration), **shimmer** (palette), **size-pop on
  clip swap** (cross-clip registration).
- Clean is not right: judge the REGISTERED frames on ART_ETHOS § Character and animation frames
  (orientation, contact, anatomy, clipping, attachment, consistency). The cycle is its own review
  scope — the approved still it came from does not carry over (`jen-verdict.mjs --scope cycle`).
- Attack clips: frame-step and confirm the spawned object leaves the hand on the same frame the
  *painted* one does. More than ~2 frames off reads as a delay.
- **Godot:** `node .playdreams/scripts/godot-import.mjs` `--expect <imported art dir>` so `.import` sidecars exist before you play
  (it reports any new `.import` outside `--expect`), then
  the normal `boot-smoke` → `run-capture.mjs` → Jen verdict loop.
- **Unity:** `unity-validate` (0 console errors) → `unity-playmode-smoke` → `unity-capture`.
- **Export size:** Godot's `all_resources` export bundles every imported texture, raw frames
  included. Keep raw/source frames in a clearly-marked `*_raw/` / `*_src/` folder and add it to the
  export preset's `exclude_filter`, or the build balloons with art that never ships.

## Provenance

`jen-video-to-frames.mjs` registers the extracted frames as one set record in the art registry. A
clip made outside Art Studio is registered first with
`art-studio.mjs register --origin generated --file <clip>`. Registry, CLI and Gallery:
`_art-studio.md`.

## Attribution

Seam, frame-order and drift checks: method from scenario-labs/skills skills/scenario-sprite-animation (MIT, (c) 2026 Scenario).
