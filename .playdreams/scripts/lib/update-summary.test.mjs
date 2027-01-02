import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { REQUIREMENTS } from "../release-policy.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import {
  compareVersion,
  envKeyLine,
  mcpMovedLines,
  newRootLine,
  readNotices,
  releaseNoticeLines,
  removalClause,
  rootAddedSince,
  rootEntries,
} from "./update-summary.mjs";

const put = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};

test("removalClause: counts engine-foreign removals and names the engines", () => {
  const foreign = [
    ...Array.from({ length: 394 }, (_, i) => `.playdreams/engines/unity/f${i}.md`),
    ...Array.from({ length: 120 }, (_, i) => `.playdreams/engines/web/f${i}.md`),
  ];
  assert.equal(
    removalClause({ removed: [], engineForeignRemoved: foreign }, "godot"),
    "removed 514 (engines: unity, web — not the selected engine (godot))",
  );
  assert.equal(
    removalClause({ removed: ["a.md", "b.md"], engineForeignRemoved: foreign.slice(0, 3) }),
    "removed 5 (3 from engines: unity — not the selected engine; 2 retired by this release)",
  );
  assert.equal(removalClause({ removed: [] }), "removed 0");
  assert.equal(removalClause({ removed: ["x.md"] }), "removed 1 (1 retired by this release)");
});

test("compareVersion + releaseNoticeLines: only versions crossed (from < v <= to)", () => {
  assert.equal(compareVersion("1.40", "1.188.0"), -1);
  assert.equal(compareVersion("1.188", "1.188.0"), 0);
  assert.equal(compareVersion("x", "1"), null);
  const notices = [
    { version: "1.188.0", text: "Sprite Studio is now Art Studio." },
    { version: "1.190.0", text: "later" },
  ];
  assert.deepEqual(releaseNoticeLines("1.185.0", "1.188.0", notices), [
    "[update] notice (v1.188.0): Sprite Studio is now Art Studio.",
  ]);
  assert.deepEqual(releaseNoticeLines("1.188.0", "1.188.1", notices), [], "already crossed");
  assert.deepEqual(
    releaseNoticeLines(null, "1.190.0", notices),
    [],
    "unknown from crosses nothing",
  );
});

// The release rules that were there before the update summary named new ones.
const OLD_RULES =
  "manifestGate packageAudit placeholderGate launchSmoke humanAck deviceSignal conformanceGate devicePerf featureVerify layerDVerdict";

test("every rule that can refuse a release is announced by the update that brings it", () => {
  const { notices } = readNotices({ sourceRoot: join(import.meta.dirname, "../../..") });
  const said = new Set([...OLD_RULES.split(" "), ...notices.flatMap((n) => n.rules ?? [])]);
  const silent = REQUIREMENTS.map((r) => r.id).filter((id) => !said.has(id));
  assert.deepEqual(silent, [], "add a notice with this id in `rules` to lib/release-notices.json");
  const lines = releaseNoticeLines("1.193.2", "1.222.0", notices).join("\n");
  assert.match(lines, /exportSmoke.*only a warning/);
  assert.match(releaseNoticeLines("1.222.0", "1.222.1", notices).join(), /secretsInApp/);
});

test("readNotices: the fetched source's file wins; the shipped copy carries the Art Studio rename", () => {
  const src = makeTempDir("notices-");
  put(
    src,
    ".playdreams/scripts/lib/release-notices.json",
    JSON.stringify({ notices: [{ version: "9.0.0", text: "t" }] }),
  );
  assert.deepEqual(readNotices({ sourceRoot: src }), {
    notices: [{ version: "9.0.0", text: "t" }],
    envKeys: {},
  });
  const shipped = readNotices({ sourceRoot: join(src, "absent") });
  assert.ok(
    shipped.notices.some((n) => n.version === "1.188.0" && /\/api\/art-studio/.test(n.text)),
  );
  assert.match(shipped.envKeys.DASHSCOPE_API_KEY, /Wan 2\.2/);
});

test("envKeyLine: names the feature for a known key, the bare key otherwise", () => {
  assert.equal(
    envKeyLine(["DASHSCOPE_API_KEY", "OTHER"], { DASHSCOPE_API_KEY: "Wan 2.2 via Alibaba Cloud" }),
    "[update] added 2 new config key(s) to .env — configure: DASHSCOPE_API_KEY (Wan 2.2 via Alibaba Cloud), OTHER",
  );
  assert.equal(envKeyLine([], {}), null);
});

test("mcpMovedLines: one counted line for the migration, none when nothing moved", () => {
  assert.deepEqual(
    mcpMovedLines([{ file: ".playdreams/mcp-base.json", servers: ["mine-a", "mine-b"] }]),
    [
      "[update] moved 2 project MCP server(s) to .playdreams/mcp-user.json (yours; mcp-build composes it last): mine-a, mine-b — from .playdreams/mcp-base.json; upstream .playdreams/mcp-base.json adopted",
    ],
  );
  assert.deepEqual(mcpMovedLines([]), []);
});

test("newRootLine: only top-level names absent before; dirs list their files; sidecars skipped", () => {
  const before = new Set([".playdreams", "CLAUDE.md"]);
  assert.equal(
    newRootLine(before, [
      ".codex/config.toml",
      "AGENTS.md",
      ".playdreams/x.mjs",
      "CLAUDE.md.harness-new",
    ]),
    "[update] new at the project root: .codex/ (config.toml), AGENTS.md",
  );
  assert.equal(newRootLine(before, [".playdreams/x.mjs"]), null);
});

test("rootAddedSince (real dir): entries the post-update steps created, minus those announced", () => {
  const root = makeTempDir("root-added-");
  put(root, "CLAUDE.md", "x");
  const before = rootEntries(root);
  put(root, ".codex/config.toml", "[mcp_servers.playdreams]\n");
  put(root, "AGENTS.md", "x");
  assert.equal(
    rootAddedSince(root, before, { announced: new Set(["AGENTS.md"]) }),
    "[update] new at the project root: .codex/ (config.toml)",
  );
  assert.equal(rootAddedSince(root, rootEntries(root)), null);
});
