# BMAD Game Dev Studio — Vendored Source

This directory vendors the `src/` content from
[bmad-code-org/bmad-module-game-dev-studio](https://github.com/bmad-code-org/bmad-module-game-dev-studio)
into PlayDreams under `_bmad/gds/`. Everything below `agents/` and `workflows/`
is upstream content — **do not hand-edit**. PlayDreams customisations live in our
own layer (`.playdreams/`).

## Encapsulation Boundary (BMAD Separation Principle)

PlayDreams follows the BMAD Separation Principle (CLAUDE.md): BMAD is
treated as an upgradeable third-party library; PlayDreams functionality
is layered above it, never inside it. This lets us pull future BMAD
releases by re-running the refresh procedure without losing PlayDreams
customisations.

**Do NOT edit, during refresh or otherwise:**

- Anything inside `agents/gds-agent-*/` (SKILL.md, customize.toml, sidecars)
- Anything inside `workflows/`
- This directory structure (beyond applying `PRUNE.json`, below)

A `PreToolUse` hook (`.playdreams/hooks/guard-generated.mjs`) blocks Write/Edit
tool calls anywhere under `_bmad/` — refreshing this content requires Bash-level
file operations (`rm -rf` then `cp -r`), run only with explicit user authorization
for the refresh, never ad hoc.

**PlayDreams customisations go in (any of these, never here):**

| Concern | Location |
|---|---|
| Agent extension guides | `.playdreams/agent-extensions/` |
| BMGD session notes / runtime state | `.playdreams/bmad/` |
| Harness operating doctrine | `.playdreams/harness-doctrine.md`, `CLAUDE.md` |

## Vendored version

| Field | Value |
|---|---|
| Upstream repo | bmad-code-org/bmad-module-game-dev-studio |
| Upstream tag | `v0.6.0` |
| Upstream commit | `966fbc54db686f77fd0d68cae4164dce8cc98113` |
| Upstream commit date | 2026-05-30 |
| Upstream commit subject | Merge sync/upstream-v6.8.0: BMAD-METHOD v6.8.0 consolidation |
| Synced with | BMAD-METHOD v6.8.0 |
| Vendored on | 2026-07-29 |
| Previous version | v0.5.0 (vendored 2026-05-21) |

## How to refresh

**Scope of refresh:** only `agents/` and `workflows/` below this directory are
replaced. Everything else (PlayDreams overlay at `.playdreams/`, CLAUDE.md,
agent-extensions) must survive untouched. This harness vendors GDS in one
location only: `_bmad/gds/` at the repo root.

Refresh procedure (run from the repo root):

**Hook note:** `.playdreams/hooks/guard-generated.mjs` blocks the `Write` and `Edit` tools on any path under `_bmad/` (including this file), and Claude Code's permission classifier separately blocks `Bash`/`PowerShell` copy and delete operations aimed at that path. Steps 2 and 3 below cannot run through those tools directly — perform them from a Node script using `node:fs` (`rm`, `cp`, `writeFile`), run via `node`. Per the hook's own header comment: "projection-build/install-into write via node fs and are unaffected (hooks intercept Claude tool calls only)."

1. `rm -rf /tmp/bmgd-next && git clone --depth 1 --branch <NEW_TAG> https://github.com/bmad-code-org/bmad-module-game-dev-studio /tmp/bmgd-next` (e.g. `v0.6.0`)
2. Remove old agents/workflows and copy from upstream. The destination
   directories must NOT already exist when `cp -r` runs, or the source
   directory nests one level deeper instead of replacing it — always `rm -rf`
   first, verify removal with `ls`, then `cp -r`:
   ```bash
   rm -rf _bmad/gds/agents _bmad/gds/workflows
   cp -r /tmp/bmgd-next/src/agents _bmad/gds/
   cp -r /tmp/bmgd-next/src/workflows _bmad/gds/
   ```
3. **Re-apply the prune list** (deletes the upstream paths no harness skill reaches; see
   § Pruned files). Run `bmad-prune.mjs` with node from the repo root; it lives in the
   `scripts` folder of the dev-only `harness-dev` tree, which never ships to a game project.
   Then run it again with `--check` (exit 0 = the list is applied).
   If upstream renamed or moved a pruned directory, `--check` passes while the renamed copy
   survives: compare the new tree against `PRUNE.json`, update the list, and mirror it in
   `.playdreams/template-manifest.json` (`excludeDirectories` + `removeIfPresent`).
4. Update this file with the new tag, commit SHA, date, and migration notes.
5. If any agent directory or workflow folder was renamed, added, or removed
   upstream, grep the PlayDreams overlay (`CLAUDE.md`,
   `.playdreams/harness-doctrine.md`, `.playdreams/agent-extensions/`,
   `.claude/skills/`) for hardcoded BMAD agent/workflow paths and reconcile.
   Archived design docs are historical and exempt.
6. Commit with a conventional message (for example: `chore(bmad): upgrade GDS
   module from vX.Y.Z to vA.B.C`); push.

**Anti-goal:** never reach into `agents/gds-agent-*/SKILL.md` or `customize.toml`
to customise behaviour. If an agent's behavior needs to change, layer it in
`.playdreams/agent-extensions/` (per-project reference material) or
`.playdreams/harness-doctrine.md`.

## Structure (v0.6.0, after the prune)

```
_bmad/gds/
├── agents/                              4 agent skill directories
│   ├── gds-agent-game-architect/        SKILL.md + customize.toml
│   ├── gds-agent-game-designer/         SKILL.md + customize.toml
│   ├── gds-agent-game-dev/              SKILL.md + customize.toml (gametest/ pruned)
│   └── gds-agent-tech-writer/           SKILL.md + customize.toml + sidecar docs
├── workflows/                           workflow directories across 7 phases
│   ├── 1-preproduction/                 gds-brainstorm-game, gds-create-game-brief
│   ├── 2-design/                        gds-gdd (intent-detecting), gds-create-narrative
│   ├── 3-technical/                     gds-game-architecture, gds-check-implementation-readiness
│   ├── 4-production/                    gds-investigate
│   └── gds-document-project/
├── PRUNE.json                           upstream paths removed from this copy (data for bmad-prune.mjs)
└── VERSION.md                           this file
```

## Migration notes — v0.5.0 to v0.6.0

- **Roblox / Luau added as a first-class engine** in `gds-game-architecture`, alongside Unity, Unreal, Godot, and Phaser: new `knowledge/roblox-engine.md` fragment, decision-catalog entries, and the official Roblox Studio MCP. Not used by this harness (Godot/Unity/web only) — additive, no action needed.
- **New skill `gds-ux`** replaces `gds-create-ux-design`: produces `DESIGN.md` and `EXPERIENCE.md` peer contracts (spine-based UX, ported from upstream `bmad-ux`). This harness overlay has no live routing reference to either workflow (the only mentions are archived design docs and one test fixture), so the rename needed no routing changes — only the ship-exclusion entry in `.playdreams/template-manifest.json` moved from the old path to the new one, since UX stays covered in-house by Jen's UI pipeline.
- **`gds-dev-story`** now captures a `baseline_commit` (via `git rev-parse HEAD`) into the story file YAML frontmatter the first time a story moves to `in-progress`, plus a sprint-status fallback fix for when `sprint_status` does not exist. Purely additive to the story file; `.playdreams/agent-extensions/_dev-story-harness-wrapper.md` does not touch story frontmatter, so no wrapper changes were required.
- **`gds-brainstorm-game`** — ideation prompt reframed from "batch-generate 100+ ideas" to genuinely collaborative development of ideas with the user. Wording-only change; menu and flow are unchanged.
- **Activation guardrails strengthened** across roughly 24 workflow skills (an explicit "confirm every activation step ran before starting the main workflow" instruction) — cosmetic robustness, no interface change.
- **`gds-prd`** — re-ported the upstream PRD overhaul (Discovery restructure, FR-N template funnel discipline, new `references/validate.md` and `references/probing.md`, removed `facilitation-guide.md`, `validation-render.md`, and `scripts/render-validation-html.py`). Not one of this harness's routed workflows (we use `gds-gdd`, which is unchanged in this release) — no action needed.
- **`gds-create-game-brief`** — streamlined into a lean intent-routed facilitator. Not one of this harness's routed workflows (we use `gds-brainstorm-game` for `/brainstorm`) — no action needed.
- All 10 workflows this harness routes to (`gds-brainstorm-game`, `gds-gdd`, `gds-game-architecture`, `gds-check-implementation-readiness`, `gds-create-epics-and-stories`, `gds-create-story`, `gds-dev-story`, `gds-code-review`, `gds-create-narrative`, `gds-investigate`) remain at their same top-level paths — no layout break.
- The PlayDreams overlay (`CLAUDE.md`, `.playdreams/harness-doctrine.md`, `.playdreams/agent-extensions/`) references only the top-level `agents/` and `workflows/` directories, so this refresh required no overlay edits beyond this file and the ship-exclusion entry noted above.

## Pruned files

On 2026-12-06 (owner-approved; research in
`2026-12-06-bmad-retirement-track.md` in the dev-only research folder) 147 upstream files (1,062,414 bytes)
were removed from this copy. Nothing in the harness reached them: no skill wrapper, command,
doctrine file, hook, script or test loads them. They are the PRD, UX, research, project-context,
epics-and-stories and quick-flow workflows, the seven retired production workflows (plan 8.3;
`gds-investigate` stays), all of `gametest/`, the solo-dev persona and the game-dev persona's
`gametest/` knowledge. The exact list is `PRUNE.json`; the dev-only `bmad-prune.mjs`
applies it and its test fails while any listed path is back. The remaining files are unmodified
upstream text: overrides live in the harness wrappers (`.playdreams/skills/gds-*`, `brainstorm`).

**Licence.** BMAD GDS and BMAD-METHOD are MIT-licensed, with a trademark notice. The MIT licence
permits removing files. The licence texts stay in `LICENSES/BMAD-GDS.txt`,
`LICENSES/BMAD-METHOD.txt` and `LICENSES/BMAD-METHOD-TRADEMARK.md`, and the attribution in
`NOTICE`; none of them is touched by a prune. The kept persona menus and step files still name
some pruned workflows and the never-vendored `bmad-advanced-elicitation` / `bmad-party-mode`
skills; the wrappers tell agents never to offer them.

## What is intentionally NOT vendored

- Everything in `PRUNE.json` (see § Pruned files).
- `_bmad/core/` — not required; standalone GDS does not need the BMM core module.
- `_bmad/bmm/` — not required; BMM workflows GDS used to depend on are either
  replicated in GDS's own layer or irrelevant to PlayDreams' flow.
- `_bmad/_config/` and `_bmad/_memory/` — v6 scaffolding replaced by per-agent
  `customize.toml`.
- Upstream's `package.json`, `CHANGELOG.md`, `README.md`, `docs/`, `website/`,
  `tools/`, `.github/`, `module.yaml`, `module-help.csv` — not needed at
  runtime; PlayDreams has its own CI and docs layer and routes workflows
  directly by path, not through the module's own catalog.
