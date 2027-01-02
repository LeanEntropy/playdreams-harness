export function sketchfab(stage,apiFetch) {
  const dialog=document.createElement("dialog");
  dialog.className="cs-sketch";
  dialog.setAttribute("aria-label","Sketchfab search");
  dialog.innerHTML=`<style>
    .cs-sketch{width:min(940px,90vw);max-height:80vh;background:var(--base);color:var(--ink);border:1px solid var(--edge);border-radius:16px;padding:22px;font:14px/1.5 system-ui}
    .cs-sketch::backdrop{background:#080a10aa}
    .cs-stage .cs-sketch form{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:0 0 10px}
    .cs-sketch input,.cs-sketch button{font:inherit;background:var(--base);color:var(--clay);padding:8px 12px;border:1px solid var(--edge);border-radius:8px;cursor:pointer}
    .cs-sketch input{flex:1;color:var(--ink);cursor:text}
    .cs-sketch button[type=submit]{background:var(--clay);color:var(--base)}
    .cs-sketch section{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(255px,100%),1fr));gap:14px;margin-top:14px}
    .cs-sketch article{border-radius:12px;border:1px solid var(--edge);overflow:hidden;padding:12px;overflow-wrap:anywhere}
    .cs-sketch img,.cs-sketch iframe{width:100%;aspect-ratio:16/9;object-fit:cover;border:0;border-radius:7px}
    .cs-sketch small,.cs-sketch a{display:block;color:var(--dim);font-size:13px;margin:4px 0}
    .cs-sketch a{font-size:16px;color:var(--clay)}
    .cs-sketch iframe{max-height:42vh}
  </style><form><h2>Sketchfab</h2><input data-action="char_sketchfab_search" type="search" required maxlength="120" autofocus aria-label="Search Sketchfab" placeholder="Try camping lantern">
    <button data-action="char_sketchfab_search" type="submit">Search</button><button data-local type="button">Close</button></form>
    <small>Search sends your query to Sketchfab and loads public thumbnails. Preview only. Imports are disabled.</small>
    <div role="status"></div><div class="cs-embed"></div><section></section>`;
  // With a studio extension in the project, the page may show no other site (sprite-studio-shell.mjs).
  const outside=document.documentElement.dataset.frames==="none";
  if (outside) dialog.querySelector("small").textContent+=" This project has studio extensions, so a model opens on Sketchfab in a new tab.";
  stage.append(dialog);
  const form=dialog.querySelector("form"), input=form.querySelector("input");
  const status=dialog.querySelector("[role=status]"), results=dialog.querySelector("section"), preview=dialog.querySelector(".cs-embed");
  form.querySelector("[type=button]").onclick=()=>dialog.close();
  let serial=0;
  dialog.onclose=()=>{serial++;preview.replaceChildren();if (!results.childElementCount) status.textContent="";};
  form.onsubmit=async event=>{
    event.preventDefault();
    const ticket=++serial;
    preview.replaceChildren();
    results.replaceChildren();
    if (!input.value.trim()) {status.textContent="Enter a search term.";return;}
    status.textContent="Searching…";
    try {
      const {models}=await apiFetch("plugin/characters/sketchfab?"+new URLSearchParams({q:input.value}));
      if (ticket!==serial) return;
      status.textContent=models.length ? "Downloadable models · "+models.length : "No matches. Try another term.";
      for (const m of models) {
        const article=document.createElement("article");
        results.append(article);
        function add(tag,text) {
          const el=document.createElement(tag);
          el.textContent=text;
          article.append(el);
          return el;
        }
        if (m.thumbnail) Object.assign(add("img",""),{alt:"",referrerPolicy:"no-referrer",src:m.thumbnail});
        Object.assign(add("a",m.name||"Model page"),{href:m.url,target:"_blank",rel:"noopener noreferrer"});
        add("small",(m.author||"Unknown creator")+" · "+m.licence);
        add("small",["faces","vertices","clips"].map(k=>(m[k]?.toLocaleString()??"?")+" "+k).join(" · "));
        add("small",m.hints.length ? "Tags · "+m.hints.join(", ") : "Rig and morphs unverified");
        if (outside) {
          const link=add("button","Open on Sketchfab");
          link.title="Opens the model's Sketchfab page in a new tab";
          link.onclick=()=>window.open(m.url,"_blank","noopener,noreferrer");
          continue;
        }
        add("button","Preview in 3D").onclick=()=>{
          const frame=document.createElement("iframe");
          frame.title=m.name+" on Sketchfab";
          frame.referrerPolicy="no-referrer";
          frame.setAttribute("sandbox","allow-scripts allow-same-origin allow-pointer-lock");
          frame.src="https://sketchfab.com/models/"+m.uid+"/embed";
          preview.replaceChildren(frame);
          dialog.scrollTop=0;
        };
      }
    } catch { if (ticket===serial) status.textContent="Sketchfab unavailable. Try again later."; }
  };
  const open=()=>dialog.showModal();
  const button=document.createElement("button");
  button.className="btn cs-find";
  button.textContent="Sketchfab";
  button.onclick=open;
  stage.querySelector(".cs-settings").before(button);
  return open;
}
