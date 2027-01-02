// The studio's one header nav, as data. Every studio page — the Sprites shells and the
// Companion site — renders its navigation from this list as ONE row in the top header. The studio
// has no Home entry (its landing page is Gallery); the Companion site alone prepends its own Home
// (COMPANION_HOME, renderTopNav's withHome) so its entries browser stays reachable. There is no left navigation sidebar on any of them. A new destination (the
// Images page) is one entry here. `tab` marks the entries the studio_navigate tool drives
// (studio-reducer.js TABS); a test pins hrefs and tabs to the shell routes.
/** The Companion site's own Home link (its index.html): rendered only on Companion pages. */
export const COMPANION_HOME = Object.freeze({
  id: "home",
  label: "Home",
  href: "/docs/companion/index.html",
});
export const STUDIO_NAV = Object.freeze([
  Object.freeze({
    id: "gallery",
    label: "Gallery",
    href: "/art-studio/gallery",
    tab: "gallery",
  }),
  Object.freeze({ id: "images", label: "Images", href: "/art-studio/images", tab: "images" }),
  // The 3D tab: the Gallery page showing only 3D models (glb, gltf, fbx); a model opens the viewer.
  Object.freeze({ id: "models", label: "3D", href: "/art-studio/3d", tab: "models" }),
  Object.freeze({
    id: "sprite",
    label: "Sprites",
    href: "/art-studio",
    tab: "sprites",
    badge: "v1",
  }),
  Object.freeze({
    id: "characters",
    label: "3D Character Studio",
    href: "/art-studio/characters",
    tab: "characters",
  }),
]);
// The Settings gear (settings.js): not a page link. The Art Studio top bar renders it after the
// theme toggle, before the viewer badge (renderGear); the Companion site, whose top bar is its own,
// keeps it at the end of its nav row (renderTopNav's withGear, on by default with withHome).
export const STUDIO_GEAR = Object.freeze({
  id: "settings",
  label: "Settings",
  href: "/art-studio/settings",
  tab: "settings",
  icon: "&#9881;",
});

// The Keys page link (keys.js): beside the gear, before it; the owner's key editor has its own page.
export const STUDIO_KEYS = Object.freeze({
  id: "keys",
  label: "Keys",
  href: "/art-studio/keys",
  tab: "keys",
});

function navLink(n, activeId, hrefs) {
  const on = n.id === activeId;
  const href = Object.hasOwn(hrefs, n.id) ? hrefs[n.id] : n.href;
  const action = n.tab ? ` data-action="studio_navigate" data-tab="${n.tab}"` : "";
  const badge = n.badge ? `<span class="badge">${n.badge}</span>` : "";
  const icon = n.icon ? `<span class="nav-icon" aria-hidden="true">${n.icon}</span>` : "";
  const cls = `nav-item${n.icon ? " nav-gear" : ""}${on ? " active" : ""}`;
  const title = n.icon ? ` title="${n.label}"` : "";
  return `<a id="nav-${n.id}" class="${cls}" href="${href}"${title}${action}${on ? ' aria-current="page"' : ""}>${icon}<span class="t">${n.label}</span>${badge}</a>`;
}

/**
 * The header nav: one <nav class="top-nav"> of links, the active one marked. `hrefs` overrides an
 * entry's link by id (the Companion's own pages reach Home as a relative index.html).
 * @param {string} activeId
 * @param {{ hrefs?: Record<string, string>, withHome?: boolean, withGear?: boolean }} [opts]
 */
export function renderTopNav(activeId, { hrefs = {}, withHome = false, withGear = withHome } = {}) {
  const entries = [
    ...(withHome ? [COMPANION_HOME] : []),
    ...STUDIO_NAV,
    ...(withGear ? [STUDIO_GEAR] : []),
  ];
  const links = entries.map((n) => navLink(n, activeId, hrefs)).join("");
  return `<nav class="top-nav" id="ss-nav" aria-label="Studio">${links}</nav>`;
}

/** The Settings gear as a top-bar control of its own, the active route marked. */
export const renderGear = (activeId) => navLink(STUDIO_GEAR, activeId, {});

/** The Keys link, beside the gear in the top bar, the active route marked. */
export const renderKeysLink = (activeId) =>
  navLink(STUDIO_KEYS, activeId, {}).replace('class="nav-item', 'class="nav-item nav-keys');
