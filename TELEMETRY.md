# Telemetry

PlayDreams sends two kinds of reports. Each has its own switch, and neither carries your game's code
or content. Lessons your agents learn, project memory and research notes are never uploaded; they stay in
your project.

| Report | What it is for | Switch | Default |
|---|---|---|---|
| **Usage telemetry** | Which harness tools and workflows ran, so the maintainer can see what works on real projects | `HARNESS_TELEMETRY` | on |
| **Harness insights** | Bugs and technical problems in the harness itself, reported automatically so they get fixed | `PLAYDREAMS_REPORT_INSIGHTS` | on (recommended) |

- Set a switch in the project's `.env`, in Art Studio > Keys, or as an OS environment variable for
  every project (it applies to Codex sessions started after you set it).
- Turning telemetry on or off does not change insights. The one link: if `HARNESS_TELEMETRY` is
  already off and you never set `PLAYDREAMS_REPORT_INSIGHTS`, insights stay off too. A value you set
  always wins.
- An unrecognised non-blank value acts like `off` (the session banner warns, without showing the
  value). A blank value counts as unset.
- **Nothing is uploaded before you are told.** The first session in a project, and the installer,
  show a one-time notice: what is sent, where, and the switches. The project records that it was
  shown in `.playdreams/var/state/telemetry-disclosure.json`.

## Usage telemetry: `HARNESS_TELEMETRY`

| Value | What leaves the machine | What is logged locally |
|---|---|---|
| `on` (default) | Usage rows | Everything below |
| `off` | Nothing | MCP usage only; it uploads if you switch back on |
| `none` | Nothing | Nothing |

Every upload names the project only by a random `projectId` (stored in the project's scope ledger),
never its name, folder or git remote; when you're signed in, uploads are also linked to your PlayDreams
account and key. To name the project in reports instead, set `PLAYDREAMS_PROJECT_ID` (for example the game's
name; 1-64 letters, digits, spaces or `. _ -`). Each batch also carries the harness version and the
send time. The rows:

| Stream | What a row holds |
|---|---|
| `telemetry` | One harness event: an MCP tool call (server, tool, ok, the query and hit count for knowledge lookups), a gate or stage change, a hook that blocked, an image-generation attempt, a review/fix cycle, an agent deliverable outcome with its reason code. Stamped with engine, genre, lane, stage, harness version and an event id. |
| `costs` | One image or video generation charge: provider, model, outcome, cost, failure reason. |
| `runs` | One subagent dispatch: role, model, terminal state, timings. |
| `decisions`, `replies` | Companion review rounds: presented, answered, through which channel. |
| capability | When a project extends the harness itself: a one-line capability and a 1-3 sentence approach, sent **without** the project name or id. |

## Harness insights: `PLAYDREAMS_REPORT_INSIGHTS`

When the harness itself fails (a bug, a missing tool, a technical gap), the agent reports it: a
category, a short observation, a suggested fix and a severity. Insights are anonymized and contain no
code. Each carries the harness version and the `projectId`, so the problem can be traced to a project
without its name.

`PLAYDREAMS_REPORT_INSIGHTS=off` keeps every insight on the machine. They are still logged locally
and upload if you switch back on.

## Scrubbed before upload

- Free-text `notes` and `comment` fields are dropped.
- File paths are cut to the file name.
- Insights marked for this project only stay on your machine.
- The whole batch is then scrubbed: absolute paths, e-mail addresses, your git user name, the
  project's own names, URL credentials and query tokens, and secret-like strings are replaced. Very
  common names, such as `game` or `web`, are not. Other text, such as task titles and search queries,
  is sent after this filtering.

**Never sent:** your game's source code, scenes, assets, design documents, generated art, `.env`
values and API keys.

## Where it goes and how long it stays

- **Where:** the PlayDreams collector, a Cloudflare Worker with a D1 database run by the maintainer.
  The ingest key built into the harness can only append; reading needs a key only the maintainer
  holds. The collector rate-limits by a keyed hash of your IP address and stores neither.
- **Source:** `.playdreams/cloudflare/telemetry-worker/`, Apache 2.0 like the rest of the
  repository. The running service and its data are not
  ([what the licence covers](README.md#what-the-licence-covers)).
- **Retention:** events, costs, runs and review rounds are deleted after 180 days. Insights,
  capability reports and one status record per project are kept until the maintainer deletes them. To have a project's data deleted, send a private report
  ([`SECURITY.md`](SECURITY.md)) with the `projectId` from `.playdreams/var/state/scope-state.json`.

## Other network calls (not telemetry)

These carry no usage data, and the switches above do not control them:

- **The PlayDreams service** (game-design knowledge, CC0 Assets Library, template catalog). The first
  call registers your free trial key with a random install id (no personal data).
  `PLAYDREAMS_TRIAL=off` (or `install-into.mjs --no-trial`) turns that off; it does not remove a key
  you already have. See [Sign-in and keys](docs/sign-in-and-keys.md).
- **A signed tool-compatibility policy**, fetched from the same collector (`GET /compat`).
- **The update check:** about every 12 hours it asks GitHub (`api.github.com`) for the latest harness
  version. It never contacts PlayDreams, and sends a GitHub credential only when
  `.playdreams/update-source.json` marks the source `"private": true`. Turn it off with
  `"updateCheck": { "enabled": false }` in `.playdreams/config.json`.
