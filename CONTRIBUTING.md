# Contributing

Thanks for helping. Bug reports, fixes and new capabilities are all welcome.

## How changes flow

1. Open an issue first for anything larger than a small fix, so we can agree on the approach.
2. Fork the repo, branch from `main`, and open a pull request against `main`.
3. The maintainer reviews it here. Accepted pull requests are ported into the maintainer's private
   development repository and come back in the next public release, with your authorship and
   sign-off kept. Your pull request may therefore be closed as "ported" rather than merged.

## Sign off your commits (DCO)

Every commit needs a `Signed-off-by` line, certifying the
[Developer Certificate of Origin](https://developercertificate.org/): you wrote the change or have
the right to submit it under this project's licence (Apache-2.0).

```bash
git commit -s -m "fix(scope): what changed"
```

This adds `Signed-off-by: Your Name <you@example.com>`, matching your git `user.name` and
`user.email`. Pull requests with unsigned commits are not accepted.

## Run the tests

You need Node.js 18+. The tests run on your computer: GitHub does not run them.

```bash
npm install                                       # once: installs Biome, which one test and the linter use
node --test .playdreams/scripts/<file>.test.mjs   # one file, while you work
npm test                                          # the whole suite, before you open the PR
```

Add or update tests for what you change. Lint and format with Biome, not ESLint/Prettier:
`npm run lint` (or `npm run lint:fix`).

## Repository layout

| Path | Purpose |
|---|---|
| `.playdreams/harness-doctrine.md` | The operating manual — lanes, gates, ownership, routing, verification; deep-dives load on demand from `.playdreams/agent-extensions/` |
| `.playdreams/{personas,skills,contexts}/` | **Canonical** sources for the agents and skills |
| `.agents/skills/`, `.codex/`, `AGENTS.md` | Our parts are **generated** in a game project from the canonical layer — never hand-edit them |
| `.playdreams/commands/` | Hand-authored commands; each becomes a skill in a project |
| `.playdreams/scripts/`, `.playdreams/hooks/` | Harness logic and the enforcing hooks |
| `.playdreams/engines/{godot,unity,web}/` | Per-engine module: standards, version pin, skills, MCP fragment |
| `.playdreams/{ui-schemas,engine-maps}/` | Engine-agnostic UI: semantic specs → Godot / Unity / web emitters |
| `.playdreams/economy-kb/`, `.playdreams/store-specs/` | Economy knowledge base; live Play/Apple listing specs |
| `.playdreams/var/` | Runtime state: gate ledger, agent state, Companion site |
| `_bmad/` | Vendored BMAD GDS workflows — read-only, never edit. Only the design half is wired in; the production workflows (stories, sprint, dev-story, code-review) are retired |
| `docs/` | Harness docs ([`docs/README.md`](docs/README.md)); in a game project, also the game's own design docs, authored at runtime |

## Conventions

- Conventional commit messages: `feat(scope):`, `fix(scope):`, `chore(scope):`, `docs(scope):`.
- Keep files under 300 lines.
- Edit the canonical sources under `.playdreams/` (personas, skills, contexts), never the generated
  `.agents/skills/` or the vendored `_bmad/`. Regenerate with
  `node .playdreams/scripts/projection-build.mjs` and check with `--check` (exit 0).
- Never commit `.env`, keys or credentials.
- Prefer code to prompting: a rule with a decidable answer belongs in a hook, validator or test.

## Code of conduct

Participation is governed by [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md).
