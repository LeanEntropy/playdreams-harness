# Domain ownership — the default routing rule

<!-- GENERATED:domains -->
Three domains, three owners. This is the DEFAULT: absent an explicit per-request user override, the
domain's agent handles the work.

| Domain | Owner | Covers |
|---|---|---|
| Art / visual | **Jen** (`/jen`, `Task(subagent_type="jen")`) | visual direction, palette, style, UI look and theme, sprites/shaders/assets, screenshot verdicts, VFX plan |
| Game & product design | **Civi** (`/civi`, `Task(subagent_type="civi")`) | the brief, GDD and feature docs, core loop, mechanics, progression, balance, pillars, scope, narrative, economy model |
| Growth & marketing | **Dani** (`/dani`, `Task(subagent_type="dani")`) | positioning, store presence and listings, ASO, UA/CPI/LTV/ROAS, marketing copy, store images, growth model |
<!-- /GENERATED:domains -->

## It covers questions, not just files

The single-writer table in the doctrine governs who WRITES an artifact. This rule governs who
**handles the request** — issues, questions, opinions, quick calls. Answering "which blue should the
HUD be?" inline as the orchestrator is the exact failure this rule exists to stop, and no file was
written in it.

## The two legitimate ways to honour it

- **Adopt** the persona (`/jen` `/civi` `/dani`) — conversation plus light work, in that agent's voice.
- **Dispatch** the agent (`Task(subagent_type=…)`) — heavy, open-ended, or context-hungry work.

Handling it as the orchestrator is not one of them.

## What the orchestrator still keeps

Only what is intrinsically its own: the gate ledger (read and stamp), gates A/B/C with the user,
routing and model resolution, the harness-insights log, and the live user
conversation. Engineering and implementation are unchanged — they stay on the impl dispatch lane
(`/write-plan` → `/execute-plan`), not on a domain agent.

Borderline calls:

- A UI *scene wiring* task is implementation; the *look* of it is Jen's.
- A *feature's* design is Civi's; building the feature is the impl lane.
- Store *deployment mechanics* are tooling; the *listing text and images* are Dani's.
- When a task genuinely spans a domain and implementation, sequence it: the domain agent decides,
  the impl dispatch builds.

## Override is explicit and per-request

The user may always say "just answer it yourself", "skip Jen", "don't involve Civi for this". That
override applies to THAT request and does not carry forward.

Never infer an override from urgency, triviality, or the task looking small. "It's just a colour
tweak" is precisely the case that erodes the rule — a light Jen adoption costs one command.

## Advisory enforcement

`hooks/domain-routing-advisory.mjs` (a PreToolUse(Task) core inside `pretool-dispatch.mjs`) prints a
non-blocking nudge when a clearly domain-shaped dispatch goes to a generic agent
(`general-purpose`, `claude`, `Explore`, `Plan`, or none). It **never blocks**: routing intent is
not decidable from free text to a denial's confidence.

It is deliberately conservative — it fires only on one strong domain phrase or two distinct weaker
terms, stays silent when more than one domain matches (that shape is harness meta-work), and is
suppressed by an implementation/review label or by override text in the dispatch. A missed nudge is
cheaper than a noisy one. Silence is therefore never evidence that routing was correct; the rule
above is, and the nudge only catches the obvious lapses.
