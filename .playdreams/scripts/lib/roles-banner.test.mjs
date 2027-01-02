// The degraded-registry banner line (plan Task 2.7, U5): once per banner, only when roles.json is
// unusable, and computing it spawns nothing.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { composeBanner } from "../../hooks/session-banner.mjs";
import { loadRoles } from "./roles.mjs";
import { ROLES_DEGRADED_LINE, rolesBannerLine } from "./roles-banner.mjs";
import { makeTempDir, spawnEnvForTests } from "./test-tmp.mjs";

const missing = { readFileSync: () => assert.fail("unused"), existsSync: () => false };

test("healthy registry: no line; degraded: the one [roles] line", () => {
  assert.equal(rolesBannerLine(), null);
  const broken = loadRoles({
    fsLike: {
      ...missing,
      readFileSync: () => {
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      },
    },
    path: "/nowhere/roles.json",
  });
  assert.equal(rolesBannerLine(broken), ROLES_DEGRADED_LINE);
  assert.match(
    ROLES_DEGRADED_LINE,
    /^\[roles\] roles\.json unreadable — shipped roles in use; run \/update-playdreams-harness$/,
  );
});

test("the composed banner carries the line exactly once", () => {
  const out = composeBanner({ roles: ROLES_DEGRADED_LINE, harnessVersion: "[harness] v1" });
  assert.equal(out.split(ROLES_DEGRADED_LINE).length - 1, 1);
  assert.equal(composeBanner({ harnessVersion: "[harness] v1" }).includes("[roles]"), false);
});

test("a tree without roles.json: the line prints and nothing is spawned", () => {
  const root = makeTempDir("roles-banner-");
  const lib = join(root, ".playdreams", "scripts", "lib");
  mkdirSync(lib, { recursive: true });
  const here = fileURLToPath(new URL(".", import.meta.url));
  for (const f of ["roles-banner.mjs", "roles.mjs", "roles-schema.mjs", "roles-fallback.mjs"])
    copyFileSync(join(here, f), join(lib, f));
  const url = pathToFileURL(join(lib, "roles-banner.mjs")).href;
  const spy = `
import cp from "node:child_process"; import { syncBuiltinESMExports } from "node:module";
const spawned = [];
for (const k of ["spawn","spawnSync","exec","execSync","execFile","execFileSync","fork"])
  cp[k] = (...a) => { spawned.push(k); return {}; };
syncBuiltinESMExports();
const m = await import(${JSON.stringify(url)});
process.stdout.write(JSON.stringify({ line: m.rolesBannerLine(), spawned }));
`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", spy], {
    windowsHide: true,
    cwd: root,
    env: spawnEnvForTests(),
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { line: ROLES_DEGRADED_LINE, spawned: [] });
});
