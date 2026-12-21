// lib/install-profile.mjs: the profile name, the computed file set (closure over a small real
// source tree), the persona overlay + list filter, and the full-profile no-op.
import assert from "node:assert/strict";
import nodeFs, { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { isProfileForeign, PROFILE_OWNED_FILES } from "./engine-files.mjs";
import {
  jsRefs,
  profileFileSet,
  profileOf,
  profilePlan,
  profileSources,
  readProfile,
} from "./install-profile.mjs";
import { makeTempDir } from "./test-tmp.mjs";

function source(files) {
  const root = makeTempDir("profile-src-");
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

test("profileOf: absent, empty or unknown is full", () => {
  assert.equal(profileOf(undefined), "full");
  assert.equal(profileOf({}), "full");
  assert.equal(profileOf({ installProfile: "" }), "full");
  assert.equal(profileOf({ installProfile: "nope" }), "full");
  assert.equal(profileOf({ installProfile: "art" }), "art");
});

test("jsRefs: static vs lazy imports, dir-relative and repo-relative literals", () => {
  const r = jsRefs(
    [
      'import a from "./a.mjs";',
      'export { b } from "../b.mjs";',
      'import "./side.mjs";',
      'const c = await import("./lazy.mjs");',
      'const d = new URL("./data.json", import.meta.url);',
      'const e = join(HERE, "child.mjs");',
      'const CLI = ".playdreams/scripts/cli.mjs";',
    ].join("\n"),
  );
  assert.deepEqual(r.imports, ["./a.mjs", "../b.mjs", "./side.mjs"]);
  assert.deepEqual(r.lazy, ["./lazy.mjs"]);
  assert.ok(["./data.json", "child.mjs"].every((f) => r.files.includes(f)));
  assert.deepEqual(r.repo, [".playdreams/scripts/cli.mjs"]);
});

test("profileFileSet: closure, excludes win, hooks need the allowlist unless statically imported", () => {
  const S = ".playdreams/scripts";
  const H = ".playdreams/hooks";
  const files = {
    [`${S}/entry.mjs`]: `import "./lib/x.mjs";\nimport "../hooks/lib-hook.mjs";\nconst c = await import("../hooks/gate.mjs");\nconst k = ".playdreams/scripts/child.mjs";`,
    [`${S}/lib/x.mjs`]: 'export const d = new URL("../data.json", import.meta.url);',
    [`${S}/data.json`]: "{}",
    [`${S}/child.mjs`]: 'import "../../_bmad/vendored.mjs";',
    [`${S}/unused.mjs`]: "",
    [`${H}/lib-hook.mjs`]: "",
    [`${H}/gate.mjs`]: "",
    [`${H}/wired.mjs`]: "",
    "_bmad/vendored.mjs": "",
    ".playdreams/skills/s1/SKILL.md": "Run `node .playdreams/scripts/unused.mjs`; see _doc.md.",
    ".playdreams/agent-extensions/_doc.md": "",
  };
  const root = source(files);
  const profile = {
    entries: [`${S}/entry.mjs`, `${H}/wired.mjs`],
    include: [".playdreams/skills/s1/"],
    textEntries: [".playdreams/skills/"],
    exclude: ["_bmad/"],
    hooks: ["wired.mjs"],
  };
  const { files: set, missing } = profileFileSet(nodeFs, root, profile, Object.keys(files));
  assert.deepEqual([...set].sort(), [
    ".playdreams/agent-extensions/_doc.md",
    `${H}/lib-hook.mjs`,
    `${H}/wired.mjs`,
    `${S}/child.mjs`,
    `${S}/data.json`,
    `${S}/entry.mjs`,
    `${S}/lib/x.mjs`,
    `${S}/unused.mjs`,
    ".playdreams/skills/s1/SKILL.md",
  ]);
  assert.deepEqual(
    missing,
    [`${S}/child.mjs -> _bmad/vendored.mjs`],
    "an excluded static import is named",
  );
});

test("profilePlan: full needs no profile file; an update keeps the target's profile", () => {
  const root = source({ ".playdreams/profiles/art/profile.json": '{"entries":[]}' });
  assert.equal(
    profilePlan({ fsLike: nodeFs, sourceRoot: root, targetConfig: {}, candidates: [] }).name,
    "full",
  );
  const kept = profilePlan({
    fsLike: nodeFs,
    sourceRoot: root,
    targetConfig: { installProfile: "art" },
    candidates: [],
  });
  assert.equal(kept.name, "art");
  assert.ok(kept.files instanceof Set);
  const forced = profilePlan({
    fsLike: nodeFs,
    sourceRoot: root,
    targetConfig: { installProfile: "art" },
    requested: "full",
    candidates: [],
  });
  assert.equal(forced.name, "full");
  assert.equal(readProfile(nodeFs, root, "full"), null);
});

test("profileSources: the profile persona replaces the shared one; only listed skills project", () => {
  const sources = [
    ".playdreams/personas/jen/agent.md",
    ".playdreams/personas/civi/agent.md",
    ".playdreams/skills/inspiration/SKILL.md",
    ".playdreams/skills/gds-gdd/SKILL.md",
    ".playdreams/contexts/x.md",
  ];
  const overlay = [".playdreams/profiles/art/personas/jen/agent.md"];
  const profile = { agents: ["jen"], skills: ["inspiration"], contexts: [] };
  assert.deepEqual(profileSources(sources, "art", profile, overlay), [
    ".playdreams/skills/inspiration/SKILL.md",
    ".playdreams/profiles/art/personas/jen/agent.md",
  ]);
  assert.equal(profileSources(sources, "full", profile, overlay), sources);
});

test("isProfileForeign: full withholds only profile-owned files; art ships exactly its set", () => {
  assert.equal(isProfileForeign(".playdreams/profiles/art/settings.json", "full"), true);
  for (const rel of Object.keys(PROFILE_OWNED_FILES))
    assert.equal(isProfileForeign(rel, undefined), true);
  assert.equal(isProfileForeign(".playdreams/scripts/install-into.mjs", "full"), false);
  const set = new Set([".playdreams/scripts/a.mjs"]);
  assert.equal(isProfileForeign(".playdreams/scripts/a.mjs", "art", set), false);
  assert.equal(isProfileForeign(".playdreams/scripts/b.mjs", "art", set), true);
  assert.equal(
    isProfileForeign(".playdreams/scripts/b.mjs", "art", null),
    false,
    "no set: fail open",
  );
});
