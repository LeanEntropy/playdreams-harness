/** Browser consumer for uncompressed-v1, manifest schema 1 or 2. The caller owns the GLTFLoader and flag. */
export async function loadCharacter(id, tier, loader, manifestURL, request = fetch) {
  const response = await request(manifestURL, {cache:"no-store"});
  if (!response.ok) throw Error("Character manifest unavailable");
  const manifest = await response.json();
  const entry = manifest.characters?.[id];
  if ((manifest.schemaVersion !== 1 && manifest.schemaVersion !== 2) || tier !== "default" || !/^[a-z][a-z0-9-]{0,47}$/.test(id))
    throw Error("Unsupported character export");
  function url(ref,prefix,ext) {
    if (!/^[a-f0-9]{64}$/.test(ref?.sha256) || ref.path !== prefix+"."+ref.sha256+"."+ext ||
        (ext==="glb" && (!Array.isArray(ref.decoders) || ref.decoders.length)))
      throw Error("Unsupported character export");
    return new URL(ref.path,manifestURL).href;
  }
  const model=await loader.loadAsync(url(entry?.files?.[tier],id+"/"+id,"glb"));
  if (manifest.draft!==true) return model;

  if (entry.spring===null) {
    if (!/^r1-[a-f0-9]{64}$/.test(entry.rev) || entry.loadouts) throw Error("Incompatible rig draft");
    return model;
  }
  if (entry.spring) {
    const {parent,glb,settings}=entry.spring;
    if (parent!==entry.rev || glb!=="sha256:"+entry.files[tier].sha256 || !settings || entry.loadouts)
      throw Error("Incompatible rig draft");
    return Object.assign(model,{spring:entry.spring});
  }

  // Resolve the small hand catalog once. Runtime switches are synchronous,
  // including handing both hands to the game on the first reserved frame.
  const rows=new Map();
  let carry, anchor, prop;
  for (const [name,ref] of Object.entries(entry.loadouts)) {
    const result=await request(url(ref,id+"/loadout","json"));
    if (!result.ok) throw Error("Missing loadout");
    const data=await result.arrayBuffer();
    const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",data));
    if ("sha256:"+ref.sha256!==ref.rev ||
        Array.from(digest,b=>b.toString(16).padStart(2,"0")).join("")!==ref.sha256)
      throw Error("Changed loadout");
    const row=JSON.parse(new TextDecoder().decode(data));
    // Legacy read path: v1 stored "rowing" for both hands reserved.
    if (row.mode==="rowing") row.mode="reserved";
    if (row.name!==name || row.rev!==entry.rev || row.rigHash!==entry.rigHash ||
        row.socketSetSha!==entry.socketSetSha || !["free","carry","reserved"].includes(row.mode) ||
        row.items.length!==(row.mode==="carry"?1:0)) throw Error("Incompatible loadout");
    if (row.mode==="carry") {
      const item=row.items[0], meta=Object.hasOwn(manifest.items,item.item) ? manifest.items[item.item] : null;
      const socket=entry.sockets[item.socket];
      if (!/^[a-z][a-z0-9-]{0,47}$/.test(item.item) || !meta || meta.rev!==item.itemRev || meta.licence!=="CC0-1.0" ||
          !socket || socket.node!=="socket_"+item.socket ||
          (carry && JSON.stringify(carry)!==JSON.stringify(item))) throw Error("Unsupported hand item");
      carry=item;
      anchor=model.scene.getObjectByName(socket.node);
      if (anchor?.parent?.name!==socket.bone) throw Error("Missing hand socket");
    }
    rows.set(name,row);
  }
  if (carry) {
    const file=manifest.items[carry.item].files[tier];
    prop=(await loader.loadAsync(url(file,"items/"+carry.item,"glb"))).scene;
    prop.position.fromArray(carry.grip.pos);
    prop.quaternion.fromArray(carry.grip.quat);
  }
  let mode="free";
  function equip(socket,itemId) {
    if (!carry || socket!==carry.socket || itemId!==carry.item || mode==="reserved")
      throw Error("Hand unavailable");
    if (prop.parent!==anchor) anchor.add(prop);
    mode="carry";
  }
  function unequip(socket) {
    if (!Object.hasOwn(entry.sockets,socket)) throw Error("Unknown socket");
    if (mode==="carry") {
      prop.removeFromParent();
      mode="free";
    }
  }
  function setLoadout(name) {
    const row=rows.get(name);
    if (!row) throw Error("Unknown loadout");
    mode=row.mode;
    if (mode==="carry") equip(carry.socket,carry.item);
    else prop?.removeFromParent();
  }
  return Object.assign(model,{equip,unequip,setLoadout});
}
