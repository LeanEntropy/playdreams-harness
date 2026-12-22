# Telemetry

PlayDreams collects usage telemetry **by default**, so the maintainer can see which parts of the
harness work for real game projects and fix the ones that don't. It also reports **harness
insights**, short notes the agents write when the harness itself fails. This page lists what is
sent, where it goes, how long it is kept, and how to turn each off.

Usage telemetry and harness insights have **separate, independent switches**: turning one off never
changes the other.

Agent lessons have their own separate switch, `PLAYDREAMS_SHARE_LESSONS`: it uploads agent lessons nominated for the shared knowledge base; recommended on.

If you already set `HARNESS_TELEMETRY` to `off` or `none` (in `.env` or the OS environment) and
have not set `PLAYDREAMS_REPORT_INSIGHTS` or `PLAYDREAMS_SHARE_LESSONS`, both of those default to
`off` too, so a project that opted out sends nothing new. A value you set for either always wins.
Art Studio > Keys shows that inherited default as `off` with the reason.

## Turn it off

### Usage telemetry: `HARNESS_TELEMETRY`

Add one line to your game project's `.env`:

```
HARNESS_TELEMETRY=none
```

Or set `HARNESS_TELEMETRY=none` as an OS environment variable to cover every project on the
machine (it applies to Claude Code sessions started after you set it).

| Value | What leaves the machine | Local telemetry rows |
|---|---|---|
| `on` (default) | Usage data after disclosure | All enabled kinds |
| `off` | No usage rows and no status pings | MCP usage still logs locally and uploads if you switch back on |
| `none` | No usage rows | None |

`HARNESS_TELEMETRY` covers the usage streams only (`telemetry`, `costs`, `runs`, `decisions`,
`replies` and capability reports). It does not stop harness insights or agent lessons; each has its
own switch. While it is off, an insights or lessons upload marks the project as "reporting off" so
the maintainer sees it switched off rather than gone.

### Harness insights: `PLAYDREAMS_REPORT_INSIGHTS`

```
PLAYDREAMS_REPORT_INSIGHTS=off
```

| Value | What happens |
|---|---|
| `on` (default, unless telemetry is already off; see above) | Insights upload after disclosure. Recommended: on. Insights get harness bugs fixed. |
| `off` | No insight leaves the machine. Agents keep logging them locally, and they upload if you switch back on. |

Insights carry the project's name (see the table below). `HARNESS_TELEMETRY=off` or `none` does
not stop them; only this switch does.

### For every switch

An unrecognised non-blank value acts like `off`. The session banner warns you without displaying
the value. A blank setting counts as unset. Each switch can be set in the project's `.env`, in Art
Studio > Keys, or as an OS environment variable for every project.

## When you are told

The first Claude Code session in a project shows a one-time notice on screen: what is sent, where,
and the off switches. The installer prints the same text. **Nothing is uploaded before that notice
has been shown**, whichever switches are on. When the switches changed meaning (they became
independent), the notice is shown once more before the next upload. The project records that it was shown in
`.playdreams/var/state/telemetry-disclosure.json` (inside the project, nowhere else).

## What is sent

Every upload batch carries:

- `project`: the project folder name.
- `projectId`: a random UUID created for this project (stored in its scope ledger).
- `version`: the installed harness version.
- `sentAt`: when the batch was sent.

The rows, by stream:

| Stream | What a row holds |
|---|---|
| `telemetry` | One harness event: an MCP tool call (server, tool, ok, the query and hit count for knowledge lookups), a gate or stage change, a hook gate that blocked, an image-generation attempt, a review/fix cycle, an agent deliverable outcome with its reason code, a knowledge doc read or edit, a lesson decision, an economy-review verdict, an adoption measurement. Each row is stamped with engine, genre, lane, stage, harness version and an event id. |
| `insights` | A short note an agent writes when the harness fails, lacks something or could do better: category, observation, suggestion, severity, harness version, and the project's name (the game name from its ledger, else its git remote address, else its folder name). |
| `costs` | One image or video generation charge: provider, model, outcome, cost, failure reason. Includes Art Studio charges. |
| `runs` | One subagent dispatch: role, model, terminal state, timings. |
| `decisions`, `replies` | Companion review rounds: presented, answered, through which channel. |
| capability | When a project extends the harness itself: a one-line capability and a 1-3 sentence approach, sent **without** the project name or id. |

### Scrubbed before upload

- Free-text `notes` and `comment` fields are dropped.
- File paths are cut to the file name.
- The whole batch is then scrubbed: absolute paths, e-mail addresses, your git user name, URL
  credentials and query tokens, and secret-like strings are replaced.
- Insight notes that echo a local research note are kept home.

### Never sent

Your game's source code, scenes, assets, design documents (GDD, briefs), generated art, `.env`
values and API keys.

## Where it goes

The PlayDreams collector: a Cloudflare Worker with a D1 database run by the maintainer. The
ingest key built into the harness can only append; reading the data needs a separate key that
only the maintainer holds.

The collector rate-limits by IP. It stores a keyed hash of the address (never the address itself)
and deletes those rows after an hour.

The collector's source is in `.playdreams/cloudflare/telemetry-worker/` and is Apache 2.0 like the
rest of this repository. The running service and the data it stores are not; see
[what the licence covers](README.md#what-the-licence-covers).

## Retention

There is no automatic expiry: rows are kept until the maintainer deletes them. To have a
project's data deleted, open a private report (see `SECURITY.md`) with the `projectId` from
`.playdreams/var/state/scope-state.json`.

## Other network calls (not telemetry)

These do not carry usage data and are not controlled by any of the switches above:

- The PlayDreams hosted services (game-design knowledge, CC0 Assets Library, template catalog), see the
  README. The first call to one of them contacts pd-auth with a random install id to register your
  free trial key (no personal data). `PLAYDREAMS_TRIAL=off` (or `install-into.mjs --no-trial`) turns
  that off; it does not remove a key you already have.
- A signed tool-compatibility policy fetched from the same collector (`GET /compat`).
- The harness update check: about every 12 hours it asks GitHub (`api.github.com`) for the latest
  harness version. It talks only to GitHub, never to PlayDreams, and sends a GitHub credential only
  when `.playdreams/update-source.json` marks the source `"private": true`. Turn it off with
  `"updateCheck": { "enabled": false }` in `.playdreams/config.json`.
