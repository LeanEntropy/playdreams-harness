const requireValid = ok => { if (!ok) throw new Error("Unsupported skin"); };

// Read raw glTF components before a renderer has a chance to normalize or drop sets.
export function weights(g,data) {
  const used = new Set();
  const counts = {vertices:0,unweighted:0,notNormalized:0,overFour:0,maxInfluences:0};
  function scan(attributes,n,skin) {
    const names = Object.keys(attributes).filter(name=>/^(JOINTS|WEIGHTS)_/.test(name));
    if (!skin && !names.length) return;
    requireValid(skin && names.length >= 2 && names.length <= 16 && names.length%2 === 0);
    const sums = new Float64Array(n), influences = new Uint8Array(n);
    for (let set=0; set<names.length/2; set++) {
      const j = attributes["JOINTS_"+set], w = attributes["WEIGHTS_"+set];
      const a = g.accessors[j], b = g.accessors[w];
      requireValid(a?.type === "VEC4" && b?.type === "VEC4" && a.count === n && b.count === n &&
        [5121,5123].includes(a.componentType) && !a.normalized);
      const divisor = new Map([[5121,255],[5123,65535],[5126,1]]).get(b.componentType);
      requireValid(divisor && (b.normalized ?? false) === (divisor !== 1));
      const indices = data[j], values = data[w];
      for (let i=0; i<values.length; i++) {
        const joint = indices[i], value = values[i]/divisor;
        requireValid(joint < skin.joints.length && value >= 0 && value <= 1);
        if (!value) continue;
        used.add(skin.joints[joint]);
        sums[i>>2] += value;
        influences[i>>2]++;
      }
    }
    counts.vertices += n;
    for (let i=0;i<n;i++) {
      if (!influences[i]) counts.unweighted++;
      else if (Math.abs(sums[i]-1)>1e-5) counts.notNormalized++;
      if (influences[i]>4) counts.overFour++;
      counts.maxInfluences = Math.max(counts.maxInfluences,influences[i]);
    }
  }
  return {scan,counts,used};
}

const aliases = {
  Hips:["hips","hip","pelvis"], Spine:["waist","spine"], Chest:["spine01","chest","spine1"],
  UpperChest:["spine02","upperchest","spine2"], Neck:["neck","necktwist01"], Head:["head"]
};
for (const side of ["Left","Right"]) {
  for (const [slot,variants] of Object.entries({
    Shoulder:["shoulder","clavicle"], UpperArm:["upperarm","arm"], LowerArm:["lowerarm","forearm"],
    Hand:["hand"], UpperLeg:["upperleg","thigh","upleg"], LowerLeg:["lowerleg","calf","leg"],
    Foot:["foot"], Toes:["toes","toebase"]
  })) {
    const long = side.toLowerCase(), short = long[0];
    aliases[side+slot] = variants.flatMap(v=>[long+v,short+v,v+short]);
  }
}

export function rigReport(g,joints,{counts,used}) {
  const tree = [];
  function visit(node,parent) {
    const item = g.nodes[node];
    if (joints.has(node)) {
      requireValid(item.name == null || typeof item.name === "string" && item.name.length <= 256);
      tree.push({node,parent,name:item.name || "#"+node,weighted:used.has(node)});
      parent = node;
    }
    for (const child of item.children ?? []) visit(child,parent);
  }
  for (const root of g.scenes[0].nodes) visit(root,null);
  const lookup = new Map();
  for (const {node,name} of tree) {
    const key = name.toLowerCase().replace(/^mixamorig[:_]?/,"").replace(/[_. -]/g,"");
    lookup.set(key,lookup.has(key) ? null : node);
  }
  const humanoid = Object.entries(aliases).map(([slot,keys])=>{
    const first = keys.find(key=>lookup.has(key));
    return {slot,node:lookup.get(first) ?? null};
  });
  const otherTargets = new Set();
  for (const clip of g.animations ?? []) for (const {target} of clip.channels)
    if (!joints.has(target.node)) otherTargets.add(target.node);
  return {tree,humanoid,weights:counts,otherTargets:[...otherTargets]};
}

export function quadrupedMap(tree) {
  const names=new Map();
  let tails=1;
  for (const {name,node} of tree) {
    const key=name.toLowerCase().replace(/^tripo::/,"").replace(/[_. -]/g,"").replace(/^tail0+(?=[1-9])/,"tail");
    names.set(key,names.has(key)?null:node);
    const tail=/^tail0*([1-9][0-9]*)$/.exec(key);
    if (tail && Number(tail[1])<=tree.length) tails=Math.max(tails,Number(tail[1]));
  }
  const rows=[];
  function add(slot,...aliases) {
    const key=[slot.toLowerCase(),...aliases].find(k=>names.has(k));
    rows.push({slot,node:names.get(key)??null});
  }
  add("Root","body");
  add("Pelvis","back","hips","spine0");
  add("Spine1","torso");
  add("Spine2","torso2");
  add("Spine3","torso3");
  add("Neck1","neck","head0");
  add("Neck2","head2");
  add("Head","head4");
  add("Jaw");
  for (let i=1;i<=tails;i++) add("Tail"+i);
  for (const end of ["F","H"]) for (const side of ["L","R"]) {
    const leg=end+side, suffix=side.toLowerCase(), front=end==="F";
    const limb=(front?"0":"1")+(side==="L"?"left":"right")+"limb";
    // The hind hock is distal to the knee. Skip intermediate segments
    // when matching the four semantic landmarks on a five-joint limb.
    add(leg+"Upper",(front?"frontupperleg":"backleg")+suffix,limb+"0");
    add(leg+"Lower",(front?"frontlowerleg":"backupperleg")+suffix,limb+"1");
    add(leg+"Foot",leg.toLowerCase()+"hoof",(front?"ikfrontleg":"ikbackleg")+suffix,limb+"3");
    add(leg+"Toe",(front?"ff":"ffb")+suffix,limb+"4");
  }
  for (const side of ["L","R"]) {
    add("Ear"+side,"ear1"+side.toLowerCase());
    add("Antler"+side);
  }
  return rows;
}
