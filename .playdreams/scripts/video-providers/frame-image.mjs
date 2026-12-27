// A conditioning frame in the form a video model takes: no alpha. A cutout is laid on the magenta
// ground the prompt names (the same key the matte removes), and widened to the clip's aspect ratio
// with it, so a tall character is not cropped by a 16:9 clip. Pure pixels, no network.
import { encodePng } from "../png-codec.mjs";

const KEY_RGB = [0xff, 0x00, 0xff]; // the magenta ground of prompt-suffix.mjs

/** Lay a decoded PNG's pixels on the ground, in place. Returns whether any of them was see-through. */
export function flattenOnKey(png) {
  const d = png.data;
  let cutout = false;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 255) continue;
    cutout = true;
    const a = d[i + 3] / 255;
    for (let c = 0; c < 3; c++) d[i + c] = Math.round(d[i + c] * a + KEY_RGB[c] * (1 - a));
    d[i + 3] = 255;
  }
  return cutout;
}

/** The picture centred on a ground of `ratio` (width / height); unchanged when it has that shape. */
export function padToRatio(png, ratio) {
  const width = Math.max(png.width, Math.round(png.height * ratio));
  const height = Math.max(png.height, Math.round(png.width / ratio));
  if (width - png.width < 2 && height - png.height < 2) return png;
  const data = Buffer.alloc(width * height * 4, Buffer.from([...KEY_RGB, 255]));
  const left = Math.floor((width - png.width) / 2);
  const top = Math.floor((height - png.height) / 2);
  for (let y = 0; y < png.height; y++)
    Buffer.from(png.data.buffer, png.data.byteOffset, png.data.length).copy(
      data,
      ((y + top) * width + left) * 4,
      y * png.width * 4,
      (y + 1) * png.width * 4,
    );
  return { width, height, data };
}

/** The bytes of an RGB PNG. */
export const encodeRgb = ({ width, height, data }) =>
  encodePng({ width, height, data, colorType: 2 });
