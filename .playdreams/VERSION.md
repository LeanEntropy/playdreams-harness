# BMAD Game Dev Studio — Targeted Version

| Field | Value |
|---|---|
| Targeted GDS version | **v0.5.0** (vendored at `_bmad/gds/`, refreshed 2026-05-21) |
| Synced with | BMAD-METHOD v6.6.0 |
| Model training cutoff (approx) | Models of mid-2026 likely know BMAD-METHOD v5.x / GDS v0.2.x at best |
| Risk level | **HIGH** — v0.4.0 changed agent customization (`customize.toml` replaced `bmad-skill-manifest.yaml`); v0.5.0 consolidated PRD/GDD into intent-detecting skills. The model may suggest the older patterns. |
| Last review | 2026-05-22 |

## Post-cutoff version timeline

| Version | Date | Risk | Key changes for AI |
|---|---|---|---|
| v0.3.0 | 2026-04-14 | n/a (prior baseline) | Merged QA + Scrum Master into Game Developer agent |
| v0.4.0 | 2026-04-23 | MEDIUM | `customize.toml` replaces `bmad-skill-manifest.yaml`; 31 split workflows folded into integrated `SKILL.md` |
| v0.5.0 | 2026-05-15 | HIGH (target) | PRD + GDD consolidated to `gds-prd` / `gds-gdd` intent-detecting skills; new `gds-investigate` skill in 4-production; sync with BMAD-METHOD v6.6.0 |

## Required reading for code-writing agents

Before referencing a BMAD agent or workflow:

1. Read this file.
2. Look up the actual file in `_bmad/gds/agents/<agent>/SKILL.md` or
   `_bmad/gds/workflows/<phase>/<workflow>/SKILL.md` — do NOT assume the
   workflow naming or directory layout from training data.
3. Agent customization is now `customize.toml`, not `bmad-skill-manifest.yaml`.
4. PRD and GDD are single intent-detecting skills (`gds-prd`, `gds-gdd`); the
   prior create/edit/validate variants no longer exist.
5. The refresh procedure is in `_bmad/gds/VERSION.md` (vendoring metadata).
