// windows-files — what a Windows export must have written: the program, its game pack (beside it or
// packed inside), and the .dll files its GDExtensions need. Read from the files, not from Godot's log.
import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
} from "node:fs";
import path from "node:path";
import { openPck } from "../pck-parse.mjs";
import { isNewerPack } from "./newer-pack.mjs";
import { presetArch } from "./windows-preset.mjs";

const PCK_MAGIC = 0x43504447; // "GDPC"

function readAt(file, pos, len) {
  const fd = openSync(file, "r");
  try {
    const b = Buffer.alloc(len);
    return b.subarray(0, readSync(fd, b, 0, len, Math.max(0, pos)));
  } finally {
    closeSync(fd);
  }
}

/** Offset of a game pack stored inside a Windows program, or null. Reads the headers only. */
export function pckInExe(exe) {
  const size = statSync(exe).size;
  const isPack = (pos) => {
    const b = pos > 0 && pos + 4 <= size ? readAt(exe, pos, 4) : [];
    return b.length === 4 && b.readUInt32LE(0) === PCK_MAGIC;
  };
  // Unsigned: Godot ends the file with the pack's size and "GDPC".
  if (size > 12 && isPack(size - 4)) {
    const at = size - 12 - Number(readAt(exe, size - 12, 8).readBigUInt64LE(0));
    if (isPack(at)) return at;
  }
  // Signed: the signature comes last, so look for the program's "pck" section instead.
  const head = readAt(exe, 0, 8192);
  const pe = head.length >= 64 ? head.readUInt32LE(60) : 0;
  if (!pe || pe + 24 > head.length || head.toString("latin1", pe, pe + 4) !== "PE\0\0") return null;
  const count = head.readUInt16LE(pe + 6);
  const first = pe + 24 + head.readUInt16LE(pe + 20);
  for (let o = first; o < first + count * 40 && o + 40 <= head.length; o += 40) {
    if (head.toString("latin1", o, o + 8).replace(/\0+$/, "") !== "pck") continue;
    const at = head.readUInt32LE(o + 20);
    if (isPack(at)) return at;
  }
  return null;
}

/** The pack's file table. { paths, bytes(path) } — throws when it cannot be read (encrypted, damaged). */
export function readPack({ file, base }) {
  const buf = readFileSync(file);
  const { entries } = openPck(buf, base);
  return {
    paths: entries.map((e) => e.path),
    bytes: (p) => {
      const e = entries.find((x) => x.path === p);
      return e && !e.encrypted ? buf.subarray(e.absOffset, e.absOffset + e.size) : null;
    },
  };
}

/** The .dll names a .gdextension file needs in a Windows build: Godot's best match, plus its dependencies. */
export function gdextensionDlls(text, { mode, arch }) {
  const debug = mode === "debug";
  const on = new Set(["windows", "pc", "template", "single", arch]);
  for (const t of debug ? ["debug", "template_debug"] : ["release", "template_release"]) on.add(t);
  const best = (section) => {
    const body =
      new RegExp(`^\\[${section}\\]([\\s\\S]*?)(?=^\\[\\w+\\]|(?![\\s\\S]))`, "m").exec(
        text,
      )?.[1] ?? "";
    const rows = [...body.matchAll(/^\s*([\w.]+)\s*=\s*(\{[\s\S]*?\}|\[[\s\S]*?\]|"[^"]*")/gm)]
      .map((m) => ({ tags: m[1].split("."), value: m[2] }))
      .filter((r) => r.tags.includes("windows") && r.tags.every((t) => on.has(t)))
      .sort((a, b) => b.tags.length - a.tags.length);
    return [...(rows[0]?.value ?? "").matchAll(/"([^"]+\.dll)"/gi)].map((m) =>
      m[1].split(/[\\/]/).at(-1),
    );
  };
  return [...new Set([...best("libraries"), ...best("dependencies")])];
}

/**
 * Check an export folder. { ok, problems, notes, pack: { file, base } | null, paths, bytes, dlls }.
 * `embed` is the preset's embed_pck: only then may the .pck be missing beside the program.
 */
export function checkWindowsFiles({ dir, exeName, mode, preset }) {
  const exe = path.join(dir, exeName);
  const pck = exe.replace(/\.exe$/i, ".pck");
  const problems = [];
  const notes = [];
  const out = { ok: false, problems, notes, pack: null, paths: null, bytes: null, dlls: [] };
  if (!existsSync(exe)) problems.push(`${exeName} was not written`);
  else if (readAt(exe, 0, 2).toString("latin1") !== "MZ")
    problems.push(`${exeName} is not a Windows program`);
  if (problems.length) return out;

  const embed = preset?.options?.["binary_format/embed_pck"] === "true";
  if (existsSync(pck)) {
    const magic = readAt(pck, 0, 4);
    if (magic.length === 4 && magic.readUInt32LE(0) === PCK_MAGIC)
      out.pack = { file: pck, base: 0 };
    else problems.push(`${path.basename(pck)} is not a Godot game pack`);
  } else {
    const at = embed ? pckInExe(exe) : null;
    if (at !== null) out.pack = { file: exe, base: at };
    else
      problems.push(
        embed
          ? `the game pack is neither inside ${exeName} nor beside it`
          : `${path.basename(pck)} is missing: ${exeName} can't start without it`,
      );
  }
  if (out.pack) {
    try {
      Object.assign(out, readPack(out.pack));
      for (const p of out.paths.filter((x) => x.endsWith(".gdextension")))
        out.dlls.push(
          ...gdextensionDlls(String(out.bytes(p) ?? ""), { mode, arch: presetArch(preset) }),
        );
    } catch (e) {
      if (isNewerPack(e)) out.newerPack = e.message;
      notes.push(
        `the pack's file list can't be read (${e.message}), so .dll files were not checked`,
      );
    }
  }
  const there = new Set(readdirSync(dir).map((f) => f.toLowerCase()));
  for (const d of out.dlls)
    if (!there.has(d.toLowerCase())) problems.push(`${d} is missing: a GDExtension needs it`);
  out.ok = problems.length === 0;
  return out;
}
