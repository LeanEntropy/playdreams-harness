import { crc32, deflateSync } from "node:zlib";
export function fixture(overrides = {}, binary = Buffer.alloc(36)) {
  const json = JSON.stringify({ asset:{version:"2.0"}, buffers:[{byteLength:binary.length}],
    scenes:[{nodes:[0,1]}], bufferViews:[{buffer:0,byteLength:36}], nodes:[{mesh:0},{}], meshes:[{primitives:[{attributes:{POSITION:0}}]}],
    skins:[{joints:[1]}], animations:[{name:"Walk",channels:[]}],
    accessors:[{count:3,type:"VEC3",componentType:5126,bufferView:0}], ...overrides });
  const end = 20 + Math.ceil(json.length/4)*4;
  const data = Buffer.alloc(end + 8 + binary.length);
  [0x46546c67,2,data.length,end-20,0x4e4f534a].forEach((n,i) => data.writeUInt32LE(n,i*4));
  data.write(json.padEnd(end-20),20);
  binary.copy(data,end+8);
  data.writeUInt32LE(binary.length,end);
  data.writeUInt32LE(0x004e4942,end+4);
  return data;
}
export function mask(rows,size=2) {
  function chunk(name,data) {
    const b = Buffer.alloc(data.length+12);
    b.writeUInt32BE(data.length);
    b.write(name,4);
    data.copy(b,8);
    b.writeUInt32BE(crc32(b.subarray(4,-4)),b.length-4);
    return b;
  }
  const header = Buffer.from("00000002000000020800000000","hex");
  header.writeUInt32BE(size);
  header.writeUInt32BE(size,4);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a","hex"),
    chunk("IHDR",header),
    chunk("IDAT",deflateSync(Buffer.from(rows))),chunk("IEND",Buffer.alloc(0))]);
}

// The CC0 fox declares Body as the skeleton despite sibling joint chains.
// Correct only this test input, before computing any review hashes.
export function exportFox(source) {
  const bytes=Buffer.from(source);
  const end=20+bytes.readUInt32LE(12);
  const doc=JSON.parse(bytes.toString("utf8",20,end));
  doc.skins[0].skeleton=1;
  const json=JSON.stringify(doc);
  if (Buffer.byteLength(json)>end-20) throw Error("Fixture JSON too large");
  bytes.fill(32,20,end);
  bytes.write(json,20);
  return bytes;
}

export function morphFixture() {
  const bin=Buffer.alloc(72);
  bin.writeFloatLE(1,12);
  bin.writeFloatLE(1,28);
  bin.writeFloatLE(0.25,36);
  return fixture({
    animations:undefined,skins:undefined,
    nodes:[{mesh:0,name:"Head",children:[1]},
      {name:"socket_head",translation:[0,1,0],rotation:[0,0.6,0,0.8]}],
    scenes:[{nodes:[0]}],
    meshes:[{extras:{targetNames:["jawOpen"]},
      primitives:[{attributes:{POSITION:0},targets:[{POSITION:1}]}]}],
    bufferViews:[0,36].map(byteOffset=>({byteOffset,byteLength:36,buffer:0,target:34962})),
    accessors:[0,1].map(bufferView=>({bufferView,count:3,type:"VEC3",componentType:5126,
      min:[0,0,0],max:bufferView ? [0.25,0,0] : [1,1,0]}))
  },bin);
}

// A shared seam at y=1. Only the head tip moves with jawOpen.
export function splitHeadFixture(change=()=>{},moving=false) {
  const chunks=[],bufferViews=[],accessors=[];
  let offset=0;
  function add(type,values,bounds={},vertex=true) {
    const joints=values instanceof Uint8Array;
    const bytes=Buffer.from(joints?values:new Float32Array(values).buffer);
    chunks.push(bytes);
    bufferViews.push({buffer:0,byteOffset:offset,byteLength:bytes.length,...(vertex?{target:34962}:{})});
    offset+=bytes.length;
    return accessors.push({bufferView:accessors.length,componentType:joints?5121:5126,
      count:values.length/({VEC3:3,VEC4:4,SCALAR:1}[type]),type,...bounds})-1;
  }
  const JOINTS_0=add("VEC4",new Uint8Array(12)),WEIGHTS_0=add("VEC4",[1,0,0,0,1,0,0,0,1,0,0,0]);
  const primitive=(y)=>({attributes:{JOINTS_0,WEIGHTS_0,
    POSITION:add("VEC3",[-1,1,0,1,1,0,0,y,0],{min:[-1,Math.min(y,1),0],max:[1,Math.max(y,1),0]})}});
  const body=primitive(0),head=primitive(2);
  body.material=head.material=0;
  head.targets=[{POSITION:add("VEC3",[0,0,0,0,0,0,0,-0.25,0],{min:[0,-0.25,0],max:[0,0,0]})}];
  const input=add("SCALAR",[0,0.5,1],{min:[0],max:[1]},false);
  const clip=(name,node,path,output)=>({name,samplers:[{input,output}],channels:[{sampler:0,target:{node,path}}]});
  const doc={materials:[{doubleSided:true}],scene:0,scenes:[{nodes:[0,1,2]}],nodes:[{name:"Hips"},{mesh:0,skin:0,name:"Body"},{mesh:1,skin:0,name:"Head"}],
    skins:[{joints:[0],skeleton:0}],meshes:[{primitives:[body]},{extras:{targetNames:["jawOpen"]},primitives:[head]}],
    animations:[clip("Bob",0,"translation",add("VEC3",[0,0,0,0,0.125,0,0,0,0],{},false)),
      clip("Speak",2,"weights",add("SCALAR",[0,1,0],{},false))],bufferViews,accessors};
  if (moving) {
    doc.nodes[0].children=[3];
    doc.nodes.push({name:"Rig_Head"});
    doc.skins[0].joints.push(3);
    head.attributes.JOINTS_0=add("VEC4",new Uint8Array([0,0,0,0,0,0,0,0,1,0,0,0]));
    const rotation=(axis,degrees)=>add("VEC4",degrees.flatMap(d=>{
      const r=d*Math.PI/360;
      return [...axis.map(v=>v*Math.sin(r)),Math.cos(r)];
    }),{},false);
    const turn=clip("Turn",0,"rotation",rotation([0,0,1],[0,40,0]));
    const nod=clip("Nod",3,"rotation",rotation([1,0,0],[20,50,20]));
    function append(dest,src) {
      dest.channels.push({...src.channels[0],sampler:dest.samplers.length});
      dest.samplers.push(src.samplers[0]);
    }
    append(turn,clip("",3,"rotation",rotation([0,1,0],[0,30,0])));
    const talk=clip("Talk",2,"weights",add("SCALAR",[0.25,1,0.25],{},false));
    append(talk,nod);
    doc.animations.push(turn,nod,talk);
  }
  change(doc);
  return fixture(doc,Buffer.concat(chunks));
}

// A shared open texture. Only the head node owns eyelid masks.
export function atlasFixture(change=()=>{},moving=false) {
  const src=splitHeadFixture(undefined,moving),end=20+src.readUInt32LE(12);
  const g=JSON.parse(src.subarray(20,end)),bin=src.subarray(end+8);
  const head=g.meshes[1];
  delete head.extras;
  delete head.primitives[0].targets;
  g.animations=g.animations.filter(a=>!a.channels.some(c=>c.target.path==="weights"));
  const uv=Buffer.from(new Float32Array([0,0,1,0,0,1]).buffer);
  const png=mask([0,255,255,0,255,255]);
  const bufferView=g.bufferViews.push({buffer:0,byteOffset:bin.length,byteLength:uv.length,target:34962})-1;
  const texcoord=g.accessors.push({bufferView,componentType:5126,type:"VEC2",count:3})-1;
  for (const mesh of g.meshes) mesh.primitives[0].attributes.TEXCOORD_0=texcoord;
  g.images=[{mimeType:"image/png",bufferView:g.bufferViews.push({
    buffer:0,byteOffset:bin.length+uv.length,byteLength:png.length})-1}];
  g.textures=[{source:0}];
  g.materials[0].pbrMetallicRoughness={baseColorTexture:{index:0}};
  g.nodes[2].extras={eyeAtlas:{left:[[0,.7,70,40,20]],right:[[1,1,40,20,10]],cutoff:.5}};
  const binary=Buffer.concat([bin,uv,png,Buffer.alloc((4-png.length%4)%4)]);
  g.buffers[0].byteLength=binary.length;
  change(g);
  return fixture(g,binary);
}

export function movingAtlasFixture() {
  return {bytes:atlasFixture(undefined,true),take:{
    clip:{name:"Greeting",dur:1,fps:100,visemes:[],blinks:[.5]},
    keys:[0,1].map(time=>({time,weights:{},head:{nod:30*time,turn:-15*time,tilt:20*time}}))
  }};
}
