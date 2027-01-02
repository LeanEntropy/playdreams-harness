// User-resizable viewer box: drag handles, keyboard steps, presets and a per-browser saved size.
// Harness: the one resize module (0.169.0 resize.js merged with the harness viewer-size.js). The size
// keeps the harness key (cs.viewerSize), the default is Fit (never past the fold), and a double-click
// on a handle resets to it.
export const storageKey = "cs.viewerSize";
export const limits = { minW:320, maxW:1600, minH:240, maxH:1400 };
export const presets = { S:{w:420,h:380}, M:{w:600,h:520}, L:{w:820,h:700} };
export const defaultSize = presets.M;
export const initialSize = { fit:true };  // what the viewer shows until the user picks a size
const tabRows = 84;  // the inspector's two rows of tabs
const sidePanel = 310;  // minimum width the right-hand panel keeps

const round = n => Math.round(n);
export function clampSize({w,h},avail={}) {
  const maxW = Math.max(limits.minW,Math.min(limits.maxW,avail.w ?? Infinity));
  const maxH = Math.max(limits.minH,Math.min(limits.maxH,avail.h ?? Infinity));
  const num = (v,d) => Number.isFinite(v) ? v : d;
  return { w:round(Math.min(maxW,Math.max(limits.minW,num(w,defaultSize.w)))),
    h:round(Math.min(maxH,Math.max(limits.minH,num(h,defaultSize.h)))) };
}

export function loadSize(storage) {
  try {
    const raw = JSON.parse(storage?.getItem(storageKey) ?? "null");
    if (raw?.fit === true) return { fit:true };
    if (Number.isFinite(raw?.w) && Number.isFinite(raw?.h)) return clampSize(raw);
  } catch {}
  return { ...initialSize };
}

export function saveSize(storage,size) {
  try {
    if (!size) storage?.removeItem(storageKey);
    else storage?.setItem(storageKey,JSON.stringify(size.fit ? {fit:true} : clampSize(size)));
  } catch {}
}

// Arrow keys move the edge the handle owns; Shift takes bigger steps; Home/End jump to the limits.
export function keyStep(size,axis,key,shift) {
  const step = shift ? 64 : 16, next = { ...size };
  const width = axis !== "h", height = axis !== "w";
  if (width && key === "ArrowRight") next.w += step;
  else if (width && key === "ArrowLeft") next.w -= step;
  else if (height && key === "ArrowDown") next.h += step;
  else if (height && key === "ArrowUp") next.h -= step;
  else if (key === "Home") { if (width) next.w = limits.minW; if (height) next.h = limits.minH; }
  else if (key === "End") { if (width) next.w = limits.maxW; if (height) next.h = limits.maxH; }
  else return null;
  return clampSize(next);
}

export const css = `
    .cs-viewport {position:relative;grid-row:2;min-width:0}
    .cs-viewport > figure {height:var(--cs-view-h,520px);min-height:0}
    .cs-viewport > figure img {height:100%}
    .cs-grip {position:absolute;z-index:3;touch-action:none;outline:none;background:transparent}
    .cs-grip[data-axis=w] {top:0;right:-5px;width:10px;bottom:10px;cursor:ew-resize}
    .cs-grip[data-axis=h] {left:0;bottom:-5px;height:10px;right:10px;cursor:ns-resize}
    .cs-grip[data-axis=wh] {right:-5px;bottom:-5px;width:18px;height:18px;cursor:nwse-resize}
    .cs-grip::after {content:"";position:absolute;border-radius:3px;background:color-mix(in srgb,var(--dim) 55%,transparent);opacity:.55;transition:opacity .15s,background .15s}
    .cs-grip[data-axis=w]::after {top:50%;left:3px;width:4px;height:42px;margin-top:-21px}
    .cs-grip[data-axis=h]::after {left:50%;top:3px;height:4px;width:42px;margin-left:-21px}
    .cs-grip[data-axis=wh]::after {right:6px;bottom:6px;width:9px;height:9px;border-radius:0 0 3px 0;background:none;
      border-right:2px solid color-mix(in srgb,var(--dim) 70%,transparent);border-bottom:2px solid color-mix(in srgb,var(--dim) 70%,transparent)}
    .cs-grip:hover::after,.cs-grip:focus-visible::after,.cs-grip[data-active]::after {opacity:1;background:var(--clay)}
    .cs-grip[data-axis=wh]:hover::after,.cs-grip[data-axis=wh]:focus-visible::after,.cs-grip[data-axis=wh][data-active]::after {background:none;border-color:var(--clay)}
    .cs-grip:focus-visible {box-shadow:inset 0 0 0 2px var(--clay)}
    .cs-sizes {display:inline-flex;align-items:center;gap:2px;margin-left:auto}
    .cs-sizes button {width:auto;margin:0;padding:3px 7px;font:12px "Hanken Grotesk",system-ui,sans-serif;justify-content:center;border-radius:6px}
    .cs-sizes span {color:var(--dim);margin-right:4px;font:11px var(--mono)}
    .cs-sizes span[data-fit] {display:none}
`;

// layout: the .cs-layout grid; viewport: wrapper around the figure. Width drives the middle grid column.
export function viewerResize(layout,viewport,{storage=globalThis.localStorage,win=globalThis}={}) {
  let size = loadSize(storage), labelled = [];
  const grips = [["w","Resize viewer width"],["h","Resize viewer height"],["wh","Resize viewer width and height"]].map(([axis,label]) => {
    const grip = document.createElement("div");
    grip.className = "cs-grip";
    grip.dataset.axis = axis;
    grip.tabIndex = 0;
    grip.setAttribute("role","separator");
    grip.setAttribute("aria-label",label+". Arrow keys resize, Shift for bigger steps.");
    if (axis !== "wh") grip.setAttribute("aria-orientation",axis === "w" ? "vertical" : "horizontal");
    viewport.append(grip);
    return grip;
  });
  // How far the nearest scrolling ancestor is scrolled: the stage is measured as if it were not.
  function scrolled() {
    for (let el = viewport.parentElement; el; el = el.parentElement)
      if (/auto|scroll/.test(win.getComputedStyle?.(el)?.overflowY ?? "")) return el.scrollTop;
    return win.scrollY ?? 0;
  }
  // Space the viewer may take now: the layout row minus side columns, and the window below the viewer.
  function available() {
    const cols = win.getComputedStyle?.(layout).gridTemplateColumns.split(" ").map(parseFloat) ?? [];
    const gap = parseFloat(win.getComputedStyle?.(layout).columnGap) || 0;
    const top = viewport.getBoundingClientRect().top + scrolled();
    const below = viewport.parentElement ? viewport.parentElement.getBoundingClientRect().bottom - viewport.getBoundingClientRect().bottom : 0;
    // Three columns: list, stage, inspector. Two: the list is a row on top.
    const beside = cols.length === 3 ? cols[0] + sidePanel + 2*gap : cols.length === 2 ? sidePanel + gap : 0;
    // One: the inspector is below the stage. Its tabs stay in sight, so that it can be found.
    const tabs = cols.length === 1 ? tabRows : 0;
    return { w:layout.clientWidth - beside,
      h:Math.max(limits.minH,(win.innerHeight ?? 900) - Math.max(0,top) - below - tabs - 16) };
  }
  /** Height the inspector may take: the window below the top of the stage column. */
  function room() {
    return round((win.innerHeight ?? 900) - Math.max(0,(viewport.parentElement?.getBoundingClientRect().top ?? 0) + scrolled()) - 16)+"px";
  }
  function current() { return size.fit ? clampSize(available()) : size; }
  function apply() {
    const {w,h} = current();
    layout.style.setProperty("--cs-view-w",w+"px");
    viewport.style.setProperty("--cs-view-h",h+"px");
    layout.style.setProperty("--cs-room",room());
    const [gw,gh,gwh] = grips;
    for (const [grip,now,min,max] of [[gw,w,limits.minW,limits.maxW],[gh,h,limits.minH,limits.maxH]]) {
      grip.setAttribute("aria-valuenow",now);
      grip.setAttribute("aria-valuemin",min);
      grip.setAttribute("aria-valuemax",max);
    }
    gwh.setAttribute("aria-valuetext",w+" by "+h+" pixels");
    gw.setAttribute("aria-valuetext",w+" pixels wide");
    gh.setAttribute("aria-valuetext",h+" pixels high");
    for (const label of labelled) {
      label.textContent = size.fit ? "Fit" : w+"×"+h;
      label.toggleAttribute?.("data-fit",!!size.fit); // the pressed button says so already
      [...label.parentElement?.children ?? []].find(el=>el.textContent==="Fit" && el!==label)?.setAttribute("aria-pressed",String(!!size.fit));
    }
  }
  function reset() { saveSize(storage,null); size = { ...initialSize }; apply(); }
  function set(next,persist=true) {
    size = next.fit ? { fit:true } : clampSize(next,{ w:available().w });
    if (persist) saveSize(storage,size);
    apply();
  }
  for (const grip of grips) {
    const axis = grip.dataset.axis;
    grip.addEventListener("pointerdown",event => {
      if (event.button !== 0) return;
      event.preventDefault();
      grip.setPointerCapture?.(event.pointerId);
      grip.dataset.active = "";
      const start = current(), x = event.clientX, y = event.clientY;
      const move = e => set({ w:axis === "h" ? start.w : start.w + e.clientX - x,
        h:axis === "w" ? start.h : start.h + e.clientY - y },false);
      const end = () => {
        delete grip.dataset.active;
        grip.removeEventListener("pointermove",move);
        saveSize(storage,size);
      };
      grip.addEventListener("pointermove",move);
      grip.addEventListener("pointerup",end,{once:true});
      grip.addEventListener("pointercancel",end,{once:true});
    });
    grip.addEventListener("dblclick",reset);
    grip.addEventListener("keydown",event => {
      const next = keyStep(current(),axis,event.key,event.shiftKey);
      if (!next) return;
      event.preventDefault();
      set(next);
    });
  }
  win.addEventListener?.("resize",() => { if (size.fit) apply(); else layout.style.setProperty("--cs-room",room()); });
  apply();
  // The strips below the stage appear after the first Fit, and Settings, Filters or a wrapping header
  // move it. Both change the section's height. The next frame, so the observer never sees its own change.
  let waiting = false;
  function refit() {
    waiting = false;
    if (layout.style.getPropertyValue("--cs-room") !== room()) layout.style.setProperty("--cs-room",room());
    const {w,h} = current();
    if (size.fit && (layout.style.getPropertyValue("--cs-view-w") !== w+"px" || viewport.style.getPropertyValue("--cs-view-h") !== h+"px")) apply();
  }
  if (win.ResizeObserver) {
    const observer = new win.ResizeObserver(() => {
      if (waiting) return;
      waiting = true;
      if (win.requestAnimationFrame) win.requestAnimationFrame(refit);
      else refit();
    });
    for (const el of viewport.parentElement?.children ?? []) if (el !== viewport) observer.observe(el);
    const section = viewport.closest?.(".cs-stage");
    if (section) observer.observe(section);
  }
  return {
    get size() { return current(); },
    set,
    reset,
    // Toolbar group: S, M, L, Fit and Reset, plus the live size readout.
    controls(parent) {
      const group = document.createElement("span");
      group.className = "cs-sizes";
      group.setAttribute("role","group");
      group.setAttribute("aria-label","Viewer size");
      const readout = document.createElement("span");
      readout.setAttribute("aria-live","polite");
      group.append(readout);
      for (const [name,title] of [["S","Small viewer"],["M","Medium viewer"],["L","Large viewer"],["Fit","Fit viewer to the window"],["Reset","Reset viewer size"]]) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = name === "Reset" ? "↺" : name;
        button.title = title;
        button.setAttribute("aria-label",title);
        button.onclick = () => name === "Reset" ? reset() : set(name === "Fit" ? { fit:true } : presets[name]);
        group.append(button);
      }
      labelled = labelled.filter(label => label.isConnected).concat(readout);
      parent.append(group);
      apply();
      return group;
    },
  };
}
