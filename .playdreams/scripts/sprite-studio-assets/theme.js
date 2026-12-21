// Light<->dark theme for the Sprite Studio shells. The token layer's base palette is dark; the light
// choice sets data-theme="light" on <body>, which the light token block overrides. Default when
// nothing is saved: LIGHT (the shell already renders it, so there is no dark flash).
// The choice is remembered per viewer in a cookie AND localStorage. The cookie is what carries it
// across sessions: the studio's port changes between launches, localStorage is keyed by origin
// (port included), cookies are not. Storage can throw (private windows, blocked site data), so
// every access is guarded and the UI works without it. Wires the shell's .tt-opt buttons on import.
export const KEY = "ss.theme";
export const COOKIE = "ss_theme";
const YEAR_S = 365 * 24 * 3600;

const pick = (v) => (v === "dark" ? "dark" : v === "light" ? "light" : null);

/** The remembered theme: cookie first, then localStorage, else light. */
export function savedTheme(doc = globalThis.document, store) {
  let fromCookie = null;
  try {
    fromCookie = pick(/(?:^|;\s*)ss_theme=(light|dark)(?:;|$)/.exec(doc?.cookie ?? "")?.[1]);
  } catch {}
  if (fromCookie) return fromCookie;
  try {
    return pick((store ?? globalThis.localStorage)?.getItem(KEY)) ?? "light";
  } catch {
    return "light";
  }
}

export function persistTheme(theme, doc = globalThis.document, store) {
  try {
    if (doc) doc.cookie = `${COOKIE}=${theme}; Max-Age=${YEAR_S}; Path=/; SameSite=Strict`;
  } catch {}
  try {
    (store ?? globalThis.localStorage)?.setItem(KEY, theme);
  } catch {
    /* storage unavailable: the cookie (if any) still carries it */
  }
}

function apply(theme) {
  const body = document.body;
  if (theme === "light") body.dataset.theme = "light";
  else delete body.dataset.theme;
  for (const b of document.querySelectorAll(".tt-opt")) {
    const on = b.dataset.theme === theme;
    b.classList.toggle("on", on);
    b.setAttribute("aria-pressed", String(on));
  }
}

if (globalThis.document?.body) {
  apply(savedTheme());
  for (const b of document.querySelectorAll(".tt-opt")) {
    b.addEventListener("click", () => {
      const theme = b.dataset.theme === "dark" ? "dark" : "light";
      apply(theme);
      persistTheme(theme);
    });
  }
}
