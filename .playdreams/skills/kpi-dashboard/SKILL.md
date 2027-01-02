---
name: kpi-dashboard
description: Render the game's economy + growth KPIs (solvency verdict, sinks/sources, positioning, UA verdict, measured vs assumed metrics) into one self-contained HTML page and give the director the file to open and share. MAIN SESSION ONLY. ADVISORY, never a gate. Run on "show me the KPIs", "make a dashboard", "share the economy/growth numbers", or when offered at the end of economy-model-generation / growth-model-generation.
globs: [".playdreams/var/state/economy-model.json", ".playdreams/var/dani/growth-model.json", ".playdreams/var/dani/growth-observations.json", ".playdreams/var/dani/results/growth-review.json"]
mainSessionOnly: true
---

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
3. **Give the user the path** to open in a browser. Codex has no page to publish to: the user sends the
   file to whoever should see it. Say that it is a **snapshot** with a generated-at time.

## Guardrails

- **No secrets, ever.** The script reads only the four JSON inputs — no env values, keys, the
  telemetry report key or paths outside the project — and redacts secret-looking strings. Never
  hand-edit the page to add data; change the inputs and re-run.
- **Snapshot, not live.** The page cannot fetch; re-run step 2 to refresh it.
- **Modeled ≠ measured.** Keep the page's epistemic labels; never describe a modeled LTV or ROAS
  as a forecast.
