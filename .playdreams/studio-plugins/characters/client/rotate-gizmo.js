// Blender-style rotation gizmo view: X/Y/Z rings (red, green, blue), a white view ring and a
// trackball sphere around the attached object. Drag a ring to rotate; Ctrl snaps 5 deg, Shift is
// x0.1, digits type an exact angle. Release, click or Enter commits; Esc or right-click cancels and
// restores the start quaternion exactly. begin() starts a rotation from the keyboard (Blender's R);
// X/Y/Z during a rotation constrain it (twice = local, a third time frees it). The gizmo follows its
// object on every render. Pointer moves allocate nothing.
import { RING_COLORS, VIEW_RING, axisAngleQuat, applyTyped, beginRotation, dragRotation, pickRing, ringAxis } from "./rotate-core.js";

const SEGMENTS = 96, SCREEN = 0.12; // ring radius as a fraction of the camera distance
export function createRotateGizmo({ THREE, camera, dom, target=null, onChange=()=>{}, onCommit=()=>{}, onCancel=()=>{} }) {
  const root = new THREE.Group(), rings = {};
  root.name = "RotateGizmo"; root.visible = false; root.renderOrder = 999;
  const circle = r => { const p = []; for (let i=0;i<SEGMENTS;i++) { const a=i/SEGMENTS*Math.PI*2; p.push(Math.cos(a)*r,Math.sin(a)*r,0); }
    const g = new THREE.BufferGeometry(); g.setAttribute("position",new THREE.Float32BufferAttribute(p,3)); return g; };
  const material = color => new THREE.LineBasicMaterial({ color, depthTest:false, transparent:true, opacity:.85 });
  const axes = new THREE.Group(); root.add(axes);
  for (const [ring,turn] of [["x",[0,Math.PI/2,0]],["y",[Math.PI/2,0,0]],["z",[0,0,0]]]) {
    rings[ring] = new THREE.LineLoop(circle(1),material(RING_COLORS[ring]));
    rings[ring].rotation.set(...turn); axes.add(rings[ring]);
  }
  rings.view = new THREE.LineLoop(circle(VIEW_RING),material(RING_COLORS.view)); root.add(rings.view);
  rings.trackball = new THREE.Mesh(new THREE.SphereGeometry(1,24,16),new THREE.MeshBasicMaterial({
    color:RING_COLORS.trackball, transparent:true, opacity:.06, depthTest:false, depthWrite:false }));
  root.add(rings.trackball);
  for (const o of Object.values(rings)) o.renderOrder = 999;
  // Reused every move.
  const ndc = new THREE.Vector2(), caster = new THREE.Raycaster(), v3 = new THREE.Vector3(), eye = new THREE.Vector3(), q4 = new THREE.Quaternion();
  const ray = { origin:[0,0,0], dir:[0,0,0] }, startRay = { origin:[0,0,0], dir:[0,0,0] };
  const gizmo = { center:[0,0,0], radius:1, viewDir:[0,0,-1], orientation:[0,0,0,1], space:"global" };
  const out = { axis:[0,0,0], angleDeg:0, quat:[0,0,0,1] }, local = [0,0,0,1];
  const params = { ring:null, start:startRay, current:ray, gizmo, space:"global", snapDeg:0, precise:false, out };
  let object = null, session = null, hover = null, typed = "", disposed = false, snap = 0, free = null, axisKey = null, presses = 0, seen = false;
  const win = dom.ownerDocument?.defaultView ?? globalThis;

  function place() {
    if (!object) return;
    object.updateWorldMatrix(true,false);
    object.getWorldPosition(v3); root.position.copy(v3); v3.toArray(gizmo.center);
    const dist = camera.isOrthographicCamera ? (camera.top-camera.bottom)/2/camera.zoom : v3.distanceTo(camera.getWorldPosition(eye));
    gizmo.radius = Math.max(dist*SCREEN,1e-4); root.scale.setScalar(gizmo.radius);
    if (!session) { object.getWorldQuaternion(q4); q4.toArray(gizmo.orientation); }
    axes.quaternion.fromArray(gizmo.space==="local" ? gizmo.orientation : [0,0,0,1]);
    camera.getWorldDirection(v3); v3.toArray(gizmo.viewDir);
    camera.getWorldQuaternion(rings.view.quaternion);
  }
  const baseUpdate = root.updateMatrixWorld;
  root.updateMatrixWorld = function (force) { place(); return baseUpdate.call(this,force); };
  function update() { if (object) root.updateMatrixWorld(true); }
  function rayFrom(e,r) {
    const box = dom.getBoundingClientRect();
    ndc.set((e.clientX-box.left)/box.width*2-1,-(e.clientY-box.top)/box.height*2+1);
    caster.setFromCamera(ndc,camera);
    caster.ray.origin.toArray(r.origin); caster.ray.direction.toArray(r.dir);
    return r;
  }
  function highlight(ring) {
    if (hover===ring) return;
    if (hover) rings[hover].material.opacity = hover==="trackball" ? .06 : .85;
    hover = ring;
    if (hover) rings[hover].material.opacity = hover==="trackball" ? .18 : 1;
  }
  function preview() {
    if (typed) { const t = applyTyped(params,typed); if (!t) return;
      if (params.ring==="trackball"||params.ring==="view") { out.axis[0]=-gizmo.viewDir[0]; out.axis[1]=-gizmo.viewDir[1]; out.axis[2]=-gizmo.viewDir[2]; }
      else ringAxis(params.ring,gizmo,params.space,out.axis);
      out.angleDeg = t.angleDeg; axisAngleQuat(out.axis,t.angleDeg,out.quat);
    } else dragRotation(params);
    session.apply(out.quat,local); object.quaternion.fromArray(local);
    onChange(object,out);
  }
  function end(commit) {
    if (!session) return;
    if (!commit) { session.cancel(local); object.quaternion.fromArray(local); }
    session = null; typed = ""; params.ring = null;
    win.removeEventListener("keydown",key,true);
    update();
    if (commit) onCommit(object,out); else onCancel(object);
  }
  function down(e) {
    if (!object || disposed) return;
    if (session) { e.preventDefault(); e.stopImmediatePropagation(); end(e.button===0); return; }
    if (e.button!==0) return;
    update();
    const ring = pickRing(rayFrom(e,startRay),gizmo);
    if (!ring) return;
    e.preventDefault(); e.stopImmediatePropagation();
    dom.setPointerCapture?.(e.pointerId);
    start(ring);
  }
  function move(e) {
    if (!object || disposed) return;
    seen = true;
    if (!session) { highlight(pickRing(rayFrom(e,ray),gizmo)); return; }
    e.stopImmediatePropagation();
    params.snapDeg = e.ctrlKey ? 5 : snap; params.precise = e.shiftKey;
    rayFrom(e,ray); preview();
  }
  function up(e) { if (session && e.button===0 && !typed && out.angleDeg!==0) { e.stopImmediatePropagation(); end(true); } }
  function key(e) {
    if (!session) return;
    if (e.key==="Escape") end(false);
    else if (e.key==="Enter") end(true);
    else if (/^[0-9.\-]$/.test(e.key)) typed += e.key;
    else if (e.key==="Backspace") typed = typed.slice(0,-1);
    else if (/^[xyz]$/i.test(e.key)) constrain(e.key.toLowerCase());
    else if (!/^( |Arrow\w+)$/.test(e.key)) return;
    // Space and the arrows would play or step the clip under the rotation.
    e.preventDefault(); e.stopImmediatePropagation();
    if (session) preview();
  }
  function constrain(ring) {
    presses = axisKey===ring ? presses+1 : 1; axisKey = ring;
    if (presses>2) { presses = 0; axisKey = null; params.ring = free; params.space = gizmo.space; }
    else { params.ring = ring; params.space = presses===2 ? "local" : "global"; }
    highlight(params.ring);
  }
  function start(ring) {
    const parent = object.parent;
    if (parent) parent.getWorldQuaternion(q4); else q4.identity();
    session = beginRotation(object.quaternion.toArray(),q4.toArray());
    params.ring = free = ring; params.space = gizmo.space; params.snapDeg = snap; params.precise = false;
    axisKey = null; presses = 0;
    ray.origin[0]=startRay.origin[0]; ray.origin[1]=startRay.origin[1]; ray.origin[2]=startRay.origin[2];
    ray.dir[0]=startRay.dir[0]; ray.dir[1]=startRay.dir[1]; ray.dir[2]=startRay.dir[2];
    out.angleDeg = 0;
    win.addEventListener("keydown",key,true);
  }
  const menu = e => { if (session) { e.preventDefault(); end(false); } };
  dom.addEventListener("pointerdown",down,true);
  dom.addEventListener("pointermove",move,true);
  dom.addEventListener("pointerup",up,true);
  dom.addEventListener("contextmenu",menu,true);

  const api = {
    object:root, update,
    get active() { return !!session; },
    get attached() { return !!object; },
    get snapDeg() { return snap; },
    set snapDeg(d) { snap = d>0 ? d : 0; },
    // Keyboard start (Blender's R): rotate about the view axis from the last pointer position.
    begin(ring="view") {
      if (!object || session || disposed) return false;
      update();
      if (!seen) { const box = dom.getBoundingClientRect(); rayFrom({ clientX:box.left+box.width*.75, clientY:box.top+box.height/2 },ray); }
      for (let i=0;i<3;i++) { startRay.origin[i]=ray.origin[i]; startRay.dir[i]=ray.dir[i]; }
      start(ring);
      return true;
    },
    get space() { return gizmo.space; },
    set space(s) { gizmo.space = s==="local" ? "local" : "global"; update(); },
    attach(obj) {
      if (session) end(false);
      object = obj; root.visible = !!obj;
      if (obj) { let top = obj; while (top.parent) top = top.parent; if (root.parent!==top && top!==obj) top.add(root); update(); }
      return api;
    },
    detach() { if (session) end(false); object = null; root.visible = false; highlight(null); root.parent?.remove(root); return api; },
    dispose() {
      api.detach(); disposed = true;
      dom.removeEventListener("pointerdown",down,true);
      dom.removeEventListener("pointermove",move,true);
      dom.removeEventListener("pointerup",up,true);
      dom.removeEventListener("contextmenu",menu,true);
      win.removeEventListener("keydown",key,true);
      root.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); });
    },
  };
  if (target) api.attach(target);
  return api;
}
