<div align="center">

<img src="docs/images/readme/hero.webp" alt="PlayDreams: a game development harness. A Claude Code harness supporting Unity, Godot, Phaser and three.js." width="100%">

**A game development harness for Claude Code, supporting Unity, Godot and Web (Phaser/Three.js/clean JS). Simplifies and empowers game development: tools, agents and workflows that help small teams and solo creators build commercial games.**

[![release](https://img.shields.io/github/v/release/LeanEntropy/playdreams-harness?label=release&color=0a7bbb)](https://github.com/LeanEntropy/playdreams-harness/releases) [![license](https://img.shields.io/badge/license-Apache--2.0-0a7bbb)](#license) [![built for Claude Code](https://img.shields.io/badge/built%20for-Claude%20Code-D97757?logo=anthropic&logoColor=white)](https://claude.com/claude-code) [![engines](https://img.shields.io/badge/engines-Godot%20%7C%20Unity%20%7C%20Web-478CBF?logo=godotengine&logoColor=white)](#engines-and-lanes) [![skills](https://img.shields.io/badge/skills-54%20%2B%2022%20commands-6f42c1)](docs/whats-included.md) [![assets](https://img.shields.io/badge/CC0%20assets-71%2C500%2B-2ea44f)](#tools) [![last commit](https://img.shields.io/github/last-commit/LeanEntropy/playdreams-harness?color=2ea44f)](https://github.com/LeanEntropy/playdreams-harness/commits) [![Node.js](https://img.shields.io/badge/Node.js-18%2B-5FA04E?logo=nodedotjs&logoColor=white)](docs/setup.md#0-prerequisites)

[What it is](#what-it-is) · [Quick start](#quick-start) · [Tools](#tools) · [Agents](#the-three-agents) ·
[Engines and lanes](#engines-and-lanes) · [Games](#games-made-with-playdreams) ·
[Docs](#documentation) · [Contributing](#contributing)

Developed by Ohad Barzilay (Civax).

</div>

## What it is

PlayDreams is a game-development harness for **Claude Code**. It gives small teams and solo creators
a set of tools, agents and workflows for building games meant for the market.

**It is not a one-shot game generator.** Looking for one? Try
[MakeItAGame](https://github.com/LeanEntropy/make-it-a-game), a single brief you give your coding
agent. PlayDreams is meant for people working on real games over many
iterations. It speeds up game design, art direction and art production, and game balancing. It
handles most of the technical work of making builds for the app stores and publishing them, creates
the marketing assets, and tracks your KPIs at a basic level. You stay in charge of the game; the
harness takes on the heavy lifting around it. How it fits together:
[How it works](docs/how-it-works.md).

Open source under the [Apache License 2.0](#license). The hosted PlayDreams services are not part of
it: [what the licence covers](#what-the-licence-covers). Releases and release notes:
[GitHub Releases](https://github.com/LeanEntropy/playdreams-harness/releases).

## Quick start

You need Claude Code, Node.js 18+ and Git, plus the engine you build with
([Prerequisites](docs/setup.md#0-prerequisites)).

**Connect to the free PlayDreams service: it is recommended.** It gives the agents the game-design
knowledge base, the CC0 asset library and the hosted templates, and the harness does noticeably
better work with it. A free key starts by itself (a 7-day trial); sign in with Google or GitHub on
the website to keep it. Sign-in happens only on the website: nothing from your machine's GitHub or
SSH login is read or sent.

No registration is needed to start. If you choose not to connect, the core harness still works
locally, without the PlayDreams server: the agents, every gate, all engines, validation, the Art
Studio (with your own image keys) and the bundled template catalog. If you prefer not to connect,
see [Sign-in and keys](docs/sign-in-and-keys.md#if-you-prefer-not-to-connect).

1. **Clone the harness into a new folder.** That folder becomes your game project:
   ```bash
   git clone https://github.com/LeanEntropy/playdreams-harness.git my-game
   cd my-game
   ```
   To add the harness to a game you already have instead:
   `node <harness>/.playdreams/scripts/install-into.mjs <your-game-folder> --engine godot|unity|web`.
2. **Get your free key (you can do it later).** The harness comes with a temporary 7-day key
   (1,500 calls, 300 a day), so you can start right away. Before it runs out, register your own
   personal key. It is still free; sign in with Google or GitHub:
   ```bash
   node .playdreams/scripts/pd-key.mjs connect
   ```
   It opens the website, where you choose Google or GitHub; nothing from your machine's GitHub or
   SSH login is read or sent. The key is stored per user, so every project on the machine reuses it. Prefer a screen? Type `/playdreams-keys` in
   Claude Code: it opens Art Studio on the **Keys** page.
3. **Start Claude Code and begin:** `claude`, then `/new-game`.

Every step, existing games, updating, `.env` keys and the first-10-minutes checks:
[Setup](docs/setup.md). Telemetry is on by default and can be turned off with `HARNESS_TELEMETRY=none`
([`TELEMETRY.md`](TELEMETRY.md)).

**Harness insights.** When the harness itself falls short, such as a bug, a missing tool or a
technical gap, the agent files an insight: a short description of the issue and a suggested fix,
sent with your project id so it can be fixed. Insights never contain code. Paths, emails and secrets
are scrubbed. They have their own switch, separate from usage telemetry; we recommend keeping it on. More: [TELEMETRY.md](TELEMETRY.md).

## Updating

To update version simply use the **/update-playdreams-harness** command in Claude.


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

A local web page that runs beside your Claude Code session and holds **all of the project's art**:
2D images, sprites and their animations, 3D models and characters, each with where it came from,
the prompt, the model and the cost. From the same page you manage:

- **Your keys:** every harness API key (the project's `.env`) on one Keys page (`/playdreams-keys`).
- **Your GenAI budget:** monthly, daily and per-model spend limits. Every paid job is priced first,
  and agents can never approve their own spend.
- **Chat with Jen, the art director.** The chat is docked on the right, and Jen can operate the whole
  studio from it: find, generate, compare, cut out, animate, export, delete. Every button has a
  matching tool, so anything you can click, she can do.

Guide: [`docs/art-studio.md`](docs/art-studio.md).

### More tools

- **From gameplay video to game code.** `/start-from-reference` and `/read-video` (Godot).
- **Template catalog.** Complete starter games, checked before any code is written from scratch.
- **Game-design knowledge and assets.** 122 genre documents, 18 camera guides, 71,500+ CC0 assets.
- **Figma round trip** with full editable layers, both ways.
- **Economy and growth models**, with live store-chart data.
- **Store publishing** to Google Play and the App Store.
- **Proof the game runs.** Compile checks, boot smoke tests and screenshots Jen judges.

Everything the harness can do: [`docs/tools-and-abilities.md`](docs/tools-and-abilities.md).
The full inventory: [`docs/whats-included.md`](docs/whats-included.md).

## The three agents

Each is **dual-use**: adopt it in-session for conversation and light work, or dispatch it as an
isolated subagent for a heavy deliverable. One agent writes each artifact.

| Agent | Adopt | Owns |
|---|---|---|
| **Civi**, game designer | `/civi` | The GDD, features, game pillars, the economy model |
| **Jen**, art director | `/jen` | Art direction, UI, theme, generated art, the VFX plan |
| **Dani**, growth lead | `/dani` | Store listing and images, the growth model |

Implementation and review run as fresh isolated dispatches, not as agents. Detail:
[Agent architecture](docs/agent-architecture.md) ([HTML](docs/agent-architecture.html)); the whole
system on one page: [`docs/harness-architecture.svg`](docs/harness-architecture.svg).

## Engines and lanes

- **Godot** 4.6+, **Unity** 6+, **Web** (Phaser 4 2D, three.js 3D). Picked per project
  with `/select-engine`. Ships to web and/or Android/iOS, declared per project.
- **Production lane** (default): the full pipeline with Gates A/B/C, which stop and ask you.
  **Prototype lane**: a short brief, greybox art, no gates; `/promote` flips it to production.
- Three ways in: `/new-game`, `/install-to-existing-game <path>` or `/start-from-reference`.

Engines, gates, feature contracts and the art-only install: [How it works](docs/how-it-works.md).
Engine install: [Engine setup](docs/engine-setup.md).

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
- [Setup](docs/setup.md): prerequisites, existing games, updating, keys, MCP, first checks.
- [How it works](docs/how-it-works.md): lanes, gates, contracts, engines.
- [What is included](docs/whats-included.md) and [What the harness can do](docs/tools-and-abilities.md).
- [Troubleshooting](docs/troubleshooting.md) and the [Glossary](docs/glossary.md).
- [Getting started (long form)](GETTING-STARTED.md) and the [docs index](docs/README.md).

## Contributing

Pull requests are welcome. Sign off every commit (DCO), run the tests, and see
[`CONTRIBUTING.md`](CONTRIBUTING.md) for the flow and the repository layout. Report security issues
privately: [`SECURITY.md`](SECURITY.md). Community standards:
[`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md).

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
