// settings-hooks-merge, file level: mergeSettingsHooksFile over an injectable fs (merge / dry-run /
// manual item / skipped) and the report renderer. Pure-object semantics: settings-hooks-merge.test.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { SHIPPED, stock, USER_HOOK } from "./settings-hooks-merge.fixtures.test.mjs";
import {
  hookFileOf,
  mergeSettingsHooksFile,
  renderSettingsHooksReport,
} from "./settings-hooks-merge.mjs";

function fakeFs(files) {
  const norm = (p) => String(p).replaceAll("\\", "/");
  const writes = [];
  return {
    writes,
    readFileSync: (p) => {
      const k = norm(p);
      if (k in files) return files[k];
      throw new Error(`ENOENT ${k}`);
    },
    existsSync: (p) => norm(p) in files,
    readdirSync: (p) =>
      Object.keys(files)
        .filter((k) => k.startsWith(`${norm(p)}/`))
        .map((k) => k.slice(norm(p).length + 1))
        .filter((k) => !k.includes("/")),
    writeFileSync: (p, c) => {
      files[norm(p)] = c;
      writes.push(norm(p));
    },
  };
}

function sourceFiles(stockObj = stock()) {
  const f = { "SRC/.claude/settings.json": `${JSON.stringify(stockObj, null, 2)}\n` };
  for (const h of SHIPPED) f[`SRC/.playdreams/hooks/${h}`] = "// hook";
  f["SRC/.playdreams/hooks/log-mcp.test.mjs"] = "// never a hook";
  return f;
}

test("mergeSettingsHooksFile: merges into a customized file, keeps user bytes, then reports in-sync", () => {
  const custom = {
    env: { MY: "1" },
    hooks: { PostToolUse: [{ matcher: "mcp__.*", hooks: [USER_HOOK] }] },
  };
  const files = {
    ...sourceFiles(),
    "P/.claude/settings.json": `${JSON.stringify(custom, null, 4)}\n`,
  };
  const fs = fakeFs(files);
  const r = mergeSettingsHooksFile({
    fsLike: fs,
    sourceRoot: "SRC",
    targetPath: "P/.claude/settings.json",
  });
  assert.equal(r.status, "merged");
  assert.equal(r.written, true);
  assert.equal(r.changes.length, 5);
  const out = files["P/.claude/settings.json"];
  assert.match(out, /^ {4}"env"/m, "the file's own 4-space indent is kept");
  const parsed = JSON.parse(out);
  assert.deepEqual(parsed.env, { MY: "1" });
  assert.deepEqual(parsed.hooks.PostToolUse[0].hooks[0], USER_HOOK);
  const again = mergeSettingsHooksFile({
    fsLike: fs,
    sourceRoot: "SRC",
    targetPath: "P/.claude/settings.json",
  });
  assert.equal(again.status, "in-sync");
  assert.equal(again.written, false);
  assert.equal(fs.writes.length, 1, "in-sync writes nothing");
});

test("mergeSettingsHooksFile: --dry-run reports the changes and writes nothing", () => {
  const files = { ...sourceFiles(), "P/.claude/settings.json": '{\n  "env": {}\n}\n' };
  const fs = fakeFs(files);
  const r = mergeSettingsHooksFile({
    fsLike: fs,
    sourceRoot: "SRC",
    targetPath: "P/.claude/settings.json",
    dryRun: true,
  });
  assert.equal(r.status, "merged");
  assert.equal(r.written, false);
  assert.equal(r.changes.length, 5);
  assert.deepEqual(fs.writes, []);
  assert.ok(renderSettingsHooksReport(r, "[x]").some((l) => /would add/.test(l)));
});

test("mergeSettingsHooksFile: an unparsable (JSONC) target is a manual item with the missing entries", () => {
  const jsonc =
    '{\n  // my comment\n  "hooks": {\n    "Stop": [{ "matcher": "", "hooks": [{ "type": "command", "command": "node .playdreams/hooks/stop-dispatch.mjs" }] }]\n  }\n}\n';
  const files = { ...sourceFiles(), "P/.claude/settings.json": jsonc };
  const fs = fakeFs(files);
  const r = mergeSettingsHooksFile({
    fsLike: fs,
    sourceRoot: "SRC",
    targetPath: "P/.claude/settings.json",
  });
  assert.equal(r.status, "manual");
  assert.equal(r.written, false);
  assert.deepEqual(fs.writes, []);
  assert.equal(files["P/.claude/settings.json"], jsonc, "byte-identical");
  // provably-missing = hook files never mentioned in the text; stop-dispatch IS mentioned
  const missing = r.manual.entries.map(
    (e) => `${e.event} ${e.matcher} ${hookFileOf(e.entry.command)}`,
  );
  assert.deepEqual(missing, [
    "PreToolUse Write|Edit pretool-dispatch.mjs",
    "PostToolUse mcp__.* log-mcp.mjs",
    "PostToolUse Read log-knowledge.mjs",
    "PostToolUse Read log-knowledge.mjs",
  ]);
  const lines = renderSettingsHooksReport(r, "[update]");
  assert.ok(lines.some((l) => /MANUAL/.test(l) && /could not parse/.test(l)));
  assert.ok(lines.some((l) => /pretool-dispatch\.mjs/.test(l)));
});

test("mergeSettingsHooksFile: a hook file the project has but the harness does not ship is kept", () => {
  // The wiring points at a file that really exists in the target tree: that is a user hook, and
  // an update must not delete it. A pointer to a file that is not there is dead wiring, and does go.
  const custom = {
    hooks: {
      PreToolUse: [
        {
          matcher: "Bash",
          hooks: [
            { type: "command", command: "node .playdreams/hooks/my-own-gate.mjs" },
            { type: "command", command: "node .playdreams/hooks/retired-gate.mjs" },
          ],
        },
      ],
    },
  };
  const files = {
    ...sourceFiles(),
    "P/.claude/settings.json": `${JSON.stringify(custom, null, 2)}\n`,
    "P/.playdreams/hooks/my-own-gate.mjs": "// the user's own",
  };
  const fs = fakeFs(files);
  const r = mergeSettingsHooksFile({
    fsLike: fs,
    sourceRoot: "SRC",
    targetPath: "P/.claude/settings.json",
  });
  assert.deepEqual(
    r.changes.filter((c) => c.op === "remove").map((c) => c.hook),
    ["retired-gate.mjs"],
  );
  assert.deepEqual(r.kept, [
    { event: "PreToolUse", matcher: "Bash", hook: "my-own-gate.mjs", reason: "user" },
  ]);
  assert.match(
    renderSettingsHooksReport(r, "[update]").join("\n"),
    /user hook under \.playdreams\/hooks\//,
  );
  assert.ok(files["P/.claude/settings.json"].includes("my-own-gate.mjs"));
});

test("mergeSettingsHooksFile: a source without a stock settings.json is skipped, never an error", () => {
  const fs = fakeFs({ "P/.claude/settings.json": "{}\n" });
  const r = mergeSettingsHooksFile({
    fsLike: fs,
    sourceRoot: "SRC",
    targetPath: "P/.claude/settings.json",
  });
  assert.equal(r.status, "skipped");
  assert.deepEqual(fs.writes, []);
});

test("renderSettingsHooksReport: one line per change plus a summary; in-sync is one line", () => {
  const merged = {
    status: "merged",
    written: true,
    kept: [],
    manual: null,
    changes: [
      {
        op: "add",
        event: "PostToolUse",
        matcher: "Read",
        hook: "log-knowledge.mjs",
        if: "Read(docs/**)",
      },
      { op: "update", event: "Stop", matcher: "", hook: "stop-dispatch.mjs" },
      { op: "remove", event: "PreToolUse", matcher: "Bash", hook: "old.mjs" },
    ],
  };
  const lines = renderSettingsHooksReport(merged, "[update]");
  assert.equal(lines.length, 5, "3 changes, the summary, and the client-version note");
  assert.match(lines[4], /requires Claude Code >= 2\.1\.85/);
  assert.match(lines[0], /added PostToolUse\[Read\] log-knowledge\.mjs if=Read\(docs\/\*\*\)/);
  assert.match(lines[1], /updated Stop\[\(all\)\] stop-dispatch\.mjs/);
  assert.match(lines[2], /removed PreToolUse\[Bash\] old\.mjs/);
  assert.match(lines[3], /1 added, 1 updated, 1 removed/);
  const sync = renderSettingsHooksReport({
    status: "in-sync",
    changes: [],
    kept: [],
    manual: null,
  });
  assert.equal(sync.length, 1);
  assert.match(sync[0], /already in sync/);
});

test("mergeSettingsHooksFile: old millisecond limits become the shipped seconds; user values stay", () => {
  const text = readFileSync(new URL("../../.claude/settings.json", import.meta.url), "utf8");
  const shipped = JSON.parse(text);
  const old = JSON.parse(text);
  const entries = (s) =>
    Object.values(s.hooks).flatMap((gs) => gs.flatMap((g) => g.hooks.filter((e) => e.command)));
  for (const e of entries(old)) {
    if (!e.asyncRewake) e.timeout = 10000;
    delete e.onFailure;
  }
  const pre = old.hooks.PreToolUse[0];
  pre.hooks.push({ ...USER_HOOK });
  const run = (project) => {
    const files = {
      ...sourceFiles(shipped),
      "P/.claude/settings.json": `${JSON.stringify(project, null, 2)}\n`,
    };
    const r = mergeSettingsHooksFile({
      fsLike: fakeFs(files),
      sourceRoot: "SRC",
      targetPath: "P/.claude/settings.json",
    });
    return { r, out: JSON.parse(files["P/.claude/settings.json"]) };
  };
  const { r, out } = run(old);
  assert.equal(r.status, "merged");
  assert.deepEqual(out.hooks.PreToolUse[0].hooks.at(-1), USER_HOOK, "the user's hook is untouched");
  out.hooks.PreToolUse[0].hooks.pop();
  assert.deepEqual(out, shipped, "every harness hook has the shipped limit and onFailure");

  // The user's way out of a blocking hook survives the update that brings the new limits.
  pre.hooks[0].onFailure = "continue";
  const kept = run(old).out.hooks.PreToolUse[0].hooks[0];
  assert.equal(kept.onFailure, "continue");
  assert.equal(kept.timeout, shipped.hooks.PreToolUse[0].hooks[0].timeout);
});
