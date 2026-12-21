/** png-size — read [width,height] from a PNG buffer's IHDR (no decode, no deps). */
export function pngSize(buf) {
  if (!buf || buf.length < 24) return null;
  // PNG signature 89 50 4E 47 0D 0A 1A 0A
  if (buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) return null;
  // IHDR is the first chunk: [len(4)][ 'IHDR'(4) ][ width(4 BE) ][ height(4 BE) ]
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}
