import { jobPanel } from "./jobs.js";

// Multiply decoded sRGB bytes with integer rounding. Always start from the original atlas.
export function tint(source,bits,hex) {
  if (!/^#[0-9a-f]{6}$/i.test(hex) || source.length%4 || bits.length !== Math.ceil(source.length/32))
    throw Error("Invalid tint inputs");
  const factors = [1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));
  const result = source.slice();
  for (let i=0;i<source.length/4;i++) {
    if (!(bits[i>>3] & (1<<(i&7)))) continue;
    for (let c=0;c<3;c++) result[i*4+c] = Math.round(source[i*4+c]*factors[c]/255);
  }
  return result;
}

export async function outfit(panel,apiFetch,params,opened,signal,review) {
  try {
    const [{bits,texels,draft,generation,jobsEnabled,model,uvHash,sha256:mask},{swatches=[]}] = await Promise.all([
      apiFetch("plugin/characters/regions?"+params),
      apiFetch("plugin/characters/settings").catch(()=>({swatches:[]}))]);
    if (signal.aborted) return;
    const paint = opened.prepareTint(Uint8Array.from(atob(bits),c=>c.charCodeAt(0)));
    panel.innerHTML = `<h3>Jumper tint</h3><div></div><small></small>
      <button type="button" data-action="char_draft" disabled>Save draft</button><small role="status"></small>`;
    const row = panel.querySelector("div"), save = panel.querySelector("button");
    const status = panel.querySelector('[role="status"]');
    panel.querySelector("small").textContent = texels.toLocaleString("en-US")+" texels";
    let {previous,stale} = draft;
    let reviewed = false, uncertain = false;
    let saved = draft.tints?.jumper, selected = saved ?? "#ffffff", busy = false;
    const updateJob = jobsEnabled && generation && jobPanel(panel,apiFetch,generation,signal,
      {id:params.get("id"),rev:params.get("rev"),model,mask,uvHash},review);
    function refresh() {
      const changed = stale ? reviewed : selected !== (saved ?? "#ffffff");
      if (updateJob) updateJob(saved && !changed && !busy && !uncertain && !stale ? previous : null,changed || busy || uncertain);
      save.disabled = busy || uncertain || !generation || !changed;
      status.textContent = busy ? "Saving..." : stale ? "Draft out of date. Review the new mask before saving."
        : changed ? "Unsaved preview" : saved ? "Draft saved" : "Original";
      if (uncertain) status.textContent = "Save unconfirmed. Check the checkout and reload to review the latest draft.";
      if (!generation) status.textContent += " \u00b7 Read only";
    }
    // Original first, then the art direction's swatches. A saved tint the palette no longer lists stays visible.
    const choices = [["Original","#ffffff"],...swatches.filter(s=>s.hex!=="#ffffff").map(s=>[s.name,s.hex])];
    if (saved && !choices.some(([,hex])=>hex===saved)) choices.push(["Saved",saved]);
    if (choices.length===1) panel.querySelector("small").after(Object.assign(document.createElement("small"),
      {textContent:"No art direction palette. Only Original is available."}));
    for (const [name,hex] of choices) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = name;
      button.style.borderLeft = "8px solid "+hex;
      button.setAttribute("aria-pressed",hex === selected);
      button.onclick = () => {
        paint(hex);
        reviewed = true;
        selected = hex;
        for (const item of row.children) item.setAttribute("aria-pressed",item === button);
        refresh();
      };
      row.append(button);
    }
    if (saved) paint(saved);
    refresh();
    save.onclick = async () => {
      if (signal.aborted || save.disabled) return;
      const jumper = selected;
      busy = true;
      refresh();
      try {
        const {outfitRev} = await apiFetch("plugin/characters/draft",{method:"POST",generation,
          body:{id:params.get("id"),kind:"outfit",
            payload:{rev:params.get("rev"),model,uvHash,mask,previous,jumper}}});
        if (!outfitRev) throw Error();
        previous = outfitRev;
        saved = jumper;
        stale = false;
        busy = false;
        refresh();
      } catch (e) {
        busy = false;
        uncertain = e.code !== "CANCELLED" && e.code !== "SWATCH_NOT_IN_ART_DIRECTION";
        refresh();
        if (e.code === "CANCELLED") status.textContent = "Save cancelled";
        if (e.code === "SWATCH_NOT_IN_ART_DIRECTION") status.textContent = "This colour left the art direction palette. Pick another.";
      }
    };
  } catch {
    if (!signal.aborted) panel.textContent = "Jumper mask or draft unavailable for this revision.";
  }
}
