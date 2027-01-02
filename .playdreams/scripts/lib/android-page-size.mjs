// Do the 64-bit native libraries of a finished Android app support 16 KB memory pages? Google Play
// needs that for every app that targets Android 15 or later:
//   https://developer.android.com/guide/practices/page-sizes
// One reader for Godot, Unity and Capacitor builds, AAB or APK. Information only: it never throws, and
// what it finds never fails a build or an upload.
import { readFileSync } from "node:fs";
import { listAabEntries, readAabEntriesBytes } from "../audit-package-io.mjs";

const PAGE_16KB = 0x4000;
// `lib/<cpu>/x.so` in an APK, `<module>/lib/<cpu>/x.so` in an AAB. Google asks it of 64-bit only.
const LIB_64 = /^(?:[^/]+\/)?lib\/(?:arm64-v8a|x86_64)\/[^/]+\.so$/;

/** The smallest alignment over the loaded parts of a 64-bit library, or null when it is none. */
export function loadAlignment(bytes) {
  const elf64 = bytes.length >= 64 && bytes.readUInt32BE(0) === 0x7f454c46 && bytes[4] === 2;
  if (!elf64 || bytes[5] !== 1) return null; // Android is little-endian
  const at = Number(bytes.readBigUInt64LE(0x20));
  const [size, count] = [bytes.readUInt16LE(0x36), bytes.readUInt16LE(0x38)];
  if (size < 56 || at + size * count > bytes.length) return null; // cut off
  let least = null;
  for (let p = at; p < at + size * count; p += size) {
    if (bytes.readUInt32LE(p) !== 1) continue; // PT_LOAD
    const align = Number(bytes.readBigUInt64LE(p + 48));
    least = least === null ? align : Math.min(least, align);
  }
  return least;
}

/** → { small: [entry names under 16 KB], unread: [names], problem? }. `problem`: the app itself. */
export function readPageSizes(file) {
  const found = { small: [], unread: [] };
  try {
    const app = readFileSync(file);
    const readFileFn = () => app;
    for (const name of new Set(listAabEntries(file, { readFileFn }))) {
      if (!LIB_64.test(name)) continue;
      let align = null;
      try {
        // One at a time: a game's own library can be over 100 MB unpacked.
        const [lib] = readAabEntriesBytes(file, { match: (n) => n === name, readFileFn });
        align = loadAlignment(lib.bytes);
      } catch {
        /* unread, like a file that is no library */
      }
      if (align === null) found.unread.push(name);
      else if (align < PAGE_16KB) found.small.push(name);
    }
  } catch (e) {
    found.problem = e.message;
  }
  return found;
}

const FIX = {
  godot:
    "update the plugin that brings the file. A C# game needs .NET 9 or later, and an old or custom export template must be replaced",
  unity:
    "update the plug-in that brings the file. For Unity's own files, use Unity 6000.0.38f1 or later",
  capacitor: "update the plugin that brings the file",
};

/** → { warning?, note? } for a finished app of `engine`. Nothing when every library is fine. */
export function pageSizeReport(file, engine) {
  const { small, unread, problem } = readPageSizes(file);
  const out = {};
  if (small.length)
    out.warning = `${small.length} native file(s) do not support 16 KB memory pages: ${small.join(", ")}. From 1 February 2027 Google Play refuses an update with such a file when the app targets Android 15 or later. To fix it, ${FIX[engine]}.`;
  if (problem) out.note = `16 KB memory pages were not checked: ${problem}`;
  else if (unread.length)
    out.note = `16 KB memory pages were not checked for ${unread.join(", ")}: not a readable library`;
  return out;
}
