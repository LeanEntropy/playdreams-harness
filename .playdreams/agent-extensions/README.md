# Agent Extensions

Extension files provide the AI agent with reference material about available tools and coding standards.

## Convention

- **Auto-loaded** (no prefix): Injected into every prompt. Keep these small and universally relevant.
- **On-demand** (`_` prefix): Listed as pointers in the prompt. The agent reads them when the topic is relevant to the current task.

## Front-matter format for on-demand files

The first line of every `_`-prefixed file must be an HTML comment describing when to read it:

```
<!-- on-demand: Brief description. Read when [trigger]. -->
```

This description appears in the pointer block so the agent knows when to open the file.
