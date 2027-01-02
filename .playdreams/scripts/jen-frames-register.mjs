// jen-frames-register — cross-clip REGISTRATION and EVENT-FRAME remapping, as
// pure decidable functions.
//
// Harness doctrine Non-negotiable #8 — anything with a decidable answer is code, not a
// sentence a model re-derives per run — so they are functions with tests here.
//
// Every clip of one character is generated in its OWN video with its own framing
// and zoom, so in-engine the character POPS in size or position the instant it
// swaps clips. The idle is the reference; every other clip is scaled and offset
// to match it.
//
// CONVENTION: every measurement here is in PIXEL-INDEX space (a feet centroid of
// 379.0 means "row 379"), compared against `size / 2` — the arithmetic the source
// doc uses. That leaves a sub-pixel residual versus a pixel-centre convention,
// which is why the doctrine says to tune the result +/-2px by eye in-engine
// rather than treating these numbers as final.

// Per-row opaque extent of an RGBA frame: [{ y, left, right, width }] for rows
// that have any opaque pixel. `width` is the run extent, not the pixel count.
export function rowExtents({ data, width, height }, { minAlpha = 0 } = {}) {
  const rows = [];
  for (let y = 0; y < height; y++) {
    let left = -1;
    let right = -1;
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] <= minAlpha) continue;
      if (left < 0) left = x;
      right = x;
    }
    if (left >= 0) rows.push({ y, left, right, width: right - left + 1 });
  }
  return rows;
}

// THE BODY box — not the silhouette box. A raised arm or an out-held prop
// inflates the full bounding box without the body actually being bigger, and
// correcting for THAT makes the character visibly shrink (the source's worked
// case: matching by full height gave scale 0.31 instead of the correct 0.40).
// So: drop rows whose opaque run is a small fraction of the figure's widest row.
export function bodyBox(frame, { thinFraction = 0.25, minAlpha = 0 } = {}) {
  const rows = rowExtents(frame, { minAlpha });
  if (rows.length === 0) return null;
  const maxWidth = rows.reduce((m, r) => Math.max(m, r.width), 0);
  const kept = rows.filter((r) => r.width >= thinFraction * maxWidth);
  const body = kept.length > 0 ? kept : rows;
  const minY = body[0].y;
  const maxY = body[body.length - 1].y;
  const minX = body.reduce((m, r) => Math.min(m, r.left), Number.POSITIVE_INFINITY);
  const maxX = body.reduce((m, r) => Math.max(m, r.right), -1);
  return { minX, minY, maxX, maxY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

// Ground contact — the centroid of the opaque pixels in the bottom slice of the
// BODY rows (the leg mass). Position is corrected against this, not against the
// bbox centre: a pose change moves the centre, but the feet stay on the floor.
export function feetCentroid(
  frame,
  { thinFraction = 0.25, bottomFraction = 0.12, minAlpha = 0 } = {},
) {
  const box = bodyBox(frame, { thinFraction, minAlpha });
  if (!box) return null;
  const band = Math.max(1, Math.round(box.height * bottomFraction));
  const yStart = box.maxY - band + 1;
  const { data, width } = frame;
  let sx = 0;
  let sy = 0;
  let n = 0;
  for (let y = yStart; y <= box.maxY; y++) {
    for (let x = box.minX; x <= box.maxX; x++) {
      if (data[(y * width + x) * 4 + 3] <= minAlpha) continue;
      sx += x;
      sy += y;
      n += 1;
    }
  }
  return n === 0 ? null : { x: sx / n, y: sy / n, samples: n };
}

// SIZE match. Scale this clip so its rendered body height equals the idle's.
//   clipScale = (idleBodyHeight * idleScale) / clipBodyHeight
export function clipScaleFor({ clipBodyHeight, idleBodyHeight, idleScale = 1 }) {
  if (!(clipBodyHeight > 0)) throw new Error("register: clipBodyHeight must be > 0");
  return (idleBodyHeight * idleScale) / clipBodyHeight;
}

// POSITION match, horizontal. Both clips render around the same node origin, so
// the feet land at the same screen x when
//   nodeX + idleFeetOffset*idleScale == nodeX + (clipFeetOffset + offsetX)*clipScale
// where each *FeetOffset* is the feet centroid measured from ITS OWN frame
// centre. Solving for the sprite's `offset.x`, in CLIP texture px:
export function offsetXFor({
  clipFeetX,
  clipFrameWidth,
  idleFeetX,
  idleFrameWidth,
  idleScale = 1,
  clipScale = 1,
}) {
  if (!(clipScale > 0)) throw new Error("register: clipScale must be > 0");
  const idleOffset = idleFeetX - idleFrameWidth / 2;
  const clipOffset = clipFeetX - clipFrameWidth / 2;
  return (idleOffset * idleScale) / clipScale - clipOffset;
}

// A centred death/one-shot sheet ignores feet entirely, so the player needs an
// `offset_y` to feet-anchor it or the corpse floats or sinks.
//   offsetY = frameHeight/2 - feetY      (400px frame, feet at 379 -> -179)
export function feetAnchorOffsetY({ frameHeight, feetY }) {
  return frameHeight / 2 - feetY;
}

// The whole registration for one clip against the idle, from two decoded
// frames (each clip's FIRST frame). Returns the numbers to put on the sprite
// plus the measurements they came from, so a human can check them.
export function registrationFor(clipFrame, idleFrame, { idleScale = 1, thinFraction = 0.25 } = {}) {
  const clipBody = bodyBox(clipFrame, { thinFraction });
  const idleBody = bodyBox(idleFrame, { thinFraction });
  if (!clipBody || !idleBody) throw new Error("register: a frame has no opaque pixels");
  const scale = clipScaleFor({
    clipBodyHeight: clipBody.height,
    idleBodyHeight: idleBody.height,
    idleScale,
  });
  const clipFeet = feetCentroid(clipFrame, { thinFraction });
  const idleFeet = feetCentroid(idleFrame, { thinFraction });
  const offsetX =
    clipFeet && idleFeet
      ? offsetXFor({
          clipFeetX: clipFeet.x,
          clipFrameWidth: clipFrame.width,
          idleFeetX: idleFeet.x,
          idleFrameWidth: idleFrame.width,
          idleScale,
          clipScale: scale,
        })
      : 0;
  const offsetY = clipFeet
    ? feetAnchorOffsetY({ frameHeight: clipFrame.height, feetY: clipFeet.y })
    : 0;
  return {
    scale,
    offsetX,
    offsetY,
    measurements: { clipBody, idleBody, clipFeet, idleFeet },
  };
}

// EVENT FRAME remap. The number a human reads off a contact sheet is in SOURCE
// video frames; the in-game clip runs at a different fps (games animate at 8-18,
// sources at 24/30) and may be trimmed. Convert by FRACTION, never by copying
// the number:
//   releaseFraction = eventFrame / sourceFrameCount
//   releaseFrame    = round(releaseFraction * (processedFrameCount - 1))
// (83/144 of a 108-frame processed clip -> 62.) `eventFrame` is 0-based, as
// ffmpeg's `drawtext %{n}` prints it.
export function remapEventFrame({ eventFrame, sourceFrameCount, processedFrameCount }) {
  if (!(sourceFrameCount > 0)) throw new Error("register: sourceFrameCount must be > 0");
  if (!(processedFrameCount > 0)) throw new Error("register: processedFrameCount must be > 0");
  const fraction = eventFrame / sourceFrameCount;
  const idx = Math.round(fraction * (processedFrameCount - 1));
  return Math.max(0, Math.min(processedFrameCount - 1, idx));
}

// A loop pick comes back 1-based inclusive (the way a human counts frames in the
// picker); the pipeline trims by counts. `total` is the picked folder's length.
export function trimsForLoop({ inFrame, outFrame, total }) {
  if (!(inFrame >= 1) || !(outFrame >= inFrame) || !(outFrame <= total))
    throw new Error(`register: bad loop window in=${inFrame} out=${outFrame} total=${total}`);
  return { trimFirst: inFrame - 1, trimLast: total - outFrame };
}

// A ping-pong clip is authored as FRAMES, not as a playback mode — frame players
// run forward only. Append the reverse run EXCLUDING both endpoints so neither
// is held for two ticks: N forward frames become 2N-2. Returns 0-based indices
// into the trimmed window.
export function pingPongOrder(count) {
  const order = [];
  for (let i = 0; i < count; i++) order.push(i);
  for (let i = count - 2; i >= 1; i--) order.push(i);
  return order;
}
