const uid = /^[a-f0-9]{32}$/;
const label = x => typeof x==="string" ? x.trim().slice(0,150) : "";
const count = x => Number.isSafeInteger(x) && x>=0 ? x : null;

function card(m) {
  if (!uid.test(m?.uid) || m.isAgeRestricted!==false || m.isDownloadable!==true) return [];
  const images = Array.isArray(m.thumbnails?.images) ? m.thumbnails.images : [];
  const photo = images.filter(i=>typeof i?.url==="string" &&
    i.url.startsWith("https://media.sketchfab.com/models/"+m.uid+"/thumbnails/") &&
    /^https:\/\/media\.sketchfab\.com\/models\/[a-f0-9]+\/thumbnails\/[a-zA-Z0-9_/-]+\.(jpeg|jpg|png|webp)$/.test(i.url))
    .sort((a,b)=>Math.abs(a.width-400)-Math.abs(b.width-400))[0];
  const tags = Array.isArray(m.tags) ? m.tags.map(t=>label(t?.name)) : [];
  return [{uid:m.uid,name:label(m.name),author:label(m.user?.displayName)||label(m.user?.username),
    licence:label(m.license?.label)||"Unknown",downloadable:true,faces:count(m.faceCount),
    vertices:count(m.vertexCount),clips:count(m.animationCount),thumbnail:photo?.url??null,
    url:"https://sketchfab.com/3d-models/"+m.uid,
    hints:tags.filter(t=>/^(rig|rigged|morphs?|morphtargets?|blendshapes?|shape-?keys?|arkit|skinned)$/i.test(t)).slice(0,5)}];
}

export async function searchSketchfab(q,request=fetch) {
  if (typeof q!=="string" || !q.trim() || q.length>120) throw new Error("Invalid query");
  const params = new URLSearchParams({type:"models",downloadable:"true",count:"12",q:q.trim()});
  try {
    const response = await request("https://api.sketchfab.com/v3/search?"+params,
      {redirect:"error",credentials:"omit",signal:AbortSignal.timeout(10000)});
    if (response.ok) {
      const {results} = await response.json();
      return {ok:true,models:results.slice(0,12).flatMap(card)};
    }
  } catch { /* Never propagate a provider response or request URL. */ }
  throw new Error("Sketchfab unavailable");
}
