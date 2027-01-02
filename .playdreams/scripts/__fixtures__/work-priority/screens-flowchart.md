# Screens flowchart — FROZEN CLASSIFIER CORPUS

Frozen on purpose. `work-priority.mjs` derives its whole screen vocabulary from this document
through the same parsers the materiality rule uses, so a change here changes what the classifier
believes the design says. Every row below exists to reach one classification rule.

## Screen inventory

| # | Screen / popup | Kind | Status |
|---|---|---|---|
| S1 | **Home** | full screen | `[observed]` |
| S2 | **Gameplay** | full screen | `[observed]` |
| P1 | **Shop** | modal card | `[observed]` |

`S2 Gameplay` is the whole reason this corpus is frozen. A keyword classifier calls the
decomposition of a screen named "Gameplay" GAMEPLAY work; it is SCREEN work, and the only thing
that says so is which enumeration the check iterates.

### S1 — Home `[observed]`

| Element | Position |
|---|---|
| Play button | centre |

### S2 — Gameplay `[observed]`

| Element | Position |
|---|---|
| Fire button | bottom |

### P1 — Shop `[observed]`

| Element | Position |
|---|---|
| Buy button | centre |

## Animation inventory

| # | Animation | Kind | Surface | Status |
|---|---|---|---|---|
| A1 | **Shop slide** | popup transition | P1 Shop | `[observed]` |
| A2 | **Gameplay exit** | fade/slide out | S2 Gameplay → S1 | `[observed]` |
| A3 | **Ball squash** | sprite deform | ball | `[observed]` |
| A4 | **Drift motes** | particle | | `[observed]` |

A1 names a surface the screen inventory carries whole. A2 is a TRANSITION cell naming two screens,
which the whole-cell lookup misses and the id-token rule catches. A3's surface is a GDD piece
family, so it is gameplay. A4 declares no surface at all and must come back `unclassified` rather
than be assigned to whichever layer is convenient.
