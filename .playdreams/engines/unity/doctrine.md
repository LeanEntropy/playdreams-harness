## Unity engine manual

The harness checks, by name, on Unity:

- **Compile check:** `unity-validate` (0 console errors) is compile-truth.
- **Tests:** `tests-run`, recorded through `unity-verify-record.mjs --section tests` — green before merge. `test-first.mjs`, editor closed: `node .playdreams/scripts/unity-test.mjs --project <dir> --mode EditMode --filter <class>` (rules: `unity-validate`). On "no Unity runner" (exit 2) `check --accept` still accepts.
- **Start check:** `unity-playmode-smoke`.
- **Capture:** `unity-capture`.
- **Style guide:** `.playdreams/engines/unity/agent-extensions/coding-standards.md`. **Read before writing C#.**
- **Web export:** HTTPS only, never embed secrets in exported code.
