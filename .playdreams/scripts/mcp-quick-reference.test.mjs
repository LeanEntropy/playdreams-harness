// mcp-quick-reference.md IS AN INVENTORY, AND AN INVENTORY DRIFTS. Its per-server tool tables were
// hand-maintained (counts and all) while the truth sat in `mcp-servers/<server>/tools.ts`
// (+ `action-tools.ts`). For the BUNDLED server the doc's tool names must equal the `name:`
// entries in those files, and for hosted pd-game-design-knowledge they must equal its contract
// (`mcp-contracts/pd-gdk.tools.json`) — a withdrawn or renamed tool fails this test in the same
// commit. Only the first table column (split on `/`) and the backticked names on the "Action (…)"
// line are scanned; parameters and prose never are. Inside a generated block
// (`<!-- GENERATED:mcp-tools:<group> -->`, rendered by harness-dev/scripts/mcp-docs.mjs) a cell holds
// the unified `<group>_<tool>` name; the `<group>_` prefix is stripped before comparing. pd-asset-bank is remote (its list is the Worker's
// GET /), so it is out of scope here on purpose.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { repoRoot } from "./paths.mjs";

const REPO_ROOT = repoRoot(import.meta.url);
const DOC = join(REPO_ROOT, ".playdreams", "agent-extensions", "mcp-quick-reference.md");
const SERVERS_DIR = join(REPO_ROOT, ".playdreams", "mcp-servers");
// Section heading (the server name) -> its bundled dir under mcp-servers/ and the tool files there.
const BUNDLED = {
  "pd-godot-engineering": { dir: "godot-game-engineering", files: ["tools.ts", "action-tools.ts"] },
};
const GDK = "pd-game-design-knowledge";
const PD_GDK_CONTRACT = join(REPO_ROOT, ".playdreams", "mcp-contracts", "pd-gdk.tools.json");

/** The `## <server>` section's text, up to the next `## ` heading. */
export function sectionOf(doc, server) {
  const lines = doc.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === `## ${server}`);
  if (start === -1) return null;
  const end = lines.findIndex((l, i) => i > start && /^## /.test(l));
  return lines.slice(start + 1, end === -1 ? undefined : end).join("\n");
}

/** Tool names a section claims: first-column table cells (split on `/`) + the Action line;
 * a generated block's `<group>_` prefix is stripped. */
export function docToolNames(section) {
  const names = new Set();
  let group = null;
  for (const line of section.split("\n")) {
    const open = /^<!-- GENERATED:mcp-tools:([a-z]+) -->$/.exec(line.trim());
    if (open) group = open[1];
    if (/^<!-- \/GENERATED:mcp-tools:/.test(line.trim())) group = null;
    const row = /^\|\s*([^|]+?)\s*\|/.exec(line);
    if (row) {
      for (const cell of row[1].split("/")) {
        const m = /^`([a-z_][a-z0-9_]*)`$/.exec(cell.trim());
        if (!m) continue;
        const p = group ? `${group}_` : null;
        names.add(p && m[1].startsWith(p) ? m[1].slice(p.length) : m[1]);
      }
      continue;
    }
    if (/^Action\b/.test(line))
      for (const m of line.matchAll(/`([a-z_][a-z0-9_]*)`/g)) names.add(m[1]);
  }
  return [...names].sort();
}

/** The `name: "…"` entries of a server's tool files — the source of truth. */
export function serverToolNames(server, { dir, files } = BUNDLED[server]) {
  const names = new Set();
  for (const f of files) {
    const src = readFileSync(join(SERVERS_DIR, dir, f), "utf8");
    for (const m of src.matchAll(/^\s*name:\s*"([^"]+)"/gm)) names.add(m[1]);
  }
  return [...names].sort();
}

test("the pd-game-design-knowledge section lists exactly the contract tools", () => {
  const section = sectionOf(readFileSync(DOC, "utf8"), GDK);
  assert.ok(section, `no "## ${GDK}" section in mcp-quick-reference.md`);
  const contract = JSON.parse(readFileSync(PD_GDK_CONTRACT, "utf8"));
  const want = contract.tools.map((t) => t.name).sort();
  assert.ok(want.length > 0, "no tools in the pd-gdk service contract");
  assert.deepEqual(docToolNames(section), want, `the ${GDK} section drifted from its contract`);
  assert.equal(/\(\d+\)\s*:/.test(section), false, `${GDK}: no hand-maintained tool count`);
});

test("mcp-servers/ holds the bundled servers this test knows", () => {
  for (const { dir, files } of Object.values(BUNDLED))
    for (const f of files) assert.ok(existsSync(join(SERVERS_DIR, dir, f)), `${dir}/${f} missing`);
});

for (const server of Object.keys(BUNDLED)) {
  test(`mcp-quick-reference.md lists exactly the tools ${server} serves`, () => {
    const section = sectionOf(readFileSync(DOC, "utf8"), server);
    assert.ok(section, `no "## ${server}" section in mcp-quick-reference.md`);
    const claimed = docToolNames(section);
    const served = serverToolNames(server);
    assert.ok(served.length > 0, `no name: entries read for ${server}`);
    assert.deepEqual(
      claimed,
      served,
      `the quick reference drifted from ${server}'s tools.ts — fix the doc's table/Action line, never a count`,
    );
  });
}

test("docToolNames reads first-column cells, splits multi-name cells, ignores parameters", () => {
  const section = [
    "| Tool | Description | Key Params |",
    "|------|-------------|------------|",
    "| `a_tool` | does a | `query`, `limit` |",
    "| `b_tool` / `c_tool` | b or c | `genre_id` |",
    "",
    "Action (schemas load with the tools): `d_tool`, `e_tool`.",
    "Not an action line: `ignored`.",
  ].join("\n");
  assert.deepEqual(docToolNames(section), ["a_tool", "b_tool", "c_tool", "d_tool", "e_tool"]);
});

test("docToolNames strips the group prefix inside a generated block only", () => {
  const section = [
    "<!-- GENERATED:mcp-tools:gdk -->",
    "| Tool | Description |",
    "|------|-------------|",
    "| `gdk_get_taxonomy` | Full hierarchy. |",
    "<!-- /GENERATED:mcp-tools:gdk -->",
    "| `gdk_kept` | outside a block |",
  ].join("\n");
  assert.deepEqual(docToolNames(section), ["gdk_kept", "get_taxonomy"]);
});

test("the doc carries no hand-maintained tool counts for the bundled servers", () => {
  const doc = readFileSync(DOC, "utf8");
  for (const server of Object.keys(BUNDLED)) {
    const section = sectionOf(doc, server) ?? "";
    assert.equal(
      /\(\d+\)\s*:/.test(section),
      false,
      `${server}: a "(N):" heading count is exactly the drift this test replaces — drop it`,
    );
  }
});
