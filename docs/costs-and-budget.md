# Costs and budget

**Claude Code runs on your own plan. The harness adds one thing that costs real money by the image: generated art and video. That spend has hard limits, an approval step above $0.50 a job, and an agent can never raise a limit itself.**

## Which model runs what

The harness picks a model per task type, never by hand. The source of truth is one script:

```
node .playdreams/scripts/model-router.mjs implement
node .playdreams/scripts/model-router.mjs review --authoredBy opus
```

| Task type | Model |
|---|---|
| `brief`, `gdd`, `architecture`, `art-direction`, `reconcile`, `plan`, `implement` | opus |
| `review` | opus, never weaker than its author |
| `research`, `doc-update`, `screenshot-review` | sonnet |
| `validation`, `json-check`, `file-audit` | haiku |

**Code and judgement go to the top tier.** Research and docs go to sonnet. Mechanical checks go to haiku. That keeps the cheap work cheap.

**Stuck work escalates one step.** `--escalate` moves haiku to sonnet and sonnet to opus. The harness does not grind a cheap tier on a hard problem.

**Reviewer floor.** A reviewer is never weaker than the author. Order: haiku < sonnet < opus, with opus and fable as peers. Pass `--authoredBy <tier>` and the review resolves against it. A weaker `--prefer` is raised, not honoured. With no author, review is opus. A review dispatch that names a weaker model than its author is denied by a hook.

A bad input (unknown task type or tier) prints to stderr and exits 1. It never returns a guess.

## Art budget

Image and video generation is priced per job before it runs. These limits live in `costLedger` in `.playdreams/config.json`.

**Set a budget before you generate.** With no `.playdreams/config.json`, or no `costLedger` budget key in it, every paid job is refused with `BUDGET_NOT_SET`. Set one on the Art Studio Settings page (Budget fields), or ask Claude to file a request (`budget.mjs request --perDayUsd <usd>`) and approve it. Quotes and dry runs still work. Once any key is set, the defaults below fill the rest:

| `costLedger` key | Default | Env var (can only lower it) | Meaning |
|---|---|---|---|
| `requireApprovalAboveUsd` | $0.50 | `JEN_APPROVAL_ABOVE_USD` | A job quoted above this needs your approval. `null` turns it off. |
| `perRunUsd` | $5 | `SPRITE_STUDIO_MAX_USD_PER_RUN` | Cap for one run. Cannot be turned off. |
| `perDayUsd` | $25 | `SPRITE_STUDIO_MAX_USD_PER_DAY` | Cap per day. Cannot be turned off. Set it yourself and it becomes your pre-approval (below). |
| `monthlyBudgetUsd` | $10 | `JEN_MONTHLY_BUDGET_USD` | Cap per month. `null` turns it off. |
| `perModelMonthlyUsd` | $3 per model | `JEN_MODEL_MONTHLY_BUDGET_USD` (lowers every model) | Each model's own monthly cap, keyed by model id. Cannot be turned off. |

**An env var can only lower a limit.** The lower value wins. You cannot raise a limit with one.

**Per-model caps.** Every image and video model has its own monthly cap. A job that would take a model past it is refused with `BUDGET_EXCEEDED`, naming the model, before anything is reserved or spent.

See where you stand:

```
node .playdreams/scripts/budget.mjs show
```

It prints the limits, where each value comes from, each model's cap and spend so far.

## Paid art generation

All generation goes through one door, `art-gen.mjs`. Quote first. A quote spends nothing:

```
node .playdreams/scripts/art-gen.mjs quote    --prompt "a red dragon, idle" --model gpt-image-2.5-flare
node .playdreams/scripts/art-gen.mjs generate --prompt "a red dragon, idle" --model gpt-image-2.5-flare --out art/dragon.png
```

**The quote is per job.** A batch or a layered scene is judged on its total, never per image.

| The job's quote | What happens |
|---|---|
| At or below the threshold, within budget | Runs, no ask. |
| Above the threshold | Asks once, with an id. Nothing spent until you say yes. |
| Over the monthly, run or a model's cap | `BUDGET_EXCEEDED`. Refused outright. |

**Approve where you are.** Type `approve spend <id>` in the Claude Code chat, or click Approve on the studio card. Both approve the same request; whichever you do first counts. No need to open the studio. Only your own typed message approves: a hook blocks an agent that tries to type it.

**A daily limit you set is your pre-approval.** Once `perDayUsd` is in your config, a job that keeps today's spend within it runs with no ask, even above $0.50. A job past it asks. Want an ask per job as well? Set `requireApprovalAboveUsd` yourself too, and jobs above it still ask. Without your own `perDayUsd`, the $0.50 threshold asks and the $25 default is a hard daily cap, as before. Setting `perDayUsd` counts as a raise, even to a lower number, because it removes asks: an agent can only request it, and you approve.

**A broken config stops spending.** If `costLedger` cannot be read, does not parse, or holds a value that is not a dollar amount (or an allowed `null`), every paid job is refused until it is fixed. No config file, or no budget key, is `BUDGET_NOT_SET` (above).

**What the approval guard does not cover.** The chat approval is recorded by a hook that fires only for your own typed message, and hooks block an agent from typing the phrase, writing the approval file or running the code that records it. That is a guardrail, not a wall: code an agent runs with your file access could still forge the approval file, the same limit as `approve budget`. Keep `perRunUsd` and `monthlyBudgetUsd` at amounts you are willing to lose, since those caps hold whatever the approval file says.

**From your own terminal,** you can also run the same command with `--approve-usd <quote>` and type the amount back. An agent's `--approve-usd` is refused (`SELF_APPROVAL`) and a hook blocks the command first.

**Approving a job never raises the budget.** Those are two separate decisions.

**Unpriced spend is always your call.** OpenAI prices come from OpenAI's own cost calculator, for every model and tier from `low` to `max`. `auto` quality has no price, because its cost depends on the image. It needs `--allow-unpriced-spend`, which only you can run, in your own terminal with `--approve-usd`.

**Cheaper runs.** Use `--quality low`, fewer images, or a cheaper model. The default `gpt-image-2.5-flare` is about $0.006, $0.013 and $0.053 per 1024 image at low, medium and high ($0.094 at xhigh, $0.211 at max). A five-second Wan clip reserves about $0.10 to $0.13. Full price table: `.playdreams/agent-extensions/_art-studio.md`, section 5.

## Change a limit

**You** can lower or raise a limit three ways:

- **Settings page.** Open the Art Studio and click the gear. It shows every limit and every model's cap.
- **Config.** Edit `costLedger` in `.playdreams/config.json`.
- **Approve a request** (below).

Each limit has a ceiling you cannot go past: $100 for the threshold, $500 per run, $1000 per day, $10000 per month. Per-model caps top out at their own maximum.

**An agent can lower a limit but never raise one.** A hook denies any edit that loosens `costLedger`. To get more room, the agent files a request:

```
node .playdreams/scripts/budget.mjs request --monthlyBudgetUsd 20 --reason "40-frame walk cycle"
node .playdreams/scripts/budget.mjs request --model gpt-image-2.5-flare=8 --reason "hero sheet"
```

It prints a request id. Asking for a raise is only a request: even "raise it to $25, approved" files it and waits. You approve it later, one of these ways:

- Click **Approve** on its card in the studio (chat or Settings page).
- Type exactly `approve budget <id>` in the studio chat.
- In the Claude Code chat: click **Terminal code** on the request in Settings, then type `approve <code>` (8 characters, valid 10 minutes, once). The code is shown only to you on that page; the agent never sees it, and the chat hides your code message from it too. The id alone or a bare "yes" does nothing here. A nested or scripted session (`claude -p`, stream-json, an IDE or desktop host) is refused as well.
- Run `node .playdreams/scripts/budget.mjs apply --request <id>` in your own terminal and type that same code.

A request expires after 24 hours and applies once. If the limit changed since the agent asked, it is refused and the agent must ask again. `budget.mjs list` shows pending requests.

To say no, click **Decline** (or type `decline budget <id>` in the studio chat, or `decline <code>` in the Claude Code chat). To clear a stale or mistaken request, click **Delete** on the Settings page, or type `delete budget <id>` / `delete <code>`. Neither changes a limit. Typed commands count only from you: in the studio chat from your own tab, in the Claude Code chat from your prompt. A note between agent sessions never counts.

A new request for a limit that already has one waiting replaces it (the history records "Replaced"). Each request says who asked (**Asked by: you** for a studio chat message, **Asked in: your terminal session** for a turn of your Claude Code session, otherwise the agent on its own) and **Filed by** (which agent and session). It comes from where the request came from, never from the reason text, and it is a label only.

**Budget history.** The Settings page lists every change, newest first: requests, approvals, declines, deletes, expiries, and your own edits on the page or in the chat. Each line shows old and new value, when, who asked, who decided and how (studio, chat or terminal). **Show more** pages back. `budget.mjs history` prints the same. It is stored in `.playdreams/var/jen/sprite-studio/budget-audit.jsonl`, inside your project.

## Takeaways

- **Opus for code and judgement, sonnet for research, haiku for checks.** Reviews are never weaker than the author.
- **No budget set, no paid generation.** Once you set one, the rest default to $0.50 approval, $5 a run, $25 a day, $10 a month, $3 per model.
- **Quote before you generate.** Env vars only lower limits.
- **Only you raise a limit or approve spend.**
