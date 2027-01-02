<div align="center">

<img src="docs/images/readme/hero.webp" alt="PlayDreams: a game development harness. A Claude Code harness supporting Unity, Godot, Phaser and three.js." width="100%">

**A game development harness for Claude Code, supporting Unity, Godot and Web (Phaser/Three.js/clean JS). Simplifies and empowers game development: tools, agents and workflows that help small teams and solo creators build commercial games.**

[![release](https://img.shields.io/github/v/release/LeanEntropy/playdreams-harness?label=release&color=0a7bbb)](https://github.com/LeanEntropy/playdreams-harness/releases) [![license](https://img.shields.io/badge/license-Apache--2.0-0a7bbb)](#license) [![built for Claude Code](https://img.shields.io/badge/built%20for-Claude%20Code-D97757?logo=anthropic&logoColor=white)](https://claude.com/claude-code) [![engines](https://img.shields.io/badge/engines-Godot%20%7C%20Unity%20%7C%20Web-478CBF?logo=godotengine&logoColor=white)](#engines-and-lanes) [![skills](https://img.shields.io/badge/skills-56%20%2B%2023%20commands-6f42c1)](docs/whats-included.md) [![assets](https://img.shields.io/badge/CC0%20assets-71%2C500%2B-2ea44f)](#tools) [![last commit](https://img.shields.io/github/last-commit/LeanEntropy/playdreams-harness?color=2ea44f)](https://github.com/LeanEntropy/playdreams-harness/commits) [![Node.js](https://img.shields.io/badge/Node.js-18%2B-5FA04E?logo=nodedotjs&logoColor=white)](docs/setup.md#0-prerequisites)

[What it is](#what-it-is) · [Quick start](#quick-start) · [Tools](#tools) · [Agents](#the-three-agents) ·
[Engines and lanes](#engines-and-lanes) · [Games](#games-made-with-playdreams) ·
[Docs](#documentation) · [Contributing](#contributing)

Developed by Ohad Barzilay (Civax).

</div>

## What it is

PlayDreams is a layer underneath your regular work with Claude Code, and it needs no special
learning. You keep working the way you do; its agents pick up the tasks that belong to them
automatically: **Civi** the game design, **Jen** the art, **Dani** growth and the stores. Starting
the Art Studio is one line: type **`/art-studio`** (it also opens Jen's own session), or tell Claude
**"start the art studio"**.

Once you choose an engine, the harness installs only the files
and tools that engine uses: a Unity project gets no Godot or web tools, and switching engines
swaps them.

It is built for real games developed over many iterations, not for one-shot generation (looking for
that? Try [MakeItAGame](https://github.com/LeanEntropy/make-it-a-game)). It speeds up game design,
art direction and production, and balancing; handles most of the technical work of store builds and
publishing; makes the marketing assets; and tracks basic KPIs. You stay in charge of the game. How it
fits together: [How it works](docs/how-it-works.md).

Open source under the [Apache License 2.0](#license); the hosted PlayDreams services are not part of
it ([what the licence covers](#what-the-licence-covers)). Releases:
[GitHub Releases](https://github.com/LeanEntropy/playdreams-harness/releases).

## Quick start

You need Claude Code, Node.js 18+ and Git, plus your engine
([Prerequisites](docs/setup.md#0-prerequisites)).

1. **Clone the harness into a new folder.** That folder becomes your game project:
   ```bash
   git clone https://github.com/LeanEntropy/playdreams-harness.git my-game
   cd my-game
   ```
   Adding it to a game you already have: [Setup](docs/setup.md#2-existing-game-godot-or-unity).
2. **Start Claude Code and begin:** `claude`, then `/new-game`.

**Connect to the PlayDreams service (recommended).** It gives the agents the game-design knowledge
base, the CC0 asset library and the hosted templates, and makes the harness much better. No
registration is needed to start: a temporary free key starts automatically. To keep it, sign in on
the website with Google or GitHub:

```bash
node .playdreams/scripts/pd-key.mjs connect
```

The harness also works without the PlayDreams server: [Sign-in and keys](docs/sign-in-and-keys.md).

Every step and setting: [Setup](docs/setup.md). Telemetry is on by default; what is sent and how to
turn it off: [`TELEMETRY.md`](TELEMETRY.md).

To update version simply use the `/update-playdreams-harness` command in Claude.

## Tools

### Art Studio

<p align="center">
<img src="docs/images/readme/art-studio-images.jpg" alt="Art Studio: the Images page, an image's details and the chat with Jen" width="900">
</p>
<table>
<tr>
<td><img src="docs/images/readme/art-studio-3d.jpg" alt="Art Studio: the 3D page with the model viewer" width="440"><br><sub><b>3D:</b> every model in the project, with a viewer</sub></td>
<td><img src="docs/images/readme/art-studio-characters.jpg" alt="Art Studio: the 3D Character Studio" width="440"><br><sub><b>3D Character Studio:</b> rigged, animated characters</sub></td>
</tr>
</table>

A local web page beside your Claude Code session that holds **all of the project's art**: images,
sprites and animations, 3D models and characters, each with its source, prompt, model and cost. It
also holds:

- **Your keys:** every API key on one Keys page (`/playdreams-keys`).
- **Your GenAI budget:** monthly, daily and per-model limits. Every paid job is priced first, and
  agents never approve their own spend.
- **Chat with Jen.** Docked on the right. Anything you can click, she can do: find, generate,
  compare, cut out, animate, export, delete.

Guide: [`docs/art-studio.md`](docs/art-studio.md).

### More tools

- **From gameplay video to game code.** `/start-from-reference` and `/read-video` (Godot).
- **Template catalog.** Complete starter games, checked before any code is written from scratch.
- **Game-design knowledge and assets.** 122 genre documents, 18 camera guides, 71,500+ CC0 assets.
- **Figma round trip** with full editable layers, both ways.
- **Economy and growth models**, with live store-chart data.
- **Store publishing** to Google Play and the App Store (Godot and Unity). For Phaser and three.js
  games it makes a checked web build and a signed Android app that you upload yourself.
- **Proof the game runs.** Compile checks, boot smoke tests and screenshots Jen judges.

Everything the harness can do: [`docs/tools-and-abilities.md`](docs/tools-and-abilities.md). The
full inventory: [`docs/whats-included.md`](docs/whats-included.md).

## The three agents

They take their tasks automatically. To talk to one directly, type its command. Each artifact has
one owner.

| Agent | Talk to it | Owns |
|---|---|---|
| **Civi**, game designer | `/civi` | The GDD, features, game pillars, the economy model |
| **Jen**, art director | `/jen` | Art direction, UI, theme, generated art, the VFX plan |
| **Dani**, growth lead | `/dani` | Store listing and images, the growth model |

Code is built and reviewed by fresh subagents, not by these three. Detail:
[Agent architecture](docs/agent-architecture.md) ([HTML](docs/agent-architecture.html)); the whole
system on one page: [`docs/harness-architecture.svg`](docs/harness-architecture.svg).

## Engines and lanes

- **Godot 4.6+** (newer versions accepted, labelled untested until verified), **Unity 6+**,
  **Web** (Phaser 4 for 2D, three.js for 3D). Picked per project with `/select-engine`. Every
  engine ships to web, Android and iOS, and Godot also to Windows: any subset you declare. iOS apps
  are built with Xcode, on a Mac or on a Mac build machine such as GitHub Actions.
- **Production lane** (default): the full pipeline with Gates A/B/C, which stop and ask you.
  **Prototype lane**: a short brief, greybox art, no gates; `/promote` moves it to production.
- Three ways in: `/new-game`, `/install-to-existing-game <path>` (from the harness clone) or
  `/start-from-reference`.
- A project lists only the commands that work in it. `"commands": { "showAll": true }` in
  `.playdreams/config.json` lists them all.

Engines, gates and feature contracts: [How it works](docs/how-it-works.md). Engine install:
[Engine setup](docs/engine-setup.md).

## Games made with PlayDreams

Before the initial public release in December 2026, the harness was used internally across
different projects. Two of them, already released on Google Play, are a small peek at what it has
shipped. Both also served as test beds that shaped the harness itself in its earlier stages. Jen
(the art director agent) made their art and animations, and Dani (the growth agent) published them
and manages their updates. Give them a try:

| Game | Made by |
|---|---|
| [**Comfy Mahjong**](https://play.google.com/store/apps/details?id=com.deepmist.comfymahjong&hl=en) | Civax, author of the harness. The test game for almost every new harness capability. |
| [**CRUST: Roguelike Shooter**](https://play.google.com/store/apps/details?id=com.dotmixgames.crust&hl=en) | Dotan Roitman / Dotmix Games |

## Documentation

- [Start making games](docs/start-making-games.md): what to expect, step by step.
- [Setup](docs/setup.md): prerequisites, existing games, keys, MCP, first checks.
- [How it works](docs/how-it-works.md): lanes, gates, contracts, engines.
- [What is included](docs/whats-included.md) and [What the harness can do](docs/tools-and-abilities.md).
- [Troubleshooting](docs/troubleshooting.md) and the [Glossary](docs/glossary.md).
- [Getting started](GETTING-STARTED.md): configuration, the workflow and art production on one page.
- [All docs](docs/README.md).

## Contributing

Pull requests are welcome: sign off every commit (DCO) and run the tests
([`CONTRIBUTING.md`](CONTRIBUTING.md)). Report security issues privately:
[`SECURITY.md`](SECURITY.md). Community standards: [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md).

## License

Licensed under the [Apache License, Version 2.0](LICENSE). See [`NOTICE`](NOTICE) for attributions
and third-party components, and [`LICENSES/`](LICENSES/) for their licence texts.

### What the licence covers

- **Covered:** every file in this repository, bundled data included (the PlayDreams Taxonomy, genre
  ids, the economy knowledge base, the engineering content). Only the third-party components listed
  in `NOTICE` keep their own licences.
- **Not covered:** the hosted PlayDreams services (game-design knowledge, the CC0 Assets Library,
  the code-template catalog, sign-in and keys, the telemetry collector): the running services, server
  code that is not in this repository, their databases, the content they serve and their API
  responses. Using them is governed by the PlayDreams [terms of service](https://users.playdreams.dev/terms)
  and [privacy policy](https://users.playdreams.dev/privacy).
- **CC0 Assets Library files** keep their own licence: CC0, from their creators.
- **Third-party services** (for example CivCharts market data) are governed by their own terms.
- **The PlayDreams name and logo** are not licensed. Apache 2.0 section 6 already excludes
  trademarks.

Full wording: [`NOTICE`](NOTICE).

## Codex support (Beta)

PlayDreams also runs in Codex. It is a separate version with its own updates, and this one stays as it is.

You need Codex 0.179.0 or newer, Node.js 18+, Git and your engine. In the folder where you keep your games:

```bash
git clone --single-branch --branch codex-release https://github.com/LeanEntropy/playdreams-harness.git playdreams-codex
git init my-game
node playdreams-codex/.playdreams/scripts/install-into.mjs my-game --engine godot
```

For Unity or a web game, end the last line with `--engine unity` or `--engine web`. Then run `codex` in
`my-game`, trust the folder and the hooks, and type `$new-game`.

Full guide: [PlayDreams for Codex](https://github.com/LeanEntropy/playdreams-harness/blob/codex-release/README.md).
