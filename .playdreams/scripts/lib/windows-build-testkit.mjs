// windows-build-testkit — a tiny Godot project, and a stand-in for Godot and for the game it exports.
//
// Both stand-ins are real child processes (node running STAND_IN), so exit codes, output and time
// limits are the real thing on every system. What the export writes and how the game behaves comes
// from `plan.json` in the project. TEST SUPPORT ONLY.
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "./env-child.mjs";
import { makeTempDir } from "./test-tmp.mjs";

/** A readable format-4 pack holding `files` ({ path: text }), as Godot 4.7+ writes it. */
export function makePck(files, version = 4) {
  const names = Object.keys(files);
  const data = Buffer.concat(names.map((n) => Buffer.from(files[n])));
  const head = Buffer.alloc(112);
  head.writeUInt32LE(0x43504447, 0);
  [version, 4, 8, 0, 2].forEach((v, i) => {
    head.writeUInt32LE(v, 4 + i * 4); // format, engine version, "offsets count from the pack"
  });
  head.writeBigUInt64LE(112n, 24);
  head.writeBigUInt64LE(BigInt(112 + data.length), 32);
  const count = Buffer.alloc(4);
  count.writeUInt32LE(names.length);
  let offset = 0;
  const table = names.map((n) => {
    const name = Buffer.alloc(Math.ceil((n.length + 1) / 4) * 4);
    name.write(n);
    const row = Buffer.alloc(4 + name.length + 36);
    row.writeUInt32LE(name.length, 0);
    name.copy(row, 4);
    row.writeBigUInt64LE(BigInt(offset), 4 + name.length);
    row.writeBigUInt64LE(BigInt(Buffer.byteLength(files[n])), 12 + name.length);
    createHash("md5")
      .update(files[n])
      .digest()
      .copy(row, 20 + name.length);
    offset += Buffer.byteLength(files[n]);
    return row;
  });
  return Buffer.concat([head, data, count, ...table]);
}

const PACKED = { "main.tscn.remap": "x", "project.binary": "x" };

const STAND_IN = fileURLToPath(
  new URL("../__fixtures__/windows-build/stand-in.cjs", import.meta.url),
);

export const spawnStandIn = (program, args, opts) =>
  spawn(process.execPath, [STAND_IN, program, ...args], opts);

export const PRESET_TEXT = `[preset.0]

name="Windows Desktop"
platform="Windows Desktop"
runnable=true
export_filter="all_resources"
include_filter=""
exclude_filter=""

[preset.0.options]

binary_format/embed_pck=false
binary_format/architecture="x86_64"
`;

/**
 * A project folder whose export is described by `game` (how it behaves), `packed` (what the pack holds), `format`,
 * `omit` ("exe" | "pck") and `extra` ({ file name: text }).
 */
export function makeProject({
  game = {},
  packed = PACKED,
  format = 4,
  omit,
  extra = {},
  exportError,
  exportExit,
  godot = "",
  preset = PRESET_TEXT,
} = {}) {
  const dir = makeTempDir("pd-windows-");
  const write = {};
  if (omit !== "exe") write["NAME.exe"] = `MZ${JSON.stringify(game)}`;
  if (omit !== "pck") write["NAME.pck"] = makePck(packed, format);
  Object.assign(write, extra);
  for (const k of Object.keys(write)) write[k] = Buffer.from(write[k]).toString("base64");
  const put = (rel, text) => {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), text);
  };
  put("plan.json", JSON.stringify({ write, exportError, exportExit }));
  put(
    "project.godot",
    `config_version=5\n\n[application]\nconfig/name="Tiny Game"\nconfig/version="1.2"\nrun/main_scene="res://main.tscn"\n${godot}`,
  );
  if (preset) put("export_presets.cfg", preset);
  return { dir, put };
}
