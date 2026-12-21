import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { migrate, stripLocal } from "./studio-jen-migrate.mjs";
import { readState } from "./studio-jen-state.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const LOCAL = {
  permissions: { allow: ["Bash(ls)"] },
  hooks: {
    Stop: [
      {
        matcher: "",
        hooks: [{ type: "command", command: "node .playdreams/hooks/studio-rewake.mjs" }],
      },
    ],
    SessionStart: [
      {
        matcher: "",
        hooks: [
          { type: "command", command: "node tools/jen-track-session.mjs" },
          { type: "command", command: "node tools/mine.mjs" },
        ],
      },
    ],
  },
};

test("stripLocal drops rewake and the Jen tracker, keeps the rest, indent and CRLF", () => {
  const text = JSON.stringify(LOCAL, null, 4).replace(/\n/g, "\r\n");
  const r = stripLocal(text);
  assert.equal(r.removed.length, 2);
  assert.ok(r.text.includes("\r\n"));
  assert.ok(r.text.startsWith('{\r\n    "permissions"'));
  const j = JSON.parse(r.text);
  assert.equal(j.hooks.Stop, undefined);
  assert.deepEqual(
    j.hooks.SessionStart[0].hooks.map((h) => h.command),
    ["node tools/mine.mjs"],
  );
  assert.equal(stripLocal('{"a":1}').text, '{"a":1}', "nothing to remove: byte for byte");
});

test("preview prints a digest; apply needs it; the legacy session joins the history", () => {
  const root = makeTempDir("jen-mig-");
  try {
    mkdirSync(join(root, ".claude"));
    mkdirSync(join(root, "tools"));
    writeFileSync(join(root, ".claude/settings.local.json"), JSON.stringify(LOCAL, null, 2));
    writeFileSync(join(root, "tools/.jen-session.json"), JSON.stringify({ sessionId: "old-1" }));
    const p = migrate(root);
    assert.equal(p.ok, true);
    assert.match(p.lines.join("\n"), /would remove Stop/);
    assert.equal(migrate(root, { apply: true, digest: "nope" }).ok, false);
    assert.ok(
      readFileSync(join(root, ".claude/settings.local.json"), "utf8").includes("studio-rewake"),
    );
    const a = migrate(root, { apply: true, digest: p.digest });
    assert.equal(a.ok, true);
    assert.ok(
      !readFileSync(join(root, ".claude/settings.local.json"), "utf8").includes("studio-rewake"),
    );
    assert.equal(readState(root).state.history.at(-1).sessionId, "old-1");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
