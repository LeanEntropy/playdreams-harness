// The 3D viewer's keys and toolbar (plan 2026-12-09 §4.4, §4.5, §6.6): T textures, W wireframe,
// F reset view, Space play/pause. Keys act only while the viewer has focus or the pointer is over
// it, and never inside an input, a textarea, an editable field or the chat. Every key and button
// goes through studio_set_view (the store), the same path the chat's studio_set_view takes.
//
//   keyCommand(event, { active, view, playing }) -> a studio_set_view patch | null   (pure)
//   wireModelKeys(root, { isActive, getView, isPlaying, dispatch, win })

const TYPING = "input, textarea, select, [contenteditable], [contenteditable=''], .sc-panel, .chat";

export function keyCommand(e, { active, view = {}, playing = false }) {
  if (!active || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return null;
  if (e.target?.closest?.(TYPING)) return null;
  const k = e.key;
  if (k === "t" || k === "T") return { textures: view.textures === false };
  if (k === "w" || k === "W") return { wireframe: view.wireframe !== true };
  if (k === "f" || k === "F") return { frame: true };
  if (k === " ") return { animation: playing ? "" : "first" };
  return null;
}

/** The toolbar's button -> its patch (data-mview = textures | wireframe | frame | play). */
export function buttonCommand(name, { view = {}, playing = false }) {
  if (name === "textures") return { textures: view.textures === false };
  if (name === "wireframe") return { wireframe: view.wireframe !== true };
  if (name === "frame") return { frame: true };
  if (name === "play") return { animation: playing ? "" : "first" };
  if (name === "thumb") return { thumbnail: "set" };
  return null;
}

export function wireModelKeys(root, { isActive, getView, isPlaying, dispatch, win = globalThis }) {
  win.addEventListener("keydown", (e) => {
    const patch = keyCommand(e, { active: isActive(), view: getView(), playing: isPlaying() });
    if (!patch) return;
    e.preventDefault();
    dispatch(patch);
  });
  root.addEventListener("click", (e) => {
    const b = e.target.closest?.("[data-mview]");
    if (!b) return;
    const patch = buttonCommand(b.dataset.mview, { view: getView(), playing: isPlaying() });
    if (patch) dispatch(patch);
  });
}
