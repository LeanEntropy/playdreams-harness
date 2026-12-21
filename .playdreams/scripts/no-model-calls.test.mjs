// NO SCRIPT-SIDE MODEL CALLS. The harness runs INSIDE Claude Code: Claude Code IS the model, so a
// harness script never needs to call one. Judgement belongs in a turn — a session running a command,
// or writing to the pinned region of the daily log as the work happens.
//
// WHY THIS TEST EXISTS. `precompact-save.mjs` carried a second summary path that POSTed to
// api.anthropic.com whenever ANTHROPIC_API_KEY was set. Inside Claude Code that key does not exist,
// so the path never ran, was never noticed, and quietly looked like a working feature for months —
// while on any install that DID export the key (API-key auth, or a project .env) it billed a silent
// model call on every compaction. Nothing checked. Now something does: the rule is decidable, so it
// is a test and not a sentence asking anyone to remember (Non-negotiable #8).
//
// SCOPE, deliberately narrow — the two things that are actually wrong:
//   * naming an LLM provider ENDPOINT (api.anthropic.com, api.openai.com/v1/chat|responses, …);
//   * reading a text-LLM API KEY from the environment.
// NOT in scope: image generation (jen-*), which needs an external API because a session cannot emit
// a PNG, and the Codex CLI, which is a subprocess with its own auth chosen for review independence.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOTS = [HERE, resolve(HERE, "..", "hooks")];

// Image generation is the one legitimate reason a harness script talks to a provider directly.
const IMAGE_GEN = /^(jen-|art-)/;

const TEXT_LLM_ENDPOINT =
  /api\.anthropic\.com|api\.openai\.com\/v\d[^"'`\s]*\/(?:chat\/completions|responses|completions)|generativelanguage\.googleapis\.com[^"'`\s]*generateContent/;
const TEXT_LLM_KEY = /\bANTHROPIC_API_KEY\b/;

function sources() {
  const out = [];
  for (const root of ROOTS) {
    for (const name of readdirSync(root)) {
      if (!name.endsWith(".mjs") || name.endsWith(".test.mjs")) continue;
      if (IMAGE_GEN.test(name)) continue;
      out.push({ name, text: readFileSync(join(root, name), "utf8") });
    }
  }
  return out;
}

/** The finding list for one corpus — exported so the probe below can prove the rule FIRES. */
export function modelCallFindings(files) {
  const found = [];
  for (const { name, text } of files) {
    // A comment saying the path was deleted must not itself trip the guard, so only CODE counts:
    // strip full-line comments before matching.
    const code = text
      .split("\n")
      .filter((l) => !l.trimStart().startsWith("//") && !l.trimStart().startsWith("*"))
      .join("\n");
    if (TEXT_LLM_ENDPOINT.test(code)) found.push(`${name} -> text-LLM endpoint`);
    if (TEXT_LLM_KEY.test(code)) found.push(`${name} -> ANTHROPIC_API_KEY`);
  }
  return found.sort();
}

test("no harness script calls a text LLM or reads a text-LLM API key", () => {
  assert.deepEqual(
    modelCallFindings(sources()),
    [],
    "a harness script is calling a model — Claude Code IS the model; put the judgement in a turn " +
      "(a command, or the session writing above the daily log's pinned marker) instead",
  );
});

// The guard proves itself: a rule that has never been seen to fire is not known to work.
test("the guard FIRES on a reintroduced model call", () => {
  const probe = [
    {
      name: "probe-endpoint.mjs",
      text: 'const r = request({ hostname: "api.anthropic.com", path: "/v1/messages" });',
    },
    { name: "probe-key.mjs", text: "const k = process.env.ANTHROPIC_API_KEY;" },
  ];
  assert.deepEqual(modelCallFindings(probe), [
    "probe-endpoint.mjs -> text-LLM endpoint",
    "probe-key.mjs -> ANTHROPIC_API_KEY",
  ]);
});

test("the guard does NOT fire on a comment describing the deleted path", () => {
  const doc = [
    {
      name: "precompact-save.mjs",
      text: "// There used to be a path that POSTed to api.anthropic.com when ANTHROPIC_API_KEY was set.",
    },
  ];
  assert.deepEqual(modelCallFindings(doc), []);
});
