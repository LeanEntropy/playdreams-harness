// Where the files of an archive would land: `tar xzf x.tgz`, `unzip x.zip -d DIR`, `Expand-Archive`. An
// unpack in the project folder is ordinary, so the archive's own list of names decides, not the command.
// For harness-files.mjs. Reads the list only, never the files; an archive that is not there yet, is packed
// another way (xz, 7z) or is too large to list gives the names the command itself asks for.
import { closeSync, fstatSync, openSync, readFileSync, readSync } from "node:fs";
import { resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { changeDir, positional } from "../../scripts/lib/shell-cd.mjs";
import { head, leaf, optValues, segments } from "../../scripts/lib/shell-write-args.mjs";

const MAX_LIST = 16 * 1024 * 1024; // a zip's list of names
const MAX_PACKED = 32 * 1024 * 1024; // a .tgz has no list: it is unpacked in memory
const MAX_FILES = 100_000;

function zipNames(read, size) {
  const tail = read(Math.max(0, size - 65_557), Math.min(size, 65_557));
  const end = tail.lastIndexOf(Buffer.from("PK\x05\x06"));
  if (end < 0) return null;
  const length = tail.readUInt32LE(end + 12);
  if (length > MAX_LIST) return null;
  const list = read(tail.readUInt32LE(end + 16), length);
  const out = [];
  for (let at = 0; at + 46 <= list.length && list.readUInt32LE(at) === 0x02014b50; ) {
    const name = list.readUInt16LE(at + 28);
    out.push(list.toString("utf8", at + 46, at + 46 + name));
    at += 46 + name + list.readUInt16LE(at + 30) + list.readUInt16LE(at + 32);
  }
  return out;
}

const text = (b, from, to) => b.toString("utf8", from, to).replace(/\0[\s\S]*$/, "");
function tarNames(read, size) {
  const out = [];
  let long = "";
  for (let at = 0; at + 512 <= size && out.length < MAX_FILES; ) {
    const h = read(at, 512);
    if (!h[0]) break;
    const length = Number.parseInt(text(h, 124, 136), 8) || 0;
    const type = String.fromCharCode(h[156]);
    if (type === "L" && length < 65_536) long = text(read(at + 512, length), 0, length);
    else if (type === "x" && length < 65_536)
      long = /\d+ path=([^\n]*)\n/.exec(read(at + 512, length).toString("utf8"))?.[1] ?? "";
    else {
      const prefix = text(h, 257, 262) === "ustar" ? text(h, 345, 500) : "";
      out.push(long || (prefix ? `${prefix}/` : "") + text(h, 0, 100));
      long = "";
    }
    at += 512 + Math.ceil(length / 512) * 512;
  }
  return out;
}

/** The names in a zip, tar or tgz file, or null when they cannot be read. */
export function archiveNames(file) {
  let fd;
  try {
    fd = openSync(file, "r");
    const { size } = fstatSync(fd);
    const read = (at, length) => {
      const b = Buffer.alloc(length);
      return b.subarray(0, readSync(fd, b, 0, length, at));
    };
    const magic = read(0, 4);
    if (magic.toString("latin1", 0, 2) === "PK") return zipNames(read, size);
    if (magic[0] !== 0x1f || magic[1] !== 0x8b) return tarNames(read, size);
    if (size > MAX_PACKED) return null;
    const all = gunzipSync(readFileSync(file), { maxOutputLength: 4 * MAX_PACKED });
    return tarNames((at, length) => all.subarray(at, at + length), all.length);
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

const after = (ops, re) => ops[ops.findIndex((v) => re.test(v)) + 1];

/** { archive, dir, members, strip } of one unpack command, or null. */
function unpack(verb, ops) {
  if (/^(?:tar|bsdtar|gtar)$/.test(verb)) {
    const old = /^[A-Za-z]+$/.test(ops[0] ?? "") ? ops[0] : "";
    const flags = [old, ...ops.filter((v) => /^-[A-Za-z]/.test(v))];
    // A letter that takes a value ends the flags of its word: `-C x`, `-xf a`.
    if (!flags.some((v) => /^-?[^CfTXbKI]*x/.test(v)) && !ops.some((v) => /^--(?:ext|get)/.test(v)))
      return null;
    const archive = old ? ops[1] : optValues(ops, "f", /^--file$/, "CTXbKI")[0];
    const dir = optValues(ops, "C", /^--dir\w*$/, "fTXbKI").at(-1);
    const others = [..."ITXbK"].flatMap((o) => optValues(ops, o, /^--$/, "CfITXbK")); // `-I gzip`
    const strip = Number(optValues(ops, "", /^--strip(?:-components)?$/, "")[0] ?? 0);
    const members = positional(ops.slice(old ? 2 : 0)).filter(
      (v) => ![archive, dir, ...others].includes(v),
    );
    return { archive, dir, members, strip };
  }
  if (verb === "unzip") {
    const dir = optValues(ops, "d", /^--$/, "P")[0];
    const [archive, ...members] = positional(ops).filter((v) => v !== dir);
    return ops.some((v) => /^-[a-zA-Z]*[lptvZcz]/.test(v))
      ? null
      : { archive, dir, members, strip: 0 };
  }
  if (verb !== "expand-archive") return null;
  const named = ops.some((v) => /^-(?:p|l)/i.test(v));
  const dir = ops.some((v) => /^-d/i.test(v)) ? after(ops, /^-d/i) : positional(ops)[named ? 2 : 1];
  const archive = named ? after(ops, /^-(?:p|l)/i) : positional(ops)[0];
  return dir ? { archive, dir, members: [], strip: 0 } : null; // without one: a new folder
}

/** The paths the unpack commands in `cmd` would write, absolute. */
export function unpackedPaths(cmd, cwd) {
  const out = [];
  const state = { dir: "", changed: false, lost: false };
  for (const seg of segments(cmd).segs) {
    const w = head(seg.w);
    if (changeDir(w, state, {})) continue;
    const got = unpack(leaf(w[0] ?? ""), w.slice(1));
    if (!got) continue;
    const { archive, dir, members, strip } = got;
    const at = resolve(cwd, state.dir ?? "");
    const wanted = (n) =>
      !members.length || members.some((m) => /[*?[]/.test(m) || n === m || n.startsWith(`${m}/`));
    const names = (archive && archiveNames(resolve(at, archive))?.filter(wanted)) || members;
    for (const n of names)
      out.push(
        resolve(
          at,
          dir ?? "",
          n
            .replace(/^(?:\.\/)+/, "")
            .split(/[\\/]/)
            .slice(strip)
            .join("/"),
        ),
      );
  }
  return out;
}
