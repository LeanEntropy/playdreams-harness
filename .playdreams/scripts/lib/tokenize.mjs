/**
 * Text -> terms. Every identifier-shaped run is kept WHOLE and also split on separators and
 * camel-case humps. Lower-cased; single characters dropped as noise.
 */
export function tokenize(text) {
  const out = [];
  const push = (t) => {
    const s = t.toLowerCase();
    if (s.length > 1) out.push(s);
  };
  for (const raw of String(text ?? "").match(/[A-Za-z0-9_./\\:+#@-]{2,}/g) ?? []) {
    const trimmed = raw.replace(/^[./\\:+#@-]+|[./\\:+#@-]+$/g, "");
    if (!trimmed) continue;
    push(trimmed);
    if (!/^[A-Za-z0-9]+$/.test(trimmed))
      for (const part of trimmed.split(/[^A-Za-z0-9]+/)) push(part);
    for (const hump of trimmed.split(/[^A-Za-z0-9]+/))
      if (/[a-z][A-Z]/.test(hump)) for (const h of hump.split(/(?<=[a-z0-9])(?=[A-Z])/)) push(h);
  }
  return out;
}
