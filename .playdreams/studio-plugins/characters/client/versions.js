// Two buttons above the tabs: the workspace model and the one draft kept for this character. Without a
// draft they are not there.
export function versionSwitch(host,flip) {
  const box = document.createElement("div");
  box.className = "cs-versions";
  box.setAttribute("role","group");
  box.setAttribute("aria-label","Model version");
  box.hidden = true;
  let kept, shown;
  const [workspace,draft] = ["Workspace",""].map(text=>{
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = text;
    box.append(button);
    return button;
  });
  host.prepend(box);
  workspace.onclick = () => { if (shown) flip(); };
  draft.onclick = () => { if (shown!==kept) flip(kept); };
  return {
    /** A newly reviewed draft replaces the one before. Nothing clears it. */
    keep(result) {
      kept = result;
      box.hidden = !kept;
      const revision = kept?.lineage.revision ?? "";
      draft.textContent = "Draft "+revision.replace(/^r\d+-/,"").slice(0,4)+"…";
      draft.title = revision;
    },
    show(result) {
      shown = result;
      workspace.setAttribute("aria-pressed",String(!shown));
      draft.setAttribute("aria-pressed",String(!!shown && shown===kept));
    }
  };
}
