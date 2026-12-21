<!-- on-demand: Load when choosing an easing/interpolation curve for any tween/animation/juice work in any engine. -->
# Easing Functions Reference

Easing curves shape *how* a value moves from A to B over time — not just that it moves. The same
~30 curves (the Robert Penner set, cataloged at [easings.net](https://easings.net/)) are standard
across engines: pick by the **feel** you want (snappy, floaty, playful, mechanical), not by engine.
`x` below is normalized progress (0 to 1); each formula returns eased progress.

## Catalog

Grouped by family. `In` = accelerates from rest (slow start). `Out` = decelerates to rest (slow
finish). `InOut` = both — slow start and finish, fast middle.

### Linear (no easing)
| Name | Feel / when to use | cubic-bezier |
|---|---|---|
| `linear` | Constant speed, no acceleration — mechanical/robotic. Loading bars tied to real progress, rotating loaders. Avoid for organic character/UI motion — reads as lifeless. | `cubic-bezier(0,0,1,1)` |

Formula: `f(x) = x`

### Sine — gentlest curve in the set
| Name | Feel / when to use | cubic-bezier |
|---|---|---|
| `easeInSine` | Barely-there acceleration — subtle exits that don't want to feel abrupt. | `cubic-bezier(.12,0,.39,0)` |
| `easeOutSine` | Soft, gentle settle — understated UI-in, ambient motion. | `cubic-bezier(.61,1,.88,1)` |
| `easeInOutSine` | Smooth symmetric ease — camera pans, breathing/idle loops. | `cubic-bezier(.37,0,.63,1)` |

Formulas: In `1 - cos(x*PI/2)` · Out `sin(x*PI/2)` · InOut `-(cos(PI*x) - 1) / 2`

### Quad
| Name | Feel / when to use | cubic-bezier |
|---|---|---|
| `easeInQuad` | Gentle accelerating start — exits that speed away without feeling harsh. | `cubic-bezier(.11,0,.5,0)` |
| `easeOutQuad` | Gentle decelerating stop — safe general-purpose default for UI moves. | `cubic-bezier(.5,1,.89,1)` |
| `easeInOutQuad` | Smooth general-purpose ease — reasonable default when nothing else is specified. | `cubic-bezier(.45,0,.55,1)` |

Formulas: In `x^2` · Out `1 - (1-x)^2` · InOut piecewise (`2x^2` below 0.5, mirrored above)

### Cubic
| Name | Feel / when to use | cubic-bezier |
|---|---|---|
| `easeInCubic` | Stronger accelerating start than Quad — exits with more energy. | `cubic-bezier(.32,0,.67,0)` |
| `easeOutCubic` | Snappier decelerating stop than Quad. | `cubic-bezier(.33,1,.68,1)` |
| `easeInOutCubic` | The workhorse — smooth, general-purpose, reads as "professional" for camera/UI moves. | `cubic-bezier(.65,0,.35,1)` |

Formulas: In `x^3` · Out `1 - (1-x)^3` · InOut piecewise (`4x^3` below 0.5, mirrored above)

### Quart
| Name | Feel / when to use | cubic-bezier |
|---|---|---|
| `easeInQuart` | Sharp accelerating start — fast wind-up before a launch. | `cubic-bezier(.5,0,.75,0)` |
| `easeOutQuart` | Sharp, decisive stop — confident settle. | `cubic-bezier(.25,1,.5,1)` |
| `easeInOutQuart` | Strong smooth motion — dramatic transitions with more punch than Cubic. | `cubic-bezier(.76,0,.24,1)` |

Formulas: In `x^4` · Out `1 - (1-x)^4` · InOut piecewise (`8x^4` below 0.5, mirrored above)

### Quint
| Name | Feel / when to use | cubic-bezier |
|---|---|---|
| `easeInQuint` | Very sharp accelerating start — explosive launch. | `cubic-bezier(.64,0,.78,0)` |
| `easeOutQuint` | Very sharp, hard stop — precise, high-energy settle. | `cubic-bezier(.22,1,.36,1)` |
| `easeInOutQuint` | Extreme accelerate/decelerate — big dramatic transitions, use sparingly. | `cubic-bezier(.83,0,.17,1)` |

Formulas: In `x^5` · Out `1 - (1-x)^5` · InOut piecewise (`16x^5` below 0.5, mirrored above)

### Expo
| Name | Feel / when to use | cubic-bezier |
|---|---|---|
| `easeInExpo` | Near-instant hold then explosive launch — charge-up effects. | `cubic-bezier(.7,0,.84,0)` |
| `easeOutExpo` | Snappy settle — arrives fast, eases to a crisp stop. Great default for UI-in. | `cubic-bezier(.16,1,.3,1)` |
| `easeInOutExpo` | Dramatic accelerate-then-decelerate — big reveal transitions, scene changes. | `cubic-bezier(.87,0,.13,1)` |

Formulas: In `x==0 ? 0 : 2^(10x-10)` · Out `x==1 ? 1 : 1 - 2^(-10x)` · InOut piecewise on `2^(±20x∓10)`

### Circ
| Name | Feel / when to use | cubic-bezier |
|---|---|---|
| `easeInCirc` | Slow start, sharp final acceleration — builds tension before release. | `cubic-bezier(.55,0,1,.45)` |
| `easeOutCirc` | Sharp initial burst, smooth glide to stop — arrival-with-impact feel. | `cubic-bezier(0,.55,.45,1)` |
| `easeInOutCirc` | Strong, muscular accelerate/decelerate — heavy-object motion. | `cubic-bezier(.85,0,.15,1)` |

Formulas: In `1 - sqrt(1-x^2)` · Out `sqrt(1-(x-1)^2)` · InOut piecewise on the same circle arcs

### Back — overshoot family
| Name | Feel / when to use | cubic-bezier |
|---|---|---|
| `easeInBack` | Pulls back before advancing — anticipation/windup before an action. | `cubic-bezier(.36,0,.66,-.56)` |
| `easeOutBack` | Overshoots the target then settles back — the classic "pop" for UI-in / collectible grabs. | `cubic-bezier(.34,1.56,.64,1)` |
| `easeInOutBack` | Anticipation on entry, overshoot on exit — playful bounce-in/bounce-out transitions. | `cubic-bezier(.68,-.6,.32,1.6)` |

Formulas (`c1 = 1.70158`, `c3 = c1+1`, `c2 = c1*1.525`): In `c3*x^3 - c1*x^2` · Out `1 + c3*(x-1)^3 + c1*(x-1)^2` · InOut piecewise on `c2`

### Elastic — spring/oscillation family (no bezier equivalent)
| Name | Feel / when to use | cubic-bezier |
|---|---|---|
| `easeInElastic` | Oscillates before committing to motion — cartoonish charge-up. | n/a — piecewise |
| `easeOutElastic` | Springs past the target and wobbles to rest — bouncy, toy-like feedback. | n/a — piecewise |
| `easeInOutElastic` | Oscillates in and out — very high-energy, playful. Use sparingly. | n/a — piecewise |

Formulas (`c4 = 2*PI/3`, `c5 = 2*PI/4.5`): In `-2^(10x-10) * sin((10x-10.75)*c4)` · Out `2^(-10x) * sin((10x-0.75)*c4) + 1` · InOut piecewise on `c5` (edge cases `x=0`→0, `x=1`→1)

### Bounce — physical-impact family (no bezier equivalent)
| Name | Feel / when to use | cubic-bezier |
|---|---|---|
| `easeInBounce` | Bounces on the way in — unusual wind-up, rarely used. | n/a — piecewise |
| `easeOutBounce` | Bounces on landing — playful physical impact (ball drop, character landing). | n/a — piecewise |
| `easeInOutBounce` | Bounces at both ends — full-motion playful bounce. Use sparingly. | n/a — piecewise |

Formulas (`n1 = 7.5625`, `d1 = 2.75`): Out is a 4-segment piecewise parabola (`n1*x^2` per
progressively-offset segment); In `1 - easeOutBounce(1-x)`; InOut mirrors `easeOutBounce` on each half.

## Per-engine API mapping

The **family** (Sine/Quad/.../Bounce) and **direction** (In/Out/InOut) map to each engine's native
easing API almost 1:1 — no engine favored, all three read the same curve names.

| Family | Godot 4.x `Tween.TRANS_*` | Unity 6 DOTween `Ease` | Web (Phaser 4 / CSS) |
|---|---|---|---|
| Linear | `TRANS_LINEAR` | `Linear` | `linear` (CSS keyword) |
| Sine | `TRANS_SINE` | `InSine` / `OutSine` / `InOutSine` | `Sine.easeIn` / `easeOut` / `easeInOut` |
| Quad | `TRANS_QUAD` | `InQuad` / `OutQuad` / `InOutQuad` | `Quad.easeIn` / `easeOut` / `easeInOut` |
| Cubic | `TRANS_CUBIC` | `InCubic` / `OutCubic` / `InOutCubic` | `Cubic.easeIn` / `easeOut` / `easeInOut` |
| Quart | `TRANS_QUART` | `InQuart` / `OutQuart` / `InOutQuart` | `Quart.easeIn` / `easeOut` / `easeInOut` |
| Quint | `TRANS_QUINT` | `InQuint` / `OutQuint` / `InOutQuint` | `Quint.easeIn` / `easeOut` / `easeInOut` |
| Expo | `TRANS_EXPO` | `InExpo` / `OutExpo` / `InOutExpo` | `Expo.easeIn` / `easeOut` / `easeInOut` |
| Circ | `TRANS_CIRC` | `InCirc` / `OutCirc` / `InOutCirc` | `Circ.easeIn` / `easeOut` / `easeInOut` |
| Back | `TRANS_BACK` | `InBack` / `OutBack` / `InOutBack` | `Back.easeIn` / `easeOut` / `easeInOut` |
| Elastic | `TRANS_ELASTIC` | `InElastic` / `OutElastic` / `InOutElastic` | `Elastic.easeIn` / `easeOut` / `easeInOut` |
| Bounce | `TRANS_BOUNCE` | `InBounce` / `OutBounce` / `InOutBounce` | `Bounce.easeIn` / `easeOut` / `easeInOut` |
| — (no easings.net twin) | `TRANS_SPRING` (physical spring, Godot-only) | — | — |

### Godot 4.x
`Tween.set_trans(Tween.TRANS_*)` picks the family; `Tween.set_ease(Tween.EASE_*)` picks the
direction — `EASE_IN`, `EASE_OUT`, `EASE_IN_OUT` (a 4th, `EASE_OUT_IN`, has no easings.net
equivalent). Godot also ships `TRANS_LINEAR` and `TRANS_SPRING` (a real damped-spring simulation,
not a fixed curve — no Penner twin).

```gdscript
tween.tween_property(node, "position", target_pos, 0.4).set_trans(Tween.TRANS_BACK).set_ease(Tween.EASE_OUT)
```

### Unity 6
DOTween's `Ease` enum mirrors the easings.net names almost verbatim (`InSine`, `OutBack`,
`InOutCubic`, `OutElastic`, `OutBounce`, …), plus `Ease.Linear`. `AnimationCurve` fields expose
built-in presets (EaseInOut, Linear, Constant) when no DOTween dependency is wanted, and
`Mathf.SmoothStep(from, to, t)` approximates an `easeInOutQuad`/`easeInOutSine`-like curve without
any tweening library at all.

```csharp
transform.DOMove(target, 0.5f).SetEase(Ease.OutBack);
```

### Web (Phaser 4 / three.js / CSS)
CSS `transition-timing-function` / `animation-timing-function` accept the exact
`cubic-bezier(...)` values from the catalog above for a true match to a named curve; the CSS
keyword aliases (`ease`, `ease-in`, `ease-out`, `ease-in-out`) are **not** exact matches to any
Penner curve — use the explicit bezier value when the curve name matters. Phaser 4's tween `ease`
config accepts `'Family.easeIn' / 'easeOut' / 'easeInOut'` strings (`Back.easeOut`,
`Bounce.easeOut`, `Elastic.easeOut`, `Sine.easeInOut`, …) plus `'Linear'`. three.js projects
typically pair with `tween.js` (`TWEEN.Easing.*`), which uses the identical family/In/Out/InOut
naming.

```css
.popup { transition: transform 0.3s cubic-bezier(.34, 1.56, .64, 1); } /* easeOutBack */
```

```js
this.tweens.add({ targets: sprite, x: 400, duration: 500, ease: 'Back.easeOut' }); // Phaser 4
```

## Picking by moment (cheatsheet)

- **UI element in:** `easeOutBack` (playful pop) or `easeOutExpo` (crisp, professional snap).
- **UI element out:** `easeInQuad` or `easeInCubic` (accelerates away, feels dismissive without harshness).
- **Collectible / pickup pop:** `easeOutBack`.
- **Impact / landing:** `easeOutBounce`.
- **Camera moves:** `easeInOutCubic` or `easeInOutSine` (smooth, no jarring stop/start).
- **Elastic / springy feedback:** `easeOutElastic`, or Godot's `TRANS_SPRING` for a real physical spring.
- **General-purpose default when unsure:** `easeInOutCubic`.

Elastic and Bounce read as playful/cartoonish — avoid them for serious or premium UI (settings
menus, purchase confirmations); reach for Sine/Quad/Cubic/Expo there instead.

## Reference

Catalog, formulas, and cubic-bezier values sourced from [easings.net](https://easings.net/)
(the canonical Robert Penner easing set), verified against the page's own generated JS/CSS.
