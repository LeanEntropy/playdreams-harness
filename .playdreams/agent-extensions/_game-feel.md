<!-- on-demand: Game feel: sizes, lengths and order of hit freeze, shake, squash, springs, sparks and flashes, with flash safety and reduced motion. Load when planning, building or reviewing effects, or tuning a jump, in any engine. -->
# Game feel: effects on hits, jumps and menus

An effect tells the player that something happened and how much it mattered. Jen plans which moment
gets which effect (`vfx-plan-generation`); this page says how strong, how long, in what order and how
to build it. Values are starting points to tune by eye. **S** = from the source listed at the end,
**O** = our own.

## When to use one, and when not

- **Do** mark what the player caused: a hit, a landing, a pickup, a win.
- **Size follows importance.** If every hit is big, none is. Most hits are small: sound, a little
  squash, a few sparks. No freeze, no shake.
- **Don't** freeze or shake for something that happens more than about twice a second, for an event the
  player did not cause, in the middle of precise aiming or reading, or in online play with a shared
  clock (freeze only the two characters there, on screen).
- **Fix the control first.** Late input, a slow jump or an unfair hit box are not cured by effects.

## Sizes

Pixels are for a screen whose shorter side is 720 pixels. Frames are at 60 per second.

| Effect | Small hit | Normal hit | Big hit | From |
|---|---|---|---|---|
| Hit freeze | none | 30-50 ms (2-3 frames) | 70-100 ms (4-6 frames) | S1: 50 ms dash, 100 ms explosion launch. O: the split |
| Shake, distance | 0-2 px | 4-6 px | 10-16 px, never over 20 | S2: 20 px ceiling. O: the sizes |
| Shake, tilt | none | up to 0.5° | up to 1.5° | O |
| Shake, length | up to 0.1 s | 0.2 s | 0.4 s | O |
| Squash against a surface | 90% deep, 111% wide | 75%, 133% | 60%, 167% | S1: landing to 40% high, 160% wide. O: milder |
| Stretch in fast flight | none | up to 115% | up to 130% | S3: 130% at top speed |
| Back to normal shape | 0.1 s | 0.15-0.25 s | 0.25-0.35 s | S1: about 0.23 s from 60%. O: the split |
| Sparks | 3-5 | 5-8 | 15-20 | S3: 5 for a ball, 20 for a paddle. O: each lives 0.3-0.6 s |
| Flash | none | brighten the object once | brighten the object once | O |
| Sound pitch change | ±5% | ±5% | ±5% | O. The same sound at most every 50 ms |

- **Freezes never add up:** when two overlap, the longer one counts. Fighting games go longer, 9-15
  frames for 5-15% damage (S4), and freeze only the two fighters.
- **Shake is smooth and fades to zero.** A new random position on every frame looks like a fault.
  A small hit never cuts off a big shake, and shakes never add up.
- **Squash keeps the area:** width = 1 / depth. Flatten along the direction of the hit, with the pivot
  at the point of contact.

| Movement | Value | From |
|---|---|---|
| Spring speed | 4-6 swings per second for things the player moves; slower for heavy things | O |
| Spring damping | 0.4 bouncy (25% past the goal), 0.6 lively (9%, the default), 1.0 exact (0%) | calculated |
| Menu feedback | 100 ms for small things, 200-300 ms for panels, a little faster when closing | S5 |
| Button pop | 10% past its size, then settle: the "back" curve (`_easing-functions.md`) | S6 |

## Order within one hit

1. **At once:** freeze, squash, brighten, sound.
2. **During the freeze:** the shake runs and the sparks start. The object stays flat.
3. **The freeze ends:** the object springs back and play continues.
4. **Everything is exactly at rest**, also after ten quick hits.

A freeze slows the engine's clock, so the shake must run on a clock that **ignores the freeze**. An effect must remember the
**resting** position, size and colour: during another effect the current value is not the resting one.
Reading the current value as "home" is the most common bug here, and leaves the view off centre.

## Safety and reduced motion (every game)

- **At most 3 flashes in any second** (S7), all effects together where they are close to each other.
  This includes the blinking after a hit: 3 blinks a second.
- **Never flash the whole screen.** From about 20% of the screen a flash is a risk; strong red is worse (S8).
- **The player can turn shake off** (S9). Offer one "reduced motion" switch in the settings, start from
  the device setting, and remember the choice.
- **With reduced motion on:** no shake, tilt, zoom or slow motion; squash at half strength; springs
  without overshoot; no blinking, hold a paler colour instead. Keep sound, colour and the hit freeze,
  so hits still register.
- **Never call a game "epilepsy safe".** No game can promise that (S10).

## Building it

### Godot

Recipes (`get_system_recipe <id>`); `_godot-vfx-effects.md` routes the rest.

| Effect | Use |
|---|---|
| Shake | `screen-shake`: `ScreenShake.play(camera, 5.0, 0.2)`. The only shake in the game. Tilt needs `ignore_rotation` off |
| Freeze, flash, sparks | `vfx-manager`: `VFX.freeze_frame(0.04)`, `VFX.flash_white(sprite)`, `VFX.spawn_particles(pos, color, 6)` |
| Squash, pop | `juice-animation-catalog`: `Juice.squash(sprite, 0.75, normal)`, `Juice.bounce(label)` |
| Spring | `spring-property-effect`: `SpringProperty.kick(self, button, "scale", Vector2(0.1, 0.1))` |

- `modulate` multiplies: white changes nothing, values above 1 brighten.
- Steps on one property belong in one tween without `set_parallel(true)`. A menu tween that must run
  during a freeze needs `set_ignore_time_scale(true)`.
- Reduced motion: the recipes read an autoload `Settings` with `var reduce_motion: bool`, and without it
  the device setting. In your own code ask `ScreenShake.motion_reduced()`.

### Unity

| Effect | Use |
|---|---|
| Shake | `CameraShake2D` (`scenario-unity-2d`): `Shake(amplitude, seconds)` in world units: pixels / 720 × 2 × `orthographicSize`. `pixelsPerUnit = 0` unless it is pixel art. With Cinemachine 3 use an Impulse Source and Listener |
| Freeze | `HitStop.Request(0.04f)` from the same skill. The longest request counts |
| Squash, pop | DOTween on a child that holds only the picture, so the collider keeps its size. Before a new one, `DOKill()` and set the saved resting scale. Normal update (not unscaled) keeps it flat during the freeze |
| Flash | `SpriteRenderer.color` multiplies, so white changes nothing. Swap to one shared material that draws white, for 90 ms |
| Sparks | One `ParticleSystem` per effect with `Emit(count)`. Never VFX Graph on web or phones |

Reduced motion: a setting of your own; `CameraShake2D.Multiplier = 0`, leave `HitStop.Multiplier` at 1.

### Phaser

The `phaser-vite` starter has all of it: `src/systems/feel.ts`, sizes in `TUNING.feel`.

- `feel.hit("normal", sprite, normal)` does the freeze, shake, squash and flash. Add sparks and sound.
- `feel.update(deltaMs)` once per frame returns the time that is not frozen. Give that to the game's
  clock. With Arcade Physics instead of the starter's own clock, pause and resume `this.physics.world`.
- `Spring` (`src/core/spring.ts`) for anything else that swings.
- Reduced motion: `reducedMotion()` and `setReducedMotion(on)` in `src/core/motion.ts`. Key M switches it.
- `cameras.main.flash()` lights the whole screen, and `cameras.main.shake()` jumps at random without
  fading. Use `Feel` instead.

### three.js

The `threejs-vite` starter has a shake that fades out (`rig.shake("normal")`, sizes in world units in
`TUNING.feel`), a flash on the player (`arena.flashPlayer()`) and the same reduced-motion switch as Phaser.
Brighten with `emissiveIntensity`, not a full-screen overlay. It has no hit freeze: hold back the time given
to the sim, as in Phaser's `feel.ts`. The starter's `spring.ts` for Phaser works here too: copy it.

## On phones

- **Sparks:** reuse one emitter per effect and keep all effects together under about 150 live particles
  (O). Big soft additive sprites cost more than many small ones: each pixel is drawn again and again.
- **No full-screen shader for one hit.** Brighten the object instead.
- **Nothing new at the moment of a hit:** load textures and create emitters when the level starts.
- **Slow frames:** movement must follow real frame time, never "one step per frame", or a spring runs at
  double speed on a 120 Hz phone. Measure on a real mid-range phone, not in the editor.
- **Small screens:** a finger covers the hit. Put the sound and the sparks where the eye is, and keep text
  still during a shake.

## Preset: platformer

| Setting | Value | From |
|---|---|---|
| Late jump after leaving a ledge | 100 ms, never under 50 ms | S1; S11: at least 50 ms, 130 ms "feels great" |
| Early press before landing | 100 ms | O |
| Float at the top of the jump | half gravity while the button is held and the player moves slowly up or down | S1 |
| Take-off shape | 60% wide, 140% high | S1 |
| Landing | squash by fall speed: small step, normal jump, big fall from the table. Pivot at the feet | O |
| Landing dust | 3-5 puffs; a big fall 8 and a normal shake | O |
| Taking a hit | normal hit; dying: big hit | O |

No freeze and no shake on ordinary jumps and landings. Late and early jumps in Godot:
`coyote-time-jump-buffering`. The float replaces its gravity line:

```gdscript
var slow := absf(velocity.y) < absf(jump_velocity) * 0.35 and Input.is_action_pressed("jump")
velocity += get_gravity() * (0.5 if slow else 1.0) * delta
```

## Preset: ball and paddle

| Moment | Effects (all O unless marked) |
|---|---|
| Ball in flight | stretch along its path by speed, up to 130% (S3); a short fading trail |
| Ball on a wall | small hit: 90% squash along the wall's normal, 3-5 sparks |
| Ball on the paddle | normal squash of the ball; the paddle dips 6-8 px and springs back; 5-8 sparks; no freeze |
| Brick breaks | small hit; brick pieces fall and fade in 0.4 s; the sound rises a little with each brick in a row, back to normal at the paddle |
| Last brick, or a special one | big hit: 90 ms freeze, 12 px shake, 15-20 sparks |
| Ball lost | normal shake, no flash; then half a second of calm before the next ball |

The paddle's collision shape never squashes: only the picture does. Keep the ball the brightest thing.

## Four checks when the effects are in

Advice for the review, never a gate. The steps are in `vfx-plan-generation`, "Verifying the juice".

1. Can you still read the game in the busiest second?
2. Do small hits stay small next to a big one?
3. Does everything return to rest after ten quick hits?
4. Does the game work, and do hits still register, with reduced motion on and the sound off?

## Sources

- S1 Celeste, published player code: <https://github.com/NoelFB/Celeste/blob/master/Source/Player/Player.cs>
- S2 Bevy 2D shake example: <https://docs.rs/bevy/0.17.3/src/2d_screen_shake/2d_screen_shake.rs.html>
- S3 Juicy Breakout: <https://github.com/grapefrukt/juicy-breakout>
- S4 Hitlag in Smash Ultimate: <https://www.ssbwiki.com/Hitlag>
- S5 Animation length, Nielsen Norman Group: <https://www.nngroup.com/articles/animation-duration/>
- S6 Easing curves: <https://github.com/ai/easings.net/blob/master/src/easings/easingsFunctions.ts>
- S7 WCAG 2.3.1: <https://www.w3.org/WAI/WCAG22/Understanding/three-flashes-or-below-threshold.html>
- S8, S9 Xbox accessibility guidelines 118 and 117: <https://learn.microsoft.com/en-us/gaming/accessibility/xbox-accessibility-guidelines/118>, <https://learn.microsoft.com/en-us/gaming/accessibility/xbox-accessibility-guidelines/117>
- S10 Game Accessibility Guidelines: <https://gameaccessibilityguidelines.com/avoid-flickering-images-and-repetitive-patterns/>
- S11 The late jump: <https://www.gamedeveloper.com/design/game-feel-tips-i-the-ghost-jump>
