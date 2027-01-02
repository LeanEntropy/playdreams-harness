# Security Guardrails for Exported Godot Games

**Scope: Godot projects, for whichever targets the project declares** — web (HTML5, games run in user browsers via iframe), Android, and/or iOS. Mandatory for all GDScript in such projects. Rules that only matter for the web target are flagged *(web)*; the rest apply to every Godot export. For Unity projects, skip this file — C# rules live in `engines/unity/agent-extensions/coding-standards.md`.

## FORBIDDEN APIs (never use)

- **`OS.execute()` / `OS.create_process()` / `OS.kill()`** - Process execution. Sandboxed in web but establishes dangerous patterns. Use signals and scene tree instead.
- **`OS.shell_open()`** - Opens arbitrary URLs/protocols. No safe alternative in web context.
- **`JavaScriptBridge.eval()` with dynamic content** *(web)* - NEVER concatenate variables into eval strings. This is a code injection vector. Only hardcoded string literals are acceptable.
- **`Expression.execute()` with user input** - Dynamic code evaluation. Use explicit logic branches instead.
- **`FileAccess.open()` with `..` or absolute paths** - Path traversal. ALWAYS use `user://` prefix for all file operations.
- **`DirAccess` write operations outside `user://`** - Filesystem escape. Restrict all writes to `user://`.

## RESTRICTED APIs (use with care)

- **`HTTPRequest` / `HTTPClient`** - ALWAYS use HTTPS URLs. Validate URL strings are not user-controlled. Never send sensitive data over HTTP.
- **`JavaScriptBridge.eval()` with static strings** - Acceptable but keep to a minimum. Document why it is needed.
- **`ResourceLoader.load()` with variables** - ALWAYS use string literals or `preload()`. Never pass user input as a resource path.
- **`ClassDB.instantiate()` with user input** - Use explicit match/if chains for allowed class names, never pass raw input.
- **`GDScript.new()`** - Dynamic script creation. Prefer preloaded scripts and explicit references.

## Input and Network Safety

- Sanitize all text from `LineEdit`, `TextEdit`, and `RichTextLabel` BBCode before display or storage.
- Strip or escape BBCode tags from user input to prevent UI injection.
- All HTTP requests MUST target HTTPS endpoints. Reject `http://` URLs.
- Never embed secrets, API keys, or tokens in exported game code -- on web, browser users can read all shipped files; on mobile, an APK/IPA is trivially unpacked. Treat every exported build as readable.
- A DELIBERATE fixture credential (a fake key a redaction test must CONTAIN to prove it redacts) carries a per-line `// gitleaks:allow` marker on the line holding it. The allowlist in `.playdreams/scripts/gitleaks-allow-scope.test.mjs` is the COMPLETE set of carriers (each with its reason); a new carrier is a failing test and a reviewed diff there. It is the narrow, reviewable exception to the never-commit-a-secret rule, not a way to quiet a scanner.

## Mobile signing secrets (Android / iOS)

- Signing secrets are NEVER committed: the Android keystore + its key/store passwords, and iOS provisioning profiles / certificates. The starter templates' `.gitignore` already excludes `export_credentials.cfg` and keystores -- keep secrets there and inject them from the local environment at build time.
- The export presets themselves (package id, icons, orientation, texture compression) ARE committed -- they carry no secret and define the project's declared mobile targets.
