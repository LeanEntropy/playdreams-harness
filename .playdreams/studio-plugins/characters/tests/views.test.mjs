import { test } from "node:test";
import assert from "node:assert/strict";
import { frameLoop } from "../client/frame-loop.js";
import { covered, outline } from "../client/framing.js";
import { skinnedBox } from "../client/skinned-box.js";
import { findFront, fitDistance, fitPoints, frontAngle, namedView, viewDirection, viewExtent } from "../client/views.js";

const PI = Math.PI, FRONTS = [0,PI,PI/2,-PI/2];
const close = (a,b,note)=>a.forEach((v,i)=>assert(Math.abs(v-b[i])<1e-9,(note ?? "")+" "+a+" is not "+b));
const joint = (name,parent,position)=>({name,parent,position});

test("the front comes from the toes, then the head, and is -Z when neither says",()=>{
  // The bundled fox has a Head joint and no feet. A biped's toes point -Z.
  const fox = [joint("Neck3","Neck2",[.07,1.9,1.5]),joint("Head","Neck3",[.074,2.123,2.005])];
  assert.equal(findFront(fox,[.03,1.34,-.09],2.69),PI);
  const biped = sign=>[joint("L_ToeBase","L_Foot",[-.166,.034,.122*-sign]),joint("L_Foot","L_Calf",[-.147,.122,0]),
    joint("R_ToeBase","R_Foot",[.16,.034,.122*-sign]),joint("R_Foot","R_Calf",[.147,.116,0]),joint("Head","Neck",[0,1.369,.05])];
  assert.equal(findFront(biped(1),[0,.8,0],1.6),0);
  assert.equal(findFront(biped(-1),[0,.8,0],1.6),PI,"toes decide before a leaning head");
  assert.equal(findFront([joint("Head","Neck",[.02,1.4,.1])],[0,.8,0],1.6),0,"a slight lean");
  assert.equal(findFront([],[0,.8,0],1.6),0);
  assert.equal(findFront([joint("Head","a",[0,1,2]),joint("x_head","b",[0,1,2])],[0,0,0],1),0,"two heads are no answer");
  assert.equal(frontAngle({head:[1,1,.2],centre:[0,0,0],height:1}),PI/2);
  assert.equal(frontAngle({head:[-1,1,.2],centre:[0,0,0],height:1}),-PI/2);
});

test("five views turn with the front, and left is the character's own left",()=>{
  const h = Math.SQRT1_2;
  const expected = {front:[0,0,-1],"three-quarter":[h,0,-h],left:[-1,0,0],right:[1,0,0],back:[0,0,1]};
  const turn = {0:v=>v,[PI]:([x,y,z])=>[-x,y,-z],[PI/2]:([x,y,z])=>[-z,y,x],[-PI/2]:([x,y,z])=>[z,y,-x]};
  for (const front of FRONTS) for (const [name,direction] of Object.entries(expected))
    close(viewDirection(name,front),turn[front](direction),name+" "+front);
});

test("a view contains the whole box in a wide and a tall stage",()=>{
  for (const size of [[1.12,2.69,5.59],[5,1,1],[.6,1.6,.4]]) for (const aspect of [2.4,1,.45])
    for (const angle of [0,PI/4,PI/2,-PI/2,PI]) for (const pitch of [0,.22]) {
      const distance = fitDistance({size,angle,pitch,fov:32,aspect}), tan = Math.tan(16*PI/180);
      const eye = [Math.sin(angle)*Math.cos(pitch),Math.sin(pitch),-Math.cos(angle)*Math.cos(pitch)];
      const right = [Math.cos(angle),0,Math.sin(angle)];
      const up = [-Math.sin(angle)*Math.sin(pitch),Math.cos(pitch),Math.cos(angle)*Math.sin(pitch)];
      const dot = (a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
      for (const x of [-1,1]) for (const y of [-1,1]) for (const z of [-1,1]) {
        const corner = [x*size[0]/2,y*size[1]/2,z*size[2]/2], depth = distance-dot(corner,eye);
        assert(depth>0 && Math.abs(dot(corner,right))<=depth*tan*aspect+1e-9 && Math.abs(dot(corner,up))<=depth*tan+1e-9,
          [size,aspect,angle,pitch].join(" "));
      }
    }
});

/** Where each point lands in the picture: -1 to 1 from edge to edge, with up positive. */
function seen({points,direction:[x,y,z],distance,lift,fov,aspect}) {
  const flat = Math.hypot(x,z), tan = Math.tan(fov*PI/360), at = [];
  for (let i=0; i<points.length; i+=3) {
    const [a,b,c] = [points[i],points[i+1]-lift,points[i+2]], depth = distance-(a*x+b*y+c*z);
    at.push([(a*z-c*x)/flat/depth/tan/aspect,(b*flat-(a*x+c*z)/flat*y)/depth/tan]);
  }
  return {side:Math.max(...at.map(p=>Math.abs(p[0]))),top:Math.max(...at.map(p=>p[1])),bottom:Math.min(...at.map(p=>p[1]))};
}
const corners = ([w,h,d],move=[0,0,0])=>[-1,1].flatMap(x=>[-1,1].flatMap(y=>[-1,1].flatMap(z=>
  [x*w/2+move[0],y*h/2+move[1],z*d/2+move[2]])));

test("a fitted view fills the free part of the stage, for every body shape and stage",()=>{
  for (const size of [[1.12,2.69,5.59],[5,1,1],[.6,1.6,.4]]) for (const aspect of [2.4,1,.45]) for (const angle of [0,PI/4,PI/2,PI])
    for (const pitch of [0,.22]) for (const [top,bottom] of [[0,0],[.05,.25],[.2,.25]]) {
      const direction = [Math.sin(angle)*Math.cos(pitch),Math.sin(pitch),-Math.cos(angle)*Math.cos(pitch)];
      const points = corners(size), shot = {direction,fov:32,aspect}, note = [size,aspect,angle,pitch,top,bottom].join(" ");
      const picture = seen({points,...shot,...fitPoints({rest:points,top,bottom,...shot})});
      assert(picture.side<=1 && picture.top<=1-2*top && picture.bottom>=2*bottom-1,"cropped or covered: "+note);
      assert(Math.max(picture.side,(picture.top-picture.bottom)/(2-2*top-2*bottom))>.9,"small: "+note);
    }
});

test("clips stay in the picture, and one that travels far does not make the model small",()=>{
  const rest = corners([1,1.6,.4]), shot = {direction:[0,0,-1],fov:32,aspect:1.8,bottom:.2};
  const still = fitPoints({rest,...shot}), jump = corners([1,1.6,.4],[0,.35,0]);
  assert(seen({points:jump,...shot,...still}).top>1,"this jump leaves the closest view");
  const moved = fitPoints({rest,moving:jump,...shot});
  assert(seen({points:jump,...shot,...moved}).top<=1);
  assert(moved.distance<still.distance*1.6);
  const far = fitPoints({rest,moving:corners([1,1.6,.4],[40,0,0]),...shot});
  assert(Math.abs(far.distance-still.distance*1.6)<1e-9);
});

test("the outline is the model at rest, plus where its clips take its outermost points",()=>{
  class Point { set(...v) { [this.x,this.y,this.z] = v; return this; } applyMatrix4() { return this; }
    sub(o) { return this.set(this.x-o.x,this.y-o.y,this.z-o.z); } }
  let shift = 0, stopped = 0, cleared = 0;
  const action = {play:()=>action,stop() { shift = 0; stopped++; }}, clips = [{duration:2},{duration:0}];
  class Mixer { clipAction() { return action; } update() { shift = action.time; } uncacheRoot() { cleared++; } }
  const at = [[0,0,0],[4,0,0],[1,0,0]];
  const mesh = {isMesh:true,geometry:{attributes:{position:{count:3}}},getVertexPosition:(i,p)=>p.set(at[i][0],at[i][1]+shift,at[i][2])};
  const model = {traverse(run) { run({}); run(mesh); },updateMatrixWorld() {}}, T = {Vector3:Point,AnimationMixer:Mixer};
  const {rest,moving} = outline(T,{model,clips,middle:{x:2,y:0,z:0}});
  assert.deepEqual(rest,[-2,0,0,2,0,0,-1,0,0]);
  const heights = moving.filter((_,i)=>i%3===1);
  assert.deepEqual([Math.min(...heights),Math.max(...heights)],[0,1.75],"eight moments of the clip that has a length");
  assert.deepEqual([stopped,cleared,shift],[1,1,0],"the model is back at rest");
  const box = {min:{x:0,y:0,z:0},max:{x:2,y:2,z:2}}, empty = {traverse() {}};
  assert.equal(outline(T,{model:empty,clips,box,middle:{x:1,y:1,z:1}}).rest.length,24,"without a mesh, the box");
});

test("the free part of the stage ends above the camera buttons",()=>{
  const foot = heights=>({querySelectorAll:()=>heights.map(offsetHeight=>({offsetHeight}))});
  assert.deepEqual(covered({clientWidth:600},foot([30,30])),{top:14,bottom:88});
  assert.deepEqual(covered({clientWidth:390},foot([0,30])),{top:48,bottom:52},"a hidden row takes no room");
});

test("the studio light stays in front of the character, whichever way it faces",()=>{
  const [x,,z] = [2,4,3];
  for (const front of FRONTS) {
    const turn = PI-front, camera = viewDirection("front",front);
    const light = [x*Math.cos(turn)+z*Math.sin(turn),0,-x*Math.sin(turn)+z*Math.cos(turn)];
    assert(Math.abs(light[0]*camera[0]+light[2]*camera[2]-3)<1e-9,"front "+front);
  }
});

test("Face frames a wide and a deep head from every front",()=>{
  for (const size of [[3,1,1],[1,1,3]]) for (const angle of [0,PI/4,PI/2]) {
    const plain = viewExtent(size,angle);
    for (const front of [PI,PI/2,-PI/2]) {
      // A head that faces X is the same head with its width and depth swapped in the world.
      const world = Math.abs(front)===PI/2 ? [size[2],size[1],size[0]] : size;
      const {width,depth} = viewExtent(world,angle+front);
      close([width,depth],[plain.width,plain.depth],"front "+front);
      assert(width>0 && depth>0);
    }
  }
});

function loop(playing) {
  const log = {turns:0,draws:0}, waiting = [];
  let state = playing, spun = [];
  const frames = frameLoop({request:run=>waiting.push(run),cancel() { waiting.length = 0; },ready:()=>true,
    draw() { frames.drawn(); log.draws++; },turn:()=>{ log.turns++; return log.stop!==log.turns; },onSpin:on=>spun.push(on)});
  frames.follow({tick() { if (state) { frames.drawn(); log.draws++; frames.playing(true); } }});
  return {frames,log,spun,run(count) { for (let i=0; i<count && waiting.length; i++) waiting.shift()(i*16); return waiting.length; },
    stop() { state = false; frames.playing(false); }};
}

test("spin turns with no clip or a paused one, and draws once per frame",()=>{
  const idle = loop(false);
  idle.frames.spin(true);
  assert.equal(idle.run(20),1);
  assert.deepEqual(idle.log,{turns:20,draws:20});
  idle.frames.spin(false);
  assert.equal(idle.run(5),0,"and rests when it is off");
  assert.deepEqual(idle.spun,[true,false]);
});

test("spin and playback share a frame, and spin goes on after the clip ends",()=>{
  const both = loop(true);
  both.frames.playing(true);
  both.frames.spin(true);
  both.run(10);
  assert.deepEqual(both.log,{turns:10,draws:10});
  both.stop();
  both.run(10);
  assert.deepEqual(both.log,{turns:20,draws:20});
  both.log.stop = 21; // a tool took the pointer
  both.run(5);
  assert.equal(both.log.turns,21);
  assert.deepEqual(both.spun,[true,false]);
});

test("a camera knows the named view it stands in, at any distance, until it is turned",()=>{
  for (const front of FRONTS) for (const name of ["front","three-quarter","left","right","back"]) {
    const [x,y,z] = viewDirection(name,front).map(v=>v*7.3);
    assert.equal(namedView([x,y,z],front),name);
    const turn = PI/180*.4, [c,s] = [Math.cos(turn),Math.sin(turn)];
    assert.equal(namedView([x*c-z*s,y,x*s+z*c],front),undefined,"a drag of a pixel");
    assert.equal(namedView([x,.1,z],front),undefined);
  }
});

test("the head is every vertex that moves mostly with its joint or one below",()=>{
  class Box { points=[]; expandByPoint({x}) { this.points.push(x); } }
  class Point { applyMatrix4() { return this; } }
  const head = {traverse(run) { run(head); run(ear); }}, ear = {}, neck = {};
  const attribute = rows=>({count:rows.length,getComponent:(i,k)=>rows[i][k]});
  const vertices = [...Array(4).fill([[0,2,0,0],[.6,.4,0,0]]),...Array(4).fill([[1,2,0,0],[.5,.5,0,0]]),[[2,0,0,0],[.7,.3,0,0]]];
  const mesh = {isSkinnedMesh:true,skeleton:{bones:[head,ear,neck]},getVertexPosition(i,p) { p.x = i; return p; },
    geometry:{attributes:{position:{count:9},skinIndex:attribute(vertices.map(v=>v[0])),skinWeight:attribute(vertices.map(v=>v[1]))}}};
  const box = ()=>skinnedBox({Box3:Box,Vector3:Point},{traverse(run) { run({}); run(mesh); }},head);
  assert.deepEqual(box().points,[0,1,2,3,4,5,6,7]);
  mesh.geometry.attributes.position.count = 5;
  assert.equal(box(),null,"too few to go by");
});
