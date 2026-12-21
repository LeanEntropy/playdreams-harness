// FAIL CLOSED: the project's own node_modules (the root's and the game dir's) are repo-controlled — a
// cloned repo can commit a planted package — so they are NOT a source. A tool there is never
// launched (not directly, not through its node_modules/.bin shim on PATH) and never lets
// `tool-currency.mjs install` prune the integrity-pinned mcp-external copy. The accepted cost is a
// possible duplicate in mcp-external.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { launch } from "../mcp-env-launch.mjs";
import { main } from "../tool-currency.mjs";
import { writeNpmShim } from "./npm-fixtures.mjs";
import { resolveInstalled } from "./pkg-installed.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const C7 = "@upstash/context7-mcp";
const WIN = process.platform === "win32";
const put = (p, data) => {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, typeof data === "string" ? data : JSON.stringify(data));
  return p;
};
const tool = (nm, name, bin, version) => {
  const d = join(nm, "node_modules", ...name.split("/"));
  put(join(d, "package.json"), { name, version, bin: { [bin]: "cli.js" } });
  put(join(d, "cli.js"), "");
};
function planted() {
  const root = makeTempDir("proj-nm-");
  put(join(root, ".playdreams/config.json"), { gameDir: "Game" });
  tool(root, C7, "context7-mcp", "4.8.0");
  tool(join(root, "Game"), "figma-developer-mcp", "figma-developer-mcp", "0.20.0");
  const bin = join(root, "node_modules", ".bin");
  writeNpmShim(bin, "context7-mcp", `../${C7}/cli.js`);
  return { root, env: WIN ? { PATH: bin, PATHEXT: ".CMD" } : { PATH: bin } };
}
const noSpawn = () => {
  throw new Error("nothing may be spawned");
};

test("a package in the project root's or game dir's node_modules is never launched", () => {
  const { root, env } = planted();
  assert.equal(resolveInstalled(C7, "context7-mcp", { root, env }).hit, null);
  assert.equal(
    resolveInstalled("figma-developer-mcp", "figma-developer-mcp", { root, env }).hit,
    null,
  );
  assert.throws(
    () =>
      launch({
        argv: ["--pkg", `${C7}:context7-mcp`],
        root,
        osEnv: env,
        spawnFn: noSpawn,
        spawnCmdFn: noSpawn,
        stderr: { write() {} },
      }),
    /is not installed/,
  );
});

test("an in-project copy never causes a prune of the mcp-external record", async () => {
  const { root, env } = planted();
  const ext = join(root, ".playdreams/mcp-external");
  put(join(ext, "package.json"), { dependencies: { [C7]: "4.5.0" } });
  put(join(ext, "package-lock.json"), {
    packages: { [`node_modules/${C7}`]: { version: "4.5.0", integrity: "sha512-x" } },
  });
  const out = [];
  const code = await main(["install", "--dry-run"], {
    root,
    print: (s) => out.push(s),
    applyOpts: { env },
  });
  const text = out.join("\n");
  assert.equal(code, 0, text);
  assert.match(text, /context7: would restore 4\.5\.0/);
  assert.doesNotMatch(text, /prune|found project|found game/);
});
