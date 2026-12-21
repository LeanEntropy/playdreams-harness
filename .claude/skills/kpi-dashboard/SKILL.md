---
name: kpi-dashboard
description: Render the game's economy + growth KPIs (solvency verdict, sinks/sources, positioning, UA verdict, measured vs assumed metrics) into one self-contained HTML page and publish it as a private claude.ai Artifact the director can open and share. MAIN SESSION ONLY — the Artifact tool is a Claude Code tool, never a script. ADVISORY, never a gate. Run on "show me the KPIs", "make a dashboard", "share the economy/growth numbers", or when offered at the end of economy-model-generation / growth-model-generation.
globs: [".playdreams/var/state/economy-model.json", ".playdreams/var/dani/growth-model.json", ".playdreams/var/dani/growth-observations.json", ".playdreams/var/dani/results/growth-review.json"]
mainSessionOnly: true
---
<!-- GENERATED from .playdreams/skills/kpi-dashboard/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# KPI Dashboard (Civi or Dani, MAIN session)

One page for the director: Civi's economy read and Dani's growth read side by side. Whoever runs it
— Civi and Dani both feed it; ownership of the inputs does not change. **An offer, never a gate:**
no hook, no ledger stamp, no auto-route; never interrupt a mid-feature build.

## What the page shows

- **Economy** — the solvency verdict (recomputed from `economy-model.json` with the same simulator
  `economy-review.mjs` runs), its summary, modeled relative LTV, findings, sensitivity stability,
  provenance counts, sources (faucets), sinks (drains), segments.
- **Growth** — positioning (audience, hook, promise, differentiators), the UA verdict from
  `results/growth-review.json` (`scalable|marginal|underwater|unmeasured`, ROAS, LTV, CPI, conquest
  gate), each benchmark labeled measured / researched / assumed, and the measured cohorts.
- **Absent = unmeasured.** A missing model shows "not modelled yet"; a missing review or cohort file
  shows "unmeasured". Nothing absent is ever shown as good. A review older than the growth model is
  flagged stale.

## Steps

1. **Refresh the inputs first (optional, cheap)** so the snapshot is current:
   `node .playdreams/scripts/economy-review.mjs` and `node .playdreams/scripts/growth-review.mjs`.
   Skip either when its model does not exist — the page shows that state honestly.
2. **Render the page:**
   ```bash
   node .playdreams/scripts/kpi-dashboard.mjs [--title "<game name>"]
   ```
   It writes `.playdreams/var/tracking/kpi-dashboard.html` (gitignored; ≤ 256 KB, inline CSS, no
   external resources, light + dark) and prints the absolute path. Exit 1 = over the size cap.
3. **Publish it** with the Artifact tool, passing that printed path as `file_path` (and a short
   `icon` such as `chart` on the first publish). The first publish creates a **private** page;
   republishing the **same file path** later updates the **same URL** — never pick a new path.
4. **Tell the user**, in one or two lines: the link; that it is **private until they share it**;
   that it is a **snapshot** with a generated-at time, stale until this skill runs again.

## Guardrails

- **No secrets, ever.** The script reads only the four JSON inputs — no env values, keys, the
  telemetry report key or paths outside the project — and redacts secret-looking strings. Never
  hand-edit the page to add data; change the inputs and re-run.
- **Snapshot, not live.** The page cannot fetch; re-run steps 2–3 to refresh it.
- **Modeled ≠ measured.** Keep the page's epistemic labels; never describe a modeled LTV or ROAS
  as a forecast.
- **Main session only.** Subagents and scripts have no Artifact tool; a dispatched agent may run
  step 2 and hand back the path, and the main session publishes.
