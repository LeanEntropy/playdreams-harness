// Provisional §6.4 limits. Unspecified metrics remain informational.
const limits = {
  Hero:[[6000,40,512],[12000,56,1024],[20000,80,2048]],
  Large:[[4000,32,512],[8000,48,1024],[12000,60,2048]],
  Small:[[2500,28,256],[5000,40,512],[8000,48,1024]],
  Tiny:[[600,0],[1200],[2000]],
};

export function budget(stats,kind,tier) {
  const rows = limits[kind];
  const edge = Math.max(0,...stats.textures.map(t => Math.max(t.width,t.height)));
  return [stats.triangles,stats.joints,edge].map((value,i) => {
    const cap = rows[tier][i];
    const state = cap == null ? "Unrated" : value <= cap ? "Fits" :
      rows[tier+1]?.[i] >= value ? "Next tier" : "Over";
    return {value,cap,state};
  });
}

export function showBudget(panel,{stats,kind}) {
  panel.innerHTML = '<select data-local aria-label="Budget class"></select><select data-local aria-label="Budget tier"></select><div></div><small></small>';
  const [group,tier] = panel.querySelectorAll("select");
  for (const name of Object.keys(limits)) group.add(new Option(name));
  group.value = kind === "biped" ? "Hero" : "Small";
  for (const name of ["Low","Medium","High"]) tier.add(new Option(name));
  tier.selectedIndex = 1;
  const row = panel.querySelector("div");
  function update() {
    row.replaceChildren();
    budget(stats,group.value,tier.selectedIndex).forEach(({value,cap,state},i) => {
      const badge = document.createElement("span");
      badge.dataset.state = state;
      badge.textContent = ["Tris","Joints","Texture px"][i]+" "+value+(cap == null ? "" : " / "+cap);
      badge.title = "Provisional · "+state;
      badge.setAttribute("aria-label",badge.textContent+" · "+state);
      row.append(badge);
    });
  }
  group.onchange = tier.onchange = update;
  update();
  const {textures,vertices,joints,materials,draws,bytes,maxInfluences} = stats;
  const mb = textures.reduce((sum,t) => sum+t.area*4*4/3,0)/1e6;
  const sizes = textures.map(t => t.width+"×"+t.height).join(", ");
  panel.querySelector("small").textContent = [
    maxInfluences+" max influences",materials+(materials===1 ? " material" : " materials"),draws+(draws===1 ? " draw" : " draws"),
    sizes && sizes+" (~"+mb.toFixed(1)+" MB RGBA + mips)",
    (bytes/1e6).toFixed(2)+" MB GLB",(vertices*joints).toLocaleString("en-US")+" verts × joints"
  ].filter(Boolean).join(" · ");
  panel.hidden = false;
}
