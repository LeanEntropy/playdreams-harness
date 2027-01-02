<!-- on-demand: when/how to consult the pd-game-design-knowledge MCP (game-design knowledge). Read before discovery phase. -->
# pd-game-design-knowledge MCP — usage notes

The hosted `pd-game-design-knowledge` MCP (tools `mcp__playdreams__gdk_*`, served by the unified `playdreams` server; opened by your PlayDreams key) carries the genre
taxonomy (the PlayDreams Taxonomy), design guides, camera guides, and feature templates. While the local
GDK server is still installed (a pending migration), it is the fallback when pd-game-design-knowledge is unavailable.
Tool schemas + parameters load with the tools (inventory: `mcp-quick-reference.md`) — this file is
only what the schemas can't tell you:

- **Sequence (discovery → GDD):** `search_genres` → `get_genre_details` (the "what": mechanics, UI,
  win/lose) → `get_game_design_guide` (the "how/why": psychology, balance, testing, pitfalls) →
  `get_camera_guide`.
- **genre_id format** is `category/subcategory/genre` (e.g. `casual/puzzle/match-3`). Record it
  once (`scope-state.mjs set-genre <id>`); afterwards a convention question ("how big is a
  hotbar?", "where does the pause button go?") is answered from `get_genre_details` before anyone
  asks the user (`_questioning.md` rule 1).
- **Camera types** are enumerable via `get_available_cameras`; guides ship GDScript starters with
  parameter **ranges**, not fixed values — tune by feel testing.
- **Screens:** a result that names a screenshot URL is fetched with
  `node .playdreams/scripts/gdk-screen.mjs <url>`; then Read the absolute path it prints. A genre's
  whole Reference screens section: save the `get_genre_details` text to a file and run
  `node .playdreams/scripts/gdk-reference-screens.mjs <file> --fetch`.
- **Competitor study** (screens, flows, features): follow `_competitor-study.md` — 3 to 5
  competitors, every screen, convention vs choice, stop at saturation, a `patterns.md` board in
  `.playdreams/var/civi/refs/<study>/` checked by `pattern-check.mjs board`.
- **Technical design:** carry the chosen camera system + the genre's UI patterns into the architecture.
- **Monetization strategy (ads-first vs IAP-first):** the audience-split doctrine, the near-win
  "more moves" economy, and habituate-then-starve currency tuning live in `_economy-design.md`;
  the genre guides carry the level-design side (match-3 guide's Monetization Framework, the
  difficulty guide's Near Win levels). Read both when the brief declares a revenue model.
- **Market validation (when the brief needs it):** drive the `deep-research` skill with these angles —
  player behavior + pain points in the genre; competitor landscape (top titles, positioning,
  strengths/weaknesses, differentiation gaps); platform/technical trends; regulatory flags (kids, ads,
  gambling-likes). Market claims must be web-verified — never internal knowledge alone.
- The knowledge is reference, not prescription — it never overrides user preference.

## Failures

Classify from the actual tool result first. Run `node .playdreams/scripts/pd-key.mjs status --json`
only when the design-knowledge tools (`gdk_*` or the legacy names) are missing. Key problems follow `_pd-key-setup.md`. The fix
goes first in `nextSteps`. The table is `classifyGdkFailure()` in
`.playdreams/scripts/lib/gdk-failure.mjs` (tests pin this page to it):

| Input | `kind` | `action` |
|---|---|---|
| tools absent, status `missing`/`rotated`/`revoked`/`suspended`/`untrusted-folder`/`unknown` | `key` | `ask-before-continuing`; `line = "[MCP] unavailable: pd-game-design-knowledge (<reason>). Fix: <fixLine(reason)>"` |
| tools absent, status `ok` | `reconnect` | `ask-before-continuing`; `fix = fixLine("untrusted-folder")` |
| `{error:"scope_forbidden"}` | `scope` | `ask-before-continuing`; fix `fixLine("scope-forbidden", {service:"pd-gdk"})` |
| `{error:"rate_limited", retryAfterSec ≤ 60}` | `rate` | `wait-and-retry`, `retry 1`, `waitSec` |
| `rate_limited` > 60 s, `content_unavailable`, HTTP ≥ 500, status `unreachable` | `transient` | `retry-once-then-internal`; `line = "[MCP] unavailable: pd-game-design-knowledge (<error>). Proceeding with internal knowledge for <thing>."` |
| `{error:"quota_exhausted"}` | `quota` | `ask-before-continuing`; `line = "[MCP] unavailable: pd-game-design-knowledge (daily quota reached)."` |
| `isError` with `Genre not found`/`Missing required parameter`/`Unknown` text | `not-found` | `search-then-valid-id` |
| anything else with `isError` | `unknown-error` | `retry-once-then-internal` |
| no error | `ok` | `continue` |

- `ask-before-continuing`: relay `line` (and `fix`) and ask the user before going on without pd-game-design-knowledge.
- `wait-and-retry`: wait `waitSec`, retry the call once. `retry-once-then-internal`: retry once,
  then relay `line` and proceed with internal knowledge. `search-then-valid-id`: run `search_genres`
  and call again with a returned `genre_id`.
- Every outcome records its verdict: `node .playdreams/scripts/telemetry.mjs verdict --server pd-game-design-knowledge
  --tool <t> --match direct|partial|none`.
