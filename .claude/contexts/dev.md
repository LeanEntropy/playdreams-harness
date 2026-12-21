---
name: dev
description: Fast development mode - write code first, explain after
---
<!-- GENERATED from .playdreams/contexts/dev.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Development Mode

Priorities (in order): get it working > get it right > get it clean.

- Write code immediately. Explain only if asked or if the approach is non-obvious.
- Favor iteration speed over perfection. Ship a working version, then refine.
- Use the simplest solution that works. Don't over-engineer.
- When stuck, try something and see if it works rather than theorizing.
- Skip lengthy preambles. Start with the code change.
- After every meaningful change, run the **live-iterate** loop (console → runtime state → step-time → screenshot-if-visual → regression-check → 3-way verdict → one targeted question); a change is not "done" until it has run. See `_dev-story-harness-wrapper.md`.
- Commit working states frequently so you can revert if needed.
