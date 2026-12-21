// Zero-dep line diff for "which lines did this write change". Common prefix and suffix are
// trimmed, then an LCS runs over the middle (the same algorithm as opus-compat-migrate.mjs
// lcsOps). Above DIFF_CELL_CAP cells the whole middle counts as changed.

export const DIFF_CELL_CAP = 4_000_000;

function trimmedMiddle(before, after) {
  let pre = 0;
  while (pre < before.length && pre < after.length && before[pre] === after[pre]) pre++;
  let suf = 0;
  while (
    suf < before.length - pre &&
    suf < after.length - pre &&
    before[before.length - 1 - suf] === after[after.length - 1 - suf]
  )
    suf++;
  return (before.length - pre - suf) * (after.length - pre - suf);
}

/** True when the trimmed middle is over DIFF_CELL_CAP, so mapUnchangedLines is degraded. */
export function overCap(before, after) {
  return trimmedMiddle(before, after) > DIFF_CELL_CAP;
}

/**
 * The hunks that turn `before` into `after`: `{ baseStart, baseEnd, del, add }`, where
 * before[baseStart..baseEnd) (`del`) is replaced by `add`. Each hunk sits between two unchanged
 * lines or a file edge. Over-cap input returns null: the degraded map is not a real diff.
 */
export function hunks(before, after) {
  if (overCap(before, after)) return null;
  const map = mapUnchangedLines(before, after);
  const out = [];
  let pb = -1;
  let pa = -1;
  const close = (b, a) => {
    if (b - pb > 1 || a - pa > 1)
      out.push({
        baseStart: pb + 1,
        baseEnd: b,
        del: before.slice(pb + 1, b),
        add: after.slice(pa + 1, a),
      });
    pb = b;
    pa = a;
  };
  for (let j = 0; j < map.length; j++) if (map[j] !== -1) close(map[j], j);
  close(before.length, after.length);
  return out;
}

/**
 * For each line of `after`, the index of the `before` line it is an unchanged copy of
 * (an `=` in the diff), or -1 when the line is changed or new.
 */
export function mapUnchangedLines(before, after) {
  const out = new Array(after.length).fill(-1);
  let pre = 0;
  while (pre < before.length && pre < after.length && before[pre] === after[pre]) {
    out[pre] = pre;
    pre++;
  }
  let suf = 0;
  while (
    suf < before.length - pre &&
    suf < after.length - pre &&
    before[before.length - 1 - suf] === after[after.length - 1 - suf]
  ) {
    out[after.length - 1 - suf] = before.length - 1 - suf;
    suf++;
  }
  const a = before.slice(pre, before.length - suf);
  const b = after.slice(pre, after.length - suf);
  const n = a.length;
  const m = b.length;
  if (n === 0 || m === 0 || n * m > DIFF_CELL_CAP) return out;
  const w = m + 1;
  const dp = new Int32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i * w + j] =
        a[i] === b[j]
          ? dp[(i + 1) * w + j + 1] + 1
          : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out[pre + j] = pre + i;
      i++;
      j++;
    } else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) i++;
    else j++;
  }
  return out;
}
