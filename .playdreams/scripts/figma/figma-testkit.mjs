/** Offline stand-in for the Figma REST API and image CDN, plus shortcuts to build REST-shaped nodes. */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeProjectTempDir } from "../lib/project-tmp.mjs";
import { encodePng } from "../png-codec.mjs";

const FIXTURES = new URL("./__fixtures__/figma-rest/", import.meta.url);
export const DUMP_SCRIPT = fileURLToPath(new URL("dump_rects.gd", FIXTURES));
export const NODES_RESPONSE = JSON.parse(
  readFileSync(new URL("main-menu.nodes.json", FIXTURES), "utf8"),
);
export const [FRAME_ID] = Object.keys(NODES_RESPONSE.nodes);
export const FRAME = NODES_RESPONSE.nodes[FRAME_ID].document;
export const FRAME_LINK = `https://www.figma.com/design/KEY1/Game?node-id=${FRAME_ID.replace(":", "-")}`;
export const DIGIT_REF = "5f7c7a6e2493fc9d9516f90d6e4a07c956556c89";

export const PNG = encodePng({ width: 2, height: 2, data: Buffer.alloc(16, 200) });
export const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1]);

/** A fetch that answers like api.figma.com; `calls` records every request. */
export function fakeFigma({ response = NODES_RESPONSE, fill = PNG, render = PNG } = {}) {
  const calls = [];
  const json = (body) => ({ ok: true, status: 200, json: async () => body });
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), headers: init.headers ?? {} });
    const { pathname, searchParams, host } = new URL(url);
    if (host === "cdn.test") {
      const bytes = pathname.startsWith("/fill/") ? fill : render;
      return { ok: true, status: 200, arrayBuffer: async () => bytes };
    }
    if (pathname.endsWith("/nodes")) return json(response);
    if (pathname.endsWith("/images")) {
      const refs = JSON.stringify(response).match(/(?<="imageRef":")\w+/g) ?? [];
      const images = Object.fromEntries(refs.map((r) => [r, `https://cdn.test/fill/${r}`]));
      return json({ error: false, status: 200, meta: { images } });
    }
    const ids = searchParams.get("ids").split(",");
    const images = Object.fromEntries(ids.map((id) => [id, `https://cdn.test/render/${id}`]));
    return json({ err: null, images });
  };
  return { fetch, calls };
}

export function tempProject(env = "JEN_FIGMA_ENABLED=true\nFIGMA_PAT=fixture-only\n") {
  const root = makeProjectTempDir("figma-export-");
  writeFileSync(join(root, ".env"), env);
  return root;
}

let serial = 0;
/** One REST-shaped layer at (x, y) in its parent. */
export function layer(type, name, [x, y, w, h], props = {}) {
  serial += 1;
  const relativeTransform = [
    [1, 0, x],
    [0, 1, y],
  ];
  return { id: `9:${serial}`, name, type, size: { x: w, y: h }, relativeTransform, ...props };
}
export const solid = (r, g, b, opacity) => ({
  type: "SOLID",
  blendMode: "NORMAL",
  color: { r, g, b, a: 1 },
  ...(opacity !== undefined && { opacity }),
});
