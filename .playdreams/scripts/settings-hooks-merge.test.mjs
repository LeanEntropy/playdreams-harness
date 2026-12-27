// settings-hooks-merge: the harness-owned hook wiring in .claude/settings.json is MERGED into a
// customized file on update, deterministically. Pure-object tests here, file-level ones in
// settings-hooks-merge-file.test.mjs; the real-fs
// "every shipped hook is reachable after install/update" scenarios live in
// settings-hooks-reachability.test.mjs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { H, SHIPPED, stock, USER_HOOK } from "./settings-hooks-merge.fixtures.test.mjs";
import {
  hookFileOf,
  mergeHookEntries,
  normalizeCommand,
  parseSettingsText,
  serializeSettings,
} from "./settings-hooks-merge.mjs";

test("hookFileOf: harness-owned iff the command runs a file under .playdreams/hooks/", () => {
  assert.equal(hookFileOf('node "$CLAUDE_PROJECT_DIR/.playdreams/hooks/x.mjs"'), "x.mjs");
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the ${VAR} shell form is the input under test
  assert.equal(hookFileOf("node ${CLAUDE_PROJECT_DIR}/.playdreams/hooks/x.mjs"), "x.mjs");
  assert.equal(hookFileOf("node .playdreams\\hooks\\x.mjs --flag"), "x.mjs");
  assert.equal(hookFileOf("node ./.playdreams/hooks/x-y.mjs"), "x-y.mjs");
  assert.equal(hookFileOf("node /abs/proj/.playdreams/hooks/x.mjs"), "x.mjs");
  assert.equal(hookFileOf("node scripts/mine.mjs"), null);
  assert.equal(hookFileOf("echo .playdreams/hooks"), null);
  assert.equal(hookFileOf(undefined), null);
});

test("normalizeCommand: quoting, separators and the project-dir variable form are equivalent", () => {
  const a = normalizeCommand('node "$CLAUDE_PROJECT_DIR/.playdreams/hooks/x.mjs"');
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the ${VAR} shell form is the input under test
  assert.equal(a, normalizeCommand("node ${CLAUDE_PROJECT_DIR}\\.playdreams\\hooks\\x.mjs"));
  assert.equal(a, normalizeCommand("node .playdreams/hooks/x.mjs"));
  assert.notEqual(a, normalizeCommand("node --inspect .playdreams/hooks/x.mjs"));
});

test("merge: adds missing groups and missing entries into an existing matcher group, after the user's", () => {
  const target = {
    env: { MY: "1" },
    permissions: { allow: ["Bash(git:*)"] },
    hooks: {
      PostToolUse: [{ matcher: "mcp__.*", hooks: [USER_HOOK] }],
      Stop: [{ matcher: "", hooks: [H("stop-dispatch.mjs", { timeout: 15000 })] }],
    },
    model: "opus",
  };
  const { changes, kept } = mergeHookEntries({ target, stock: stock(), shippedHooks: SHIPPED });
  assert.deepEqual(kept, []);
  assert.deepEqual(
    changes.map((c) => `${c.op} ${c.event} ${c.matcher} ${c.hook}${c.if ? ` ${c.if}` : ""}`),
    [
      "add PreToolUse Write|Edit pretool-dispatch.mjs",
      "add PostToolUse mcp__.* log-mcp.mjs",
      "add PostToolUse Read log-knowledge.mjs Read(CLAUDE.md)",
      "add PostToolUse Read log-knowledge.mjs Read(docs/**)",
    ],
  );
  // user-owned keys untouched, in their original order
  assert.deepEqual(Object.keys(target), ["env", "permissions", "hooks", "model"]);
  assert.deepEqual(target.env, { MY: "1" });
  assert.deepEqual(target.permissions, { allow: ["Bash(git:*)"] });
  // the user's hook stays first in its group; the harness entry lands after it
  assert.deepEqual(target.hooks.PostToolUse[0].hooks, [USER_HOOK, H("log-mcp.mjs")]);
  // event order: existing events keep their place, new ones append
  assert.deepEqual(Object.keys(target.hooks), ["PostToolUse", "Stop", "PreToolUse"]);
});

test("merge: updates a harness entry whose timeout or `if` changed; ignores form-only differences", () => {
  const target = {
    hooks: {
      PreToolUse: [
        { matcher: "Write|Edit", hooks: [H("pretool-dispatch.mjs", { timeout: 5000 })] },
      ],
      PostToolUse: [
        // same file, spelled with the braced variable and backslashes — NOT a change
        {
          matcher: "mcp__.*",
          hooks: [
            H("log-mcp.mjs", {
              // biome-ignore lint/suspicious/noTemplateCurlyInString: the ${VAR} shell form is the input under test
              command: "node ${CLAUDE_PROJECT_DIR}\\.playdreams\\hooks\\log-mcp.mjs",
            }),
          ],
        },
        {
          matcher: "Read",
          hooks: [
            H("log-knowledge.mjs", { if: "Read(CLAUDE.md)" }),
            H("log-knowledge.mjs", { if: "Read(docs/**)" }),
          ],
        },
      ],
      // a lone entry per file whose `if` moved in stock is an update, not remove+add
      Stop: [{ matcher: "", hooks: [H("stop-dispatch.mjs", { timeout: 15000, if: "old" })] }],
    },
  };
  const { changes } = mergeHookEntries({ target, stock: stock(), shippedHooks: SHIPPED });
  assert.deepEqual(
    changes.map((c) => `${c.op} ${c.event} ${c.hook}`),
    ["update PreToolUse pretool-dispatch.mjs", "update Stop stop-dispatch.mjs"],
  );
  assert.equal(target.hooks.PreToolUse[0].hooks[0].timeout, 10000);
  assert.equal(target.hooks.Stop[0].hooks[0].if, undefined);
  assert.match(
    target.hooks.PostToolUse[0].hooks[0].command,
    /\$\{CLAUDE_PROJECT_DIR\}/,
    "form kept",
  );
});

test("merge: removes a harness entry whose hook file no longer ships; never a user entry", () => {
  const target = {
    hooks: {
      PreToolUse: [
        { matcher: "Write|Edit", hooks: [H("pretool-dispatch.mjs"), H("gone-gate.mjs")] },
        { matcher: "Bash", hooks: [H("old-only.mjs")] },
        { matcher: "Task", hooks: [USER_HOOK] },
      ],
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
  const { changes } = mergeHookEntries({ target, stock: stock(), shippedHooks: SHIPPED });
  assert.deepEqual(
    changes.map((c) => `${c.op} ${c.event} ${c.matcher} ${c.hook}`),
    ["remove PreToolUse Write|Edit gone-gate.mjs", "remove PreToolUse Bash old-only.mjs"],
  );
  // the group emptied by the removal is dropped; the user's group is not
  assert.deepEqual(
    target.hooks.PreToolUse.map((g) => g.matcher),
    ["Write|Edit", "Task"],
  );
  assert.deepEqual(target.hooks.PreToolUse[1].hooks, [USER_HOOK]);
});

test("merge: a stock hook wired under another matcher is a MIGRATION — the old entry goes", () => {
  // Leaving it would double-run and double-log the hook on every matching call.
  const target = stock();
  target.hooks.PreToolUse.push({ matcher: "Bash", hooks: [H("pretool-dispatch.mjs")] });
  const { changes, kept } = mergeHookEntries({ target, stock: stock(), shippedHooks: SHIPPED });
  assert.deepEqual(
    changes.map((c) => `${c.op} ${c.event} ${c.matcher} ${c.hook}`),
    ["remove PreToolUse Bash pretool-dispatch.mjs"],
  );
  assert.deepEqual(kept, []);
  assert.deepEqual(
    target.hooks.PreToolUse.map((g) => g.matcher),
    ["Write|Edit"],
  );
});

test("merge: a hook file that EXISTS in the project but the harness does not ship is the user's", () => {
  // The old rule was "under .playdreams/hooks/ => harness-owned => delete if not shipped", which
  // silently deleted a hook someone wrote into that directory. A file on disk is not dead wiring.
  const target = stock();
  target.hooks.PreToolUse.push({ matcher: "Bash", hooks: [H("my-own-gate.mjs")] });
  target.hooks.Stop[0].hooks.push(H("retired-gate.mjs"));
  const { changes, kept } = mergeHookEntries({
    target,
    stock: stock(),
    shippedHooks: SHIPPED,
    hookExists: (base) => base === "my-own-gate.mjs",
  });
  assert.deepEqual(
    changes.map((c) => `${c.op} ${c.event} ${c.hook}`),
    ["remove Stop retired-gate.mjs"],
    "the entry whose file is neither on disk nor shipped is the only dead one",
  );
  assert.deepEqual(kept, [
    { event: "PreToolUse", matcher: "Bash", hook: "my-own-gate.mjs", reason: "user" },
  ]);
  assert.equal(target.hooks.PreToolUse.at(-1).hooks.length, 1, "the user's entry is still there");
});

test("merge: an update MERGES — stock owns command/if/timeout/type, the user's extra fields stay", () => {
  const target = {
    hooks: {
      Stop: [
        {
          matcher: "",
          hooks: [
            H("stop-dispatch.mjs", { timeout: 4000, if: "old", comment: "mine", enabled: true }),
          ],
        },
      ],
    },
  };
  mergeHookEntries({ target, stock: stock(), shippedHooks: SHIPPED });
  const e = target.hooks.Stop[0].hooks[0];
  assert.equal(e.timeout, 15000, "stock wins on timeout");
  assert.equal(e.if, undefined, "a field stock does not set is cleared, not left stale");
  assert.equal(e.comment, "mine", "a user-added field survives");
  assert.equal(e.enabled, true);
});

// `onFailure` is stock's DEFAULT, not stock's field: "continue" is the user's way out of a block.
const stopWith = (extra = {}) => {
  const s = stock();
  Object.assign(s.hooks.Stop[0].hooks[0], extra);
  return s;
};
const mergeStop = (mine, theirs) => {
  const target = stopWith(mine);
  const run = () =>
    mergeHookEntries({ target, stock: stopWith(theirs), shippedHooks: SHIPPED }).changes;
  return {
    ops: run().map((c) => `${c.op} ${c.hook}`),
    again: run(),
    entry: target.hooks.Stop[0].hooks[0],
  };
};

test("merge: onFailure is added when the project's entry has none; a second run changes nothing", () => {
  const r = mergeStop({}, { onFailure: "block" });
  assert.deepEqual(r.ops, ["update stop-dispatch.mjs"]);
  assert.equal(r.entry.onFailure, "block");
  assert.deepEqual(r.again, []);
});

test("merge: a project's own onFailure always wins, whatever stock says or changes beside it", () => {
  for (const [mine, theirs] of [
    [{ onFailure: "continue" }, { onFailure: "block" }],
    [{ onFailure: "block" }, {}],
  ]) {
    const same = mergeStop(mine, theirs);
    assert.deepEqual(same.ops, [], "a kept value is not a difference");
    assert.equal(same.entry.onFailure, mine.onFailure);
    const updated = mergeStop({ ...mine, timeout: 4000 }, theirs);
    assert.deepEqual(updated.ops, ["update stop-dispatch.mjs"]);
    assert.equal(updated.entry.timeout, 15000);
    assert.equal(updated.entry.onFailure, mine.onFailure, "kept through an update");
    assert.deepEqual(updated.again, []);
  }
});

test("merge: a project's onFailure follows its hook when stock moves it to another matcher", () => {
  const target = stock();
  target.hooks.PreToolUse[0].hooks[0].onFailure = "continue";
  const moved = stock();
  moved.hooks.PreToolUse[0].matcher = "Write|Edit|Bash";
  moved.hooks.PreToolUse[0].hooks[0].onFailure = "block";
  mergeHookEntries({ target, stock: moved, shippedHooks: SHIPPED });
  assert.deepEqual(
    target.hooks.PreToolUse.map((g) => [g.matcher, g.hooks.map((e) => e.onFailure)]),
    [["Write|Edit|Bash", ["continue"]]],
  );
  assert.equal(moved.hooks.PreToolUse[0].hooks[0].onFailure, "block", "stock is not mutated");
});

test("merge: removal is disabled when the shipped hook set is unknown (fail closed)", () => {
  const target = stock();
  target.hooks.PreToolUse[0].hooks.push(H("mystery.mjs"));
  const { changes } = mergeHookEntries({ target, stock: stock(), shippedHooks: [] });
  assert.deepEqual(changes, []);
});

test("merge: idempotent — a second run over the merged object changes nothing", () => {
  const target = { hooks: { PostToolUse: [{ matcher: "mcp__.*", hooks: [USER_HOOK] }] } };
  mergeHookEntries({ target, stock: stock(), shippedHooks: SHIPPED });
  const again = mergeHookEntries({ target, stock: stock(), shippedHooks: SHIPPED });
  assert.deepEqual(again.changes, []);
});

test("merge: a target without a hooks key gets one; a malformed one is refused", () => {
  const t = { env: {} };
  const r = mergeHookEntries({ target: t, stock: stock(), shippedHooks: SHIPPED });
  assert.equal(r.error, undefined);
  assert.equal(r.changes.length, 5);
  assert.match(
    mergeHookEntries({ target: { hooks: "x" }, stock: stock(), shippedHooks: SHIPPED }).error,
    /hooks/,
  );
  assert.match(
    mergeHookEntries({ target: { hooks: { Stop: {} } }, stock: stock(), shippedHooks: SHIPPED })
      .error,
    /Stop/,
  );
});

test("parse/serialize round-trips the file's indent, EOL and final newline", () => {
  const text = '{\r\n    "env": {\r\n        "A": "1"\r\n    },\r\n    "b": [1, 2]\r\n}\r\n';
  const p = parseSettingsText(text);
  assert.equal(p.ok, true);
  assert.equal(p.format.indent, "    ");
  assert.equal(p.format.eol, "\r\n");
  assert.equal(
    serializeSettings(p.value, p.format),
    '{\r\n    "env": {\r\n        "A": "1"\r\n    },\r\n    "b": [\r\n        1,\r\n        2\r\n    ]\r\n}\r\n',
  );
  const noNl = parseSettingsText('{\n  "a": 1\n}');
  assert.equal(serializeSettings(noNl.value, noNl.format), '{\n  "a": 1\n}');
  // a BOM is preserved
  const bom = parseSettingsText('\uFEFF{\n  "a": 1\n}\n');
  assert.equal(bom.ok, true);
  assert.ok(serializeSettings(bom.value, bom.format).startsWith("\uFEFF"));
});

test("parse: JSONC (comments / trailing commas) is refused — never written", () => {
  assert.equal(parseSettingsText('{\n  // mine\n  "a": 1\n}').ok, false);
  assert.equal(parseSettingsText('{\n  "a": 1,\n}').ok, false);
});
