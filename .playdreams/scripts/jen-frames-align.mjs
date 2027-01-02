// jen-frames-align — correct position drift across animation frames: grounded feet that wander
// row to row, and a body centre that wanders frame to frame, read as the character hopping. Per
// row (one generation batch), the baseline is the median bottom of its grounded frames and the
// whole row shifts by ONE dy to a common baseline, so a jump arc inside a row survives; an
// airborne row borrows its neighbour's dy. Each tile centres its BODY (the widest run of occupied
// columns, which skips thin projectiles), on a padded canvas so nothing clips.
// Method from scenario-labs/skills skills/scenario-sprite-animation/references/lane-schemas.md (MIT, (c) 2026 Scenario).
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor((s.length - 1) / 2)] : null;
};
const spread = (xs) => (xs.length ? Math.max(...xs) - Math.min(...xs) : 0);

export function bottomRow({ width, height, data }) {
  for (let y = height - 1; y >= 0; y--)
    for (let x = 0; x < width; x++) if (data[(y * width + x) * 4 + 3] > 0) return y;
  return -1;
}

export function columnOccupancy({ width, height, data }) {
  const occ = new Int32Array(width);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) if (data[(y * width + x) * 4 + 3] > 0) occ[x]++;
  return occ;
}

export function widestRun(occ, threshold) {
  let best = null;
  let start = -1;
  for (let x = 0; x <= occ.length; x++) {
    const on = x < occ.length && occ[x] >= threshold;
    if (on && start < 0) start = x;
    if (!on && start >= 0) {
      if (!best || x - 1 - start > best.end - best.start) best = { start, end: x - 1 };
      start = -1;
    }
  }
  return best ? { ...best, center: (best.start + best.end) / 2 } : null;
}

function rowDy(rows, info, tol, airborne) {
  const base = rows.map((idx) => {
    const live = idx.filter((i) => info[i].bottom >= 0);
    if (!live.length) return null;
    const low = Math.max(...live.map((i) => info[i].bottom));
    return median(live.filter((i) => info[i].bottom >= low - tol).map((i) => info[i].bottom));
  });
  const grounded = base.filter((b, r) => b !== null && !airborne.includes(r));
  const common = median(grounded);
  const dy = base.map((b, r) =>
    b === null || airborne.includes(r) || common === null ? null : Math.round(common - b),
  );
  return dy.map((d, r) => {
    if (d !== null) return d;
    for (let k = 1; k < rows.length; k++)
      for (const n of [r - k, r + k]) if (n >= 0 && n < rows.length && dy[n] !== null) return dy[n];
    return 0;
  });
}

// Spread of the per-row grounded baselines, each row offset by dyOf(row).
function baselineSpread(rows, groundedIdx, info, dyOf) {
  const bases = rows.map((idx, r) =>
    median(idx.filter((i) => groundedIdx.includes(i)).map((i) => info[i].bottom + dyOf(r))),
  );
  return spread(bases.filter((b) => b !== null));
}

export function planAlignment(
  frames,
  { rows, occupancyFrac = 0.03, groundTolFrac = 0.03, airborneRows = [] },
) {
  const { width: w, height: h } = frames[0];
  const info = frames.map((f) => {
    const run = widestRun(columnOccupancy(f), Math.max(1, Math.round(occupancyFrac * h)));
    return { bottom: bottomRow(f), center: run ? run.center : null };
  });
  const tol = Math.max(2, Math.round(groundTolFrac * h));
  const dyByRow = rowDy(rows, info, tol, airborneRows);
  const shifts = frames.map(() => ({ dx: 0, dy: 0 }));
  for (const [r, idx] of rows.entries())
    for (const i of idx)
      if (info[i].bottom >= 0)
        shifts[i] = { dx: Math.round((w - 1) / 2 - info[i].center), dy: dyByRow[r] };
  const groundedIdx = rows
    .flatMap((idx, r) => (airborneRows.includes(r) ? [] : idx))
    .filter((i) => info[i].bottom >= 0);
  const centers = info.flatMap((x, i) => (x.center === null ? [] : [[x.center, shifts[i].dx]]));
  return {
    shifts,
    empty: info.flatMap((x, i) => (x.bottom < 0 ? [i] : [])),
    report: {
      centerSpreadBefore: spread(centers.map(([c]) => c)),
      centerSpreadAfter: spread(centers.map(([c, dx]) => c + dx)),
      baselineSpreadBefore: baselineSpread(rows, groundedIdx, info, () => 0),
      baselineSpreadAfter: baselineSpread(rows, groundedIdx, info, (r) => dyByRow[r]),
    },
  };
}

export function applyAlignment(frames, shifts) {
  const { width: w, height: h } = frames[0];
  const padX = Math.max(0, ...shifts.map((s) => Math.abs(s.dx)));
  const padY = Math.max(0, ...shifts.map((s) => Math.abs(s.dy)));
  const W = w + 2 * padX;
  const H = h + 2 * padY;
  return frames.map((f, i) => {
    const out = Buffer.alloc(W * H * 4);
    const ox = padX + shifts[i].dx;
    const oy = padY + shifts[i].dy;
    for (let y = 0; y < h; y++)
      f.data.copy(out, ((oy + y) * W + ox) * 4, y * w * 4, (y + 1) * w * 4);
    return { width: W, height: H, data: out };
  });
}
