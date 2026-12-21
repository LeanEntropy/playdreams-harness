// Shared fixtures for the settings-hooks-merge tests: a stock settings.json shape, the hook
// entry factory, and a user-owned hook.
export const H = (name, extra = {}) => ({
  type: "command",
  command: `node "$CLAUDE_PROJECT_DIR/.playdreams/hooks/${name}"`,
  timeout: 10000,
  ...extra,
});
export const USER_HOOK = { type: "command", command: "node scripts/my-lint.mjs", timeout: 5000 };
export const SHIPPED = [
  "pretool-dispatch.mjs",
  "log-mcp.mjs",
  "log-knowledge.mjs",
  "stop-dispatch.mjs",
];

export function stock() {
  return {
    hooks: {
      PreToolUse: [{ matcher: "Write|Edit", hooks: [H("pretool-dispatch.mjs")] }],
      PostToolUse: [
        { matcher: "mcp__.*", hooks: [H("log-mcp.mjs")] },
        {
          matcher: "Read",
          hooks: [
            H("log-knowledge.mjs", { if: "Read(CLAUDE.md)" }),
            H("log-knowledge.mjs", { if: "Read(docs/**)" }),
          ],
        },
      ],
      Stop: [{ matcher: "", hooks: [H("stop-dispatch.mjs", { timeout: 15000 })] }],
    },
  };
}
