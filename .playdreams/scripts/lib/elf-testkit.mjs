// Test support: a native library cut down to its header, with one loaded part per alignment.

/** A 64-bit ELF stand-in. A note part of alignment 4 is always in it: only loaded parts may count. */
export function elf64(...aligns) {
  const parts = [[4, 4], ...aligns.map((a) => [1, a])]; // [type, alignment]
  const b = Buffer.alloc(64 + 56 * parts.length);
  b.write("\x7fELF", 0, "latin1");
  b[4] = 2; // 64-bit
  b[5] = 1; // little-endian
  b.writeBigUInt64LE(64n, 0x20);
  b.writeUInt16LE(56, 0x36);
  b.writeUInt16LE(parts.length, 0x38);
  parts.forEach(([type, align], i) => {
    b.writeUInt32LE(type, 64 + 56 * i);
    b.writeBigUInt64LE(BigInt(align), 64 + 56 * i + 48);
  });
  return b;
}

export const KB4 = 0x1000;
export const KB16 = 0x4000;
