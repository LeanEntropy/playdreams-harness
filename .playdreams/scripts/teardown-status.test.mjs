import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { detectPython, KIT_REL, main, NO_KIT_HINT } from "./teardown-status.mjs";

const lines = [];
const io = { log: (l) => lines.push(l), error: (l) => lines.push(l) };
const fakePy = (version, unitypy) => (_bin, args) =>
  args.at(-1).includes("UnityPy")
    ? unitypy
      ? { status: 0, stdout: `${unitypy}\n` }
      : { status: 1, stdout: "" }
    : { status: 0, stdout: `${version}\n` };

test("Python is detected, never required: absent, too old, and missing UnityPy are all reported", () => {
  const none = () => ({ error: new Error("ENOENT") });
  assert.equal(detectPython({ exec: none }), null);
  assert.equal(detectPython({ exec: fakePy("3.8", "1.25") }), null);
  assert.deepEqual(detectPython({ exec: fakePy("3.12", null) }), {
    bin: "python3",
    version: "3.12",
    unitypy: null,
  });
});

test("off by default: status fails with the one-line how-to-enable; on: passes", () => {
  const root = makeTempDir("teardown-status-");
  try {
    lines.length = 0;
    const exec = fakePy("3.12", "1.25.3");
    assert.equal(main([], io, { cwd: root, exec }), 1);
    assert.ok(
      lines.some((l) => /referenceTeardown.*enabled.*true/.test(l)),
      lines.join("\n"),
    );
    mkdirSync(join(root, ".playdreams"));
    writeFileSync(
      join(root, ".playdreams", "config.json"),
      JSON.stringify({ referenceTeardown: { enabled: true } }),
    );
    assert.equal(main([], io, { cwd: root, exec }), 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the kit is optional: absent, status says so and names no kit path; present, the pip hint shows", () => {
  const root = makeTempDir("teardown-status-kit-");
  try {
    lines.length = 0;
    const none = () => ({ error: new Error("ENOENT") });
    main([], io, { cwd: root, exec: none });
    assert.ok(
      lines.some((l) => l.includes(NO_KIT_HINT)),
      lines.join("\n"),
    );
    assert.ok(!lines.some((l) => l.includes(KIT_REL)), lines.join("\n"));
    const kit = join(root, ...KIT_REL.split("/"));
    mkdirSync(kit, { recursive: true });
    writeFileSync(join(kit, "requirements.txt"), "UnityPy\n");
    lines.length = 0;
    main([], io, { cwd: root, exec: none });
    assert.ok(
      lines.some((l) => l.includes(`${KIT_REL}/requirements.txt`)),
      lines.join("\n"),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
