// The [personas] banner lines (Task 3.7): only in their cases; cheap reads; never throws.
import assert from "node:assert/strict";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { test } from "node:test";
import { CAPS_LINE, heldLine, legacyLine, personaBannerLines } from "./persona-banner.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const ROLE = "---\nname: x\nlayer: role\n---\n\n# X\n";
const LEGACY = `---\nname: x\ndescription: ${"d".repeat(300)}\nrole: game-designer\n---\n\n# X\n`;

function project(files) {
  const root = makeTempDir("persona-banner-");
  for (const [rel, text] of Object.entries(files)) {
    const abs = nodePath.join(root, rel);
    nodeFs.mkdirSync(nodePath.dirname(abs), { recursive: true });
    nodeFs.writeFileSync(abs, text);
  }
  return root;
}
const P = (id) => `.playdreams/personas/${id}/agent.md`;
const CAPS = ".playdreams/personas/capabilities.json";
const ids = ["civi", "jen", "dani"];

test("a healthy role-layer project prints nothing", () => {
  const root = project({ [P("civi")]: ROLE, [P("jen")]: ROLE, [CAPS]: '{"roles":{}}' });
  assert.equal(personaBannerLines(root, { ids }), null);
});

test("a legacy persona is named once, the role-layer ones are not", () => {
  const root = project({ [P("civi")]: ROLE, [P("jen")]: LEGACY, [CAPS]: '{"roles":{}}' });
  assert.equal(personaBannerLines(root, { ids }), legacyLine("jen"));
});

test("the legacy line sends the user to the project overlay, not the harness-owned role file", () => {
  assert.equal(
    legacyLine("jen"),
    "[personas] jen: customized legacy persona — base updates do not reach it; take the role layer and move your lines to .playdreams/var/jen/persona.md",
  );
});

test("legacy personas held with a customized projector are called held, not customized", () => {
  const root = project({
    [P("civi")]: LEGACY,
    [P("jen")]: LEGACY,
    ".playdreams/scripts/projection-build.mjs.harness-new": "// new\n",
  });
  const out = personaBannerLines(root, { ids });
  assert.equal(out, [heldLine("civi"), heldLine("jen")].join("\n"));
  assert.ok(!out.includes("customized legacy"));
});

test("an unreadable or missing capabilities.json is named while a role layer needs it", () => {
  const corrupt = project({ [P("civi")]: ROLE, [CAPS]: "{ corrupt" });
  assert.equal(personaBannerLines(corrupt, { ids }), CAPS_LINE);
  assert.equal(personaBannerLines(project({ [P("civi")]: ROLE }), { ids }), CAPS_LINE);
  const legacyOnly = project({ [P("civi")]: LEGACY, [CAPS]: "{ corrupt" });
  assert.equal(personaBannerLines(legacyOnly, { ids }), legacyLine("civi"));
});

test("reads at most 200 bytes per persona and spawns nothing; a throwing fs is silent", () => {
  const root = project({ [P("civi")]: LEGACY, [P("jen")]: ROLE, [CAPS]: '{"roles":{}}' });
  let maxRead = 0;
  const fsLike = {
    ...nodeFs,
    readSync: (fd, buf, off, len, pos) => {
      maxRead = Math.max(maxRead, len);
      return nodeFs.readSync(fd, buf, off, len, pos);
    },
  };
  assert.equal(personaBannerLines(root, { ids, fsLike }), legacyLine("civi"));
  assert.ok(maxRead <= 200);
  const boom = {
    existsSync: () => {
      throw new Error("x");
    },
  };
  assert.equal(personaBannerLines(root, { ids, fsLike: boom }), null);
});
