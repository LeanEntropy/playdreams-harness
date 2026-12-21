<!-- on-demand: asset sourcing conventions + style-scoring semantics. Read before adding art/audio. -->
# CC0 Assets Library — usage notes

The CC0 Assets Library: 71,500+ CC0 assets (public domain, no attribution required) via the `pd-asset-bank` tools (`mcp__playdreams__assets_*`). Tool
schemas load with the tools (inventory: `mcp-quick-reference.md`) — this file is the semantics:

- **Style scoring:** pass `project_id` to `search_assets` → results carry `styleScore` (0–100) and
  `styleMatch` ("Excellent" 85+, "Good" 65+, "Fair" 45+, "Poor" <45). Weights: +30 same pack, +20 same
  art style, +10 same author, −30 conflicting styles.
- **Workflow:** search in natural language with `project_id` and present top matches WITH scores;
  prioritize Excellent/Good — **warn, don't block** on conflicts. (`get_project_assets` and
  `get_consistency_suggestions` were dropped in the Cloudflare move.)
- This is the **sourcing** path, not generation — generation is `_image-generation.md`.
- 3D: prefer GLB (single file, web-optimized).
- **Sketchfab (optional second 3D source):** when `SKETCHFAB_API_KEY` is set in the project `.env`,
  the playdreams MCP lists `char_sketchfab_search` (public search, send only the query) and
  `char_sketchfab_import` (asks the owner's approval card; never downloads on its own). Search both
  this library and Sketchfab for 3D models; CC0 / CC BY 4.0 only. No key → the tools are absent.
