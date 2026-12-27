# Costs and budget

**Claude Code runs on your own plan. The one thing the harness adds that costs money per use is generated art and video. That spend has hard limits and an approval step, and an agent can never raise a limit or approve its own spend.**

## Which model runs what

The harness picks a model per task type through one script, never by hand:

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

**To change a model,** name it per task type in `.playdreams/config.json`. Updates keep the setting:

```json
"routing": { "implement": "fable", "research": "haiku" }
```

Then run `node .playdreams/scripts/projection-build.mjs` to refresh the table in `CLAUDE.md`. A misspelled task type or a damaged section gives a warning, and the default model stays.

- **Use the short names** `opus`, `sonnet`, `haiku` or `fable`. The router accepts any other name you set, but Claude Code may refuse it when it starts the agent.
- **A model the harness does not know has no rank.** A review by it, or of its work, goes ahead with a warning and is recorded as "rank not checked", never as passed.
- **Stuck work escalates one step** (`--escalate`: haiku to sonnet, sonnet to opus).
- **Reviewer floor:** a reviewer is never weaker than the author (haiku < sonnet < opus; opus and fable are peers). A weaker `--prefer` is raised; a review dispatch naming a weaker model is denied by a hook.
- An unknown task type or tier exits 1; it never returns a guess.

## Art budget

**Set a budget before you generate.** With no budget set, every paid job is refused with `BUDGET_NOT_SET` (quotes and dry runs still work). Set one on the Art Studio Settings page, put a limit in your project's `.env` (for example `SPRITE_STUDIO_MAX_USD_PER_DAY=10`), or let Claude file a request (`budget.mjs request --perDayUsd <usd>`) and approve it. Once any limit is set, the defaults fill the rest:

| `costLedger` key | Default | Variable | Meaning |
|---|---|---|---|
| `requireApprovalAboveUsd` | $0.50 | `JEN_APPROVAL_ABOVE_USD` | A job quoted above this needs your approval. `null` turns it off. |
| `perRunUsd` | $5 | `SPRITE_STUDIO_MAX_USD_PER_RUN` | Cap for one run. Always on. |
| `perDayUsd` | $25 | `SPRITE_STUDIO_MAX_USD_PER_DAY` | Cap per day. Always on. Set it yourself and it becomes your pre-approval (below). |
| `monthlyBudgetUsd` | $10 | `JEN_MONTHLY_BUDGET_USD` | Cap per month. `null` turns it off. |
| `perModelMonthlyUsd` | $3 per model | `JEN_MODEL_MONTHLY_BUDGET_USD` | Each model's monthly cap, keyed by model id. Always on. |

- **In your project's `.env` or `.env.local`, a variable sets the limit,** higher or lower, and wins over `.playdreams/config.json`. **Set anywhere else, such as in the shell, it can only lower a limit.**
- **Video counts too:** every Google Omni and Wan request is held to the same limits before it is sent.
  - If the provider refuses the job, the money goes back to your budget.
  - If the outcome is unknown, the full price stays counted.
  - A video that fails later counts at its full price for Google and RunComfy. For Alibaba Cloud the money goes back.
  - A finished Omni video is recorded at its real price when Google reports it, otherwise at the reserved price.
- **Google's video model is Gemini Omni 1.2 Flash;** Google shut Veo down. A monthly limit you set for Veo also holds for Omni until you set one for Omni. A Veo video that was still being made can't be collected, and its price stays counted. Google's own bill tells whether it was charged.
- **Google keeps a copy of each video,** with its prompt and pictures, for 55 days by default on the paid tier.
- **Closing a session can lose a paid request that is in progress,** such as an image, and its price stays counted. Sessions of one project share one Art Studio, so it can also be another session's request. Let running images finish before you close a session.
- **A job with a saved number is continued** by the next studio session, without paying again. After a crash this can take about 10 minutes.
- **A lost connection doesn't lose a paid video.** The studio keeps asking for it, also in later sessions, for as long as the provider keeps it. The price counts on the day the video arrives.
- **A paid job with an unknown outcome is never sent again.** Its price stays counted, and `pd_status` lists it under `unsettledPaidJobs`. The list also shows images of a batch that were never sent: they cost nothing, but they count in your limits. For a job with a job number, `node .playdreams/scripts/sprite-studio-reconcile.mjs` (video) or `sprite-studio-jobs-collect.mjs` (image) asks the provider. Without one, check the provider's bill.
- **Direct calls to Tripo, Meshy and Suno are refused** for agents, because they skip your limits. Web projects don't have this hook.
- **Per-model caps:** a job that would take a model past its cap is refused with `BUDGET_EXCEEDED` before anything is spent.
- **A broken config stops spending:** an unreadable `costLedger` or a value that is not a dollar amount (or an allowed `null`) refuses every paid job until fixed.
- `node .playdreams/scripts/budget.mjs show` prints each limit, its source, and each model's cap and spend.

## Paid art generation

Images are made through `art-gen.mjs`. It uses the budget of the project it is installed in, and refuses to run from another project (`WORKDIR_MISMATCH`). A quote spends nothing:

```
node .playdreams/scripts/art-gen.mjs quote    --prompt "a red dragon, idle" --model gpt-image-2.5-flare
node .playdreams/scripts/art-gen.mjs generate --prompt "a red dragon, idle" --model gpt-image-2.5-flare --out art/dragon.png
```

The quote is per job: a batch or layered scene is judged on its total.

| The job's quote | What happens |
|---|---|
| At or below the threshold, within budget | Runs, no ask |
| Above the threshold | Asks once, with an id; nothing spent until you say yes |
| Over the monthly, run or a model's cap | Refused (`BUDGET_EXCEEDED`) |

- **Failed image calls can count.** A refused request costs $0. After a server error, a timeout or a dropped connection you may have been billed, so the estimate counts against your limits.
- **Approve where you are:** type `approve spend <id>` in the Claude Code chat, or click Approve on the studio card. Only your own typed message counts; a hook blocks an agent from typing it.
- **Your own `perDayUsd` is your pre-approval:** a job that keeps today's spend within it runs without an ask, even above $0.50. Set `requireApprovalAboveUsd` too if you still want a per-job ask. Setting `perDayUsd` counts as a raise (it removes asks), so an agent can only request it.
- **From your own terminal:** add `--approve-usd <quote>` and type the amount back. An agent's `--approve-usd` is refused (`SELF_APPROVAL`).
- **Approving a job never raises the budget.**
- **Unpriced spend is your call:** `auto` quality has no price; it needs `--allow-unpriced-spend`, which only you can run, with `--approve-usd`. A model that is not on the harness's list is refused, even with your approval.
- **Cheaper runs:** `--quality low`, fewer images, or a cheaper model. The default `gpt-image-2.5-flare` is about $0.006 / $0.013 / $0.053 per 1024 image at low / medium / high ($0.094 xhigh, $0.211 max). A five-second Wan clip reserves about $0.10 to $0.13, an Omni clip $0.26 (3 seconds) to $0.75 (10 seconds). Full table: `.playdreams/agent-extensions/_art-studio.md`, section 5.

**The limit of the guard:** hooks block an agent from typing the approval phrase, writing the approval file or running the code that records it. That is a guardrail, not a wall: code running with your file access could still forge the file. Keep `perRunUsd` and `monthlyBudgetUsd` at amounts you are willing to lose.

**What the caps don't stop:** code that calls a provider directly with your key.

## Change a limit

**You** change a limit on the Settings page (the gear in Art Studio), in `costLedger` in `.playdreams/config.json`, or by approving a request. Ceilings: $100 threshold, $500 per run, $1000 per day, $10000 per month; per-model caps have their own maximum.

**An agent can lower a limit, never raise one.** A hook denies any edit that loosens `costLedger`. For more room it files a request:

```
node .playdreams/scripts/budget.mjs request --monthlyBudgetUsd 20 --reason "40-frame walk cycle"
node .playdreams/scripts/budget.mjs request --model gpt-image-2.5-flare=8 --reason "hero sheet"
```

Even "raise it to $25, approved" only files a request. Approve it one of these ways:

- Click **Approve** on its card in the studio (chat or Settings).
- Type exactly `approve budget <id>` in the studio chat.
- In the Claude Code chat: click **Terminal code** on the request in Settings, then type `approve <code>` (8 characters, valid 10 minutes, once). The agent never sees the code. A bare "yes" or the id alone does nothing, and nested or scripted sessions (`claude -p`, stream-json, IDE or desktop hosts) are refused.
- Run `node .playdreams/scripts/budget.mjs apply --request <id>` in your own terminal and type the same code.

A request expires after 24 hours, applies once, and is refused if the limit changed since. A newer request for the same limit replaces it. `budget.mjs list` shows pending ones.

- **Decline:** click **Decline**, or type `decline budget <id>` (studio chat) / `decline <code>` (Claude Code chat).
- **Delete** a stale request: **Delete** on Settings, or `delete budget <id>` / `delete <code>`. Neither changes a limit.
- Typed commands count only from you; a note between agent sessions never counts.
- Each request shows **Asked by** (you, your terminal session, or the agent on its own) and **Filed by** (agent and session). It is a label taken from where the request came from, never from its text.

**Budget history:** Settings lists every change, newest first (requests, approvals, declines, deletes, expiries, your own edits), with old and new value, who asked, who decided and how. `budget.mjs history` prints it; it is stored in `.playdreams/var/jen/sprite-studio/budget-audit.jsonl`.
