<!-- on-demand: when to plan first, and development discipline. The plan format itself is in the write-plan skill. Read when planning implementation. -->
# Indie Development Discipline

Fast prototyping with guardrails to prevent expensive debugging cycles.

**Exception:** For trivially simple games (<100 lines), skip /write-plan per system prompt guidance.

## Skill Invocation for Coding Tasks

When the user asks you to implement, build, create, or code something:

1. **Invoke `/write-plan` FIRST** - Create an implementation plan before writing any code. The skill holds the plan format; no plugin is needed
2. **Then invoke `/execute-plan`** - Execute the plan with verification checkpoints

| Command | What it does |
|---------|--------------|
| `/brainstorm` | Design exploration with questions and trade-offs |
| `/write-plan` | Detailed implementation plan with bite-sized tasks |
| `/execute-plan` | Execute plan with subagents (mode-aware review depth) |

**Natural language triggers:**
- "Let's brainstorm this" or "Help me design this" -> invoke `/brainstorm`
- "Plan this out first" -> invoke `/write-plan`
- "Follow the plan" -> invoke `/execute-plan`

---

## Before Writing Code (Part of /write-plan)

### Template Familiarization
When creating a plan, you MUST read the template FIRST:

1. **Read `project.godot`** - Identify autoloads and project settings
2. **Read existing autoloads/singletons** - What APIs already exist?
3. **Note existing patterns:** Logging API, events/signals, file structure
4. **USE existing patterns** - Don't invent new ones that conflict

### Light Task Planning
Before implementing a feature:
1. List the files you'll create/modify
2. Note dependencies between them

---

## When Things Break (DEBUGGING DISCIPLINE)

### Step 1: Stop and Scope
Don't guess. First, understand the scope of the problem: use the **Grep tool**
(`pattern: "problematic_pattern"`, `glob: "**/*.gd"`) — never shell out to
`grep -r` (not portable on Windows).

### Step 2: Root Cause

| Symptom | Likely Cause |
|---------|--------------|
| "Class hides autoload" | You created `class_name X` where X is already an autoload |
| "Method not found" | Wrong API (check template's actual methods) |
| "Resource not found" | Wrong path (use glob to find actual location) |

### Step 3: Fix ALL Occurrences
Fix every instance in one pass, then run the compile check in `.playdreams/engines/<engine>/doctrine.md`.

---

## Quick Reference

| Situation | Action |
|-----------|--------|
| **User asks to implement something** | **Invoke `/write-plan` then `/execute-plan`** |
| User says "help me design" | Invoke `/brainstorm` |
| Created 1-3 files | Run the engine manual's compile check before continuing |
| Need to edit a file | Read it first |
| Build failed | Grep for scope, root cause, fix ALL |
| User asks if done | Run verification BEFORE answering |
