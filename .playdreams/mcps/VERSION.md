# Proprietary MCPs — Targeted Versions

| Field | Value |
|---|---|
| Targeted version | n/a — proprietary MCPs (no semver; surface tracked by date) |
| Model training cutoff (approx) | n/a — model has no public training data on these proprietary MCP surfaces |
| Last review | 2026-05-22 |
| Default endpoint host | asset-bank: `asset-bank-mcp.civentropy.workers.dev` (self-hosted Cloudflare; configured in `.mcp.json`) |
| Risk level | **MEDIUM** — APIs evolve; tool surfaces may add or rename tools. Local proxies and self-hosting are planned (strategic plan #3 MCP registry refactor). |

## Tracked MCPs

| Server | Purpose | Stable as of | Notes |
|---|---|---|---|
| `pd-game-design-knowledge` | Genre taxonomy, camera guides, feature templates, game-design guidance | 2026-11-12 | hosted (PlayDreams key); 8 tools; intent-detection upstream of BMAD GDD |
| `pd-godot-engineering` | Implementation blueprints, system recipes, GDScript validation, addon library | 2026-05-22 | 4 tools today; expansion to live editor bridge is OUT of scope here — that adoption lands as a separate MCP (strategic plan #10) |
| `pd-asset-bank` | CC0 Assets Library: 75,786 CC0 assets (234 packs); search/browse/get_pack_contents/import-manifest/info | 2026-06-21 | **SELF-HOSTED** Cloudflare Worker + D1 + R2 (`asset-bank-mcp.civentropy.workers.dev`), bearer-gated through **pd-auth** (per-user PD keys verified over a Service Binding, one shared daily quota; owner manages users and imported legacy tokens with `pd-admin.mjs`; consumers set `PLAYDREAMS_MCP_TOKEN`); 5 tools (project-usage/consistency/generate-image dropped). Self-hosted asset-bank Worker; files in R2. |

## Required reading for code-writing agents

Before invoking a proprietary MCP tool:

1. Read this file to confirm the tool you intend to use is still listed.
2. If the tool surface has changed (a tool was renamed or removed), prefer
   `list_tools` over assumed names.
3. The endpoint host is overridable via env vars / `.mcp.json` — do not
   hardcode `playdreams-staging.up.railway.app` in new code.
4. The community Godot live-bridge MCP (godot-mcp-pro or similar) is a
   separate concern from these proprietary MCPs and gets its own registry
   entry per strategic plan #10.
