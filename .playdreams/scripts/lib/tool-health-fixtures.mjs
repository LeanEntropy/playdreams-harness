// tool-health-fixtures — test support: fixture install trees for the health check (lib/tool-health)
// and the surfaces that act on it. Every tree is written under a caller's temp dir; nothing here
// ever touches a real .playdreams/mcp-external.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { writeNpmShim } from "./npm-fixtures.mjs";

export const put = (p, data) => {
  nodeFs.mkdirSync(nodePath.dirname(p), { recursive: true });
  nodeFs.writeFileSync(p, typeof data === "string" ? data : `${JSON.stringify(data, null, 2)}\n`);
  return p;
};

/** A package at `dir`: package.json (name, version, dependencies, bin) + a cli.js that prints it. */
export function pkgAt(dir, { name, version = "1.0.0", deps = [], bin } = {}) {
  const b = bin === undefined ? name.split("/").pop() : bin;
  put(nodePath.join(dir, "package.json"), {
    name,
    version,
    ...(b ? { bin: { [b]: "cli.js" } } : {}),
    dependencies: Object.fromEntries(deps.map((d) => [d, "^1.0.0"])),
  });
  put(nodePath.join(dir, "cli.js"), `console.log(${JSON.stringify(`${name} ${version}`)});\n`);
  return dir;
}

/** `<nm>/<name>` as a dependency-free package (scoped names keep their slash). */
export const depAt = (nm, name) =>
  pkgAt(nodePath.join(nm, ...name.split("/")), { name, bin: null });

export const BOX = {
  context7: {
    name: "@upstash/context7-mcp",
    version: "4.4.4",
    deps: [
      "@modelcontextprotocol/node",
      "@modelcontextprotocol/server",
      "@opentelemetry/api",
      "zod",
    ],
    missing: ["@modelcontextprotocol/node", "@modelcontextprotocol/server", "@opentelemetry/api"],
  },
  gopeak: {
    name: "gopeak",
    version: "2.3.8",
    deps: ["@modelcontextprotocol/sdk"],
    missing: ["@modelcontextprotocol/sdk"],
  },
  "figma-developer-mcp": {
    name: "figma-developer-mcp",
    version: "0.13.2",
    deps: ["@figma/rest-api-spec", "@jimp/core", "@jimp/js-png", "zod"],
    missing: ["@figma/rest-api-spec", "@jimp/core", "@jimp/js-png"],
  },
};

/**
 * The dev box of 2026-11-23: the active tree is the base dir itself, the three tools are intact,
 * whole dependency dirs are gone (a scoped dir left behind with no package.json inside), the lock
 * still names them and the tracked package.json declares nothing. → the tree dir.
 */
export function brokenBoxTree(root, { gopeak = BOX.gopeak.version } = {}) {
  const tree = nodePath.join(root, ".playdreams", "mcp-external");
  const nm = nodePath.join(tree, "node_modules");
  const packages = { "": { name: "mcp-external" } };
  for (const t of Object.values(BOX)) {
    const version = t.name === "gopeak" ? gopeak : t.version;
    pkgAt(nodePath.join(nm, ...t.name.split("/")), { ...t, version });
    packages[`node_modules/${t.name}`] = { version, integrity: `sha512-${t.name}` };
  }
  for (const d of ["zod", "ws"]) depAt(nm, d);
  // What the removal left: the scoped dir and one empty package dir, no package.json.
  nodeFs.mkdirSync(nodePath.join(nm, "@modelcontextprotocol", "sdk"), { recursive: true });
  put(nodePath.join(tree, "package.json"), { name: "mcp-external", private: true });
  put(nodePath.join(tree, "package-lock.json"), { lockfileVersion: 3, packages });
  return tree;
}

/** The same tools, every dependency present at the tree root (hoisted). → the tree dir. */
export function hoistedTree(root, { gopeak = "2.4.1" } = {}) {
  const tree = brokenBoxTree(root, { gopeak });
  const nm = nodePath.join(tree, "node_modules");
  for (const t of Object.values(BOX)) for (const d of t.missing) depAt(nm, d);
  return tree;
}

/** Each tool's closure nested under its own package dir (the staged-tree layout). → the tree dir. */
export function nestedTree(tree, { gopeak = "2.4.1" } = {}) {
  const nm = nodePath.join(tree, "node_modules");
  for (const t of Object.values(BOX)) {
    const dir = nodePath.join(nm, ...t.name.split("/"));
    pkgAt(dir, { ...t, version: t.name === "gopeak" ? gopeak : t.version });
    for (const d of t.deps) depAt(nodePath.join(dir, "node_modules"), d);
  }
  depAt(nodePath.join(nm, "gopeak", "node_modules"), "ws");
  return tree;
}

/** An npm shim for `name` in `prefix` running `rel`; → the env whose PATH finds only it. */
export function globalShimEnv(prefix, name, rel) {
  writeNpmShim(prefix, name, rel);
  return process.platform === "win32" ? { PATH: prefix, PATHEXT: ".CMD" } : { PATH: prefix };
}

/** A counting wrapper over node:fs: `fs.counts` tallies readFileSync / existsSync calls. */
export function countingFs(base = nodeFs) {
  const counts = { readFileSync: 0, existsSync: 0 };
  const fs = {
    ...base,
    readFileSync: (...a) => {
      counts.readFileSync++;
      return base.readFileSync(...a);
    },
    existsSync: (...a) => {
      counts.existsSync++;
      return base.existsSync(...a);
    },
  };
  fs.counts = counts;
  return fs;
}
