// Test helper: build GLB (binary glTF 2.0) buffers in memory, so no binary fixture is committed.
//   glb(json, bin?, { version, magic, jsonType, declaredLength, pad }) -> Buffer
//   triangleGltf(extra?) -> a one-triangle glTF JSON (positions with min/max, one mesh, one node)
//   triangleBin() -> the 36-byte position buffer for triangleGltf
const pad4 = (buf, fill) => {
  const n = (4 - (buf.length % 4)) % 4;
  return n ? Buffer.concat([buf, Buffer.alloc(n, fill)]) : buf;
};

export function glb(json, bin = null, opts = {}) {
  const text = typeof json === "string" ? json : JSON.stringify(json);
  const jsonChunk = opts.pad === false ? Buffer.from(text) : pad4(Buffer.from(text), 0x20);
  const parts = [];
  const head = Buffer.alloc(12);
  const chunkHead = Buffer.alloc(8);
  chunkHead.writeUInt32LE(opts.jsonLength ?? jsonChunk.length, 0);
  chunkHead.writeUInt32LE(opts.jsonType ?? 0x4e4f534a, 4);
  parts.push(head, chunkHead, jsonChunk);
  if (bin) {
    const b = pad4(Buffer.from(bin), 0);
    const binHead = Buffer.alloc(8);
    binHead.writeUInt32LE(b.length, 0);
    binHead.writeUInt32LE(0x004e4942, 4);
    parts.push(binHead, b);
  }
  const total = parts.reduce((a, p) => a + p.length, 0);
  head.writeUInt32LE(opts.magic ?? 0x46546c67, 0);
  head.writeUInt32LE(opts.version ?? 2, 4);
  head.writeUInt32LE(opts.declaredLength ?? total, 8);
  return Buffer.concat(parts);
}

export function triangleBin() {
  const b = Buffer.alloc(36);
  for (const [i, v] of [0, 0, 0, 1, 0, 0, 0, 1, 0].entries()) b.writeFloatLE(v, i * 4);
  return b;
}

export function triangleGltf(extra = {}) {
  return {
    asset: { version: "2.0", generator: "glb-testkit" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 3,
        type: "VEC3",
        min: [0, 0, 0],
        max: [1, 1, 0],
      },
    ],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }],
    buffers: [{ byteLength: 36 }],
    ...extra,
  };
}

export const triangleGlb = (extra) => glb(triangleGltf(extra), triangleBin());
