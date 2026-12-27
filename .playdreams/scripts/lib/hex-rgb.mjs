/** "#RGB" or "#RRGGBB" (the # optional) as { r, g, b }, or null when it is not a colour. */
export function parseHex(hex) {
  const h = String(hex ?? "").replace(/^#/, "");
  if (!/^(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(h)) return null;
  const full = h.length === 3 ? h.replace(/./g, "$&$&") : h;
  const [r, g, b] = [0, 2, 4].map((i) => Number.parseInt(full.slice(i, i + 2), 16));
  return { r, g, b };
}
