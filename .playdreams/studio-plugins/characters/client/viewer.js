import { facePane } from "./face.js";
import { springPane } from "./spring.js";
import { heatmap,testPose } from "./rig.js";
import { socketEditor } from "./socket.js";
import { partsPane } from "./parts.js";
import { chainEditor } from "./chain.js";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { tint } from "./tint.js";
import { animationPane } from "./animation.js";
import { playback } from "./playback.js";
import { bakedHeadMotion,bakedMorphClip,headJoint,morphTake } from "./head-offset.js";

// Built-in fallback from the approved studio mock-up.
const presets = {
  studio: { sky: 0xdedcd6, ground: 0x8d8a84, hemi: 1.6, sun: 0xffffff, sunI: 2.2, dir: [2, 4, 3], bg: 0xcfcdc7, exp: 1.0 },
  predawn: { sky: 0x6f7fb0, ground: 0x2a2838, hemi: 1.1, sun: 0xb7c6ff, sunI: 0.6, dir: [-3, 1.2, -2], bg: 0x3a4466, exp: 1.25 },
  morning: { sky: 0xbcd6ee, ground: 0x6b6a58, hemi: 1.3, sun: 0xffe2b8, sunI: 2.4, dir: [3, 2.2, 2], bg: 0xa9c6df, exp: 1.0 },
  noon: { sky: 0xd5e6f5, ground: 0x77735f, hemi: 1.5, sun: 0xffffff, sunI: 3.0, dir: [0.6, 5, 0.8], bg: 0xbcd7ee, exp: 0.95 },
  golden: { sky: 0xf1c79a, ground: 0x6a4a3a, hemi: 1.2, sun: 0xffb36b, sunI: 3.0, dir: [-4, 1.4, 1.5], bg: 0xe9b27e, exp: 1.0 },
  blue: { sky: 0x6c84c4, ground: 0x2e2c45, hemi: 1.3, sun: 0x9fb2ff, sunI: 0.7, dir: [-2, 1.5, -3], bg: 0x4d5f95, exp: 1.2 },
  night: { sky: 0x28324f, ground: 0x0d0d16, hemi: 0.9, sun: 0xffa45a, sunI: 1.6, dir: [1.2, 0.5, 1.6], bg: 0x161b2c, exp: 1.3 },
};

function scaleCard() {
  // One half of a standing figure in metres, mirrored around its centre.
  const half = [[0,1.6],[.06,1.58],[.086,1.51],[.08,1.43],[.045,1.39],
    [.05,1.35],[.17,1.31],[.19,1.26],[.24,.85],[.22,.76],[.19,.8],
    [.15,1.03],[.125,1.13],[.105,1.02],[.15,.82],[.11,.43],[.09,.07],
    [.13,.03],[.13,0],[.04,0],[.036,.42],[0,.73]];
  const shape = new THREE.Shape([...half,...half.slice(1,-1).reverse().map(([x,y])=>[-x,y])]
    .map(([x,y])=>new THREE.Vector2(x,y)));
  return new THREE.Mesh(new THREE.ShapeGeometry(shape),new THREE.MeshBasicMaterial({
    color:0x384759,transparent:true,opacity:.55,side:THREE.DoubleSide
  }));
}

function dispose(root) {
  const resources = new Set();
  root.traverse(node => {
    if (!node.isMesh) return;
    resources.add(node.geometry);
    if (node.skeleton) resources.add(node.skeleton);
    for (const material of [node.material].flat()) {
      resources.add(material);
      for (const prop of Object.values(material)) if (prop?.isTexture) resources.add(prop);
    }
  });
  for (const resource of resources) {
    resource.dispose();
    if (resource.isTexture) resource.image?.close?.();
  }
}

export function createViewer(figure) {
  const renderer = new THREE.WebGLRenderer({antialias:true,alpha:true});
  const canvas = renderer.domElement;
  renderer.setPixelRatio(Math.min(devicePixelRatio,1.5));
  canvas.setAttribute("aria-label","3D preview");
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(32,1,0.01,100);
  const controls = new OrbitControls(camera,canvas);
  const key = new THREE.DirectionalLight();
  const hemi = new THREE.HemisphereLight();
  scene.add(hemi,key);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  let comparison, model, mixer, player, frame, last, skeleton, card, offset;
  function light(name) {
    const p = presets[name];
    key.color.setHex(p.sun);
    key.intensity = p.sunI;
    // The initial camera looks from -Z. Rotate the reference lighting accordingly.
    key.position.fromArray(p.dir).applyAxisAngle(new THREE.Vector3(0,1,0),Math.PI);
    hemi.color.setHex(p.sky);
    hemi.groundColor.setHex(p.ground);
    hemi.intensity = p.hemi;
    scene.background = new THREE.Color(p.bg);
    scene.fog = name === "studio" ? null : new THREE.Fog(p.bg,12,60);
    renderer.toneMappingExposure = p.exp;
    card.material.color.setHex(["night","blue","predawn"].includes(name) ? 0xffffff : 0x384759);
    draw();
  }
  function stopClock() {
    cancelAnimationFrame(frame);
    frame = last = undefined;
  }
  function tick(now) {
    frame = undefined;
    const elapsed = now - (last ?? now);
    last = now;
    player.tick(elapsed / 1000);
  }
  function draw() {
    if (!model || document.hidden) return;
    if (card.visible) {
      card.rotation.y = controls.getAzimuthalAngle();
      card.position.x = offset.x + Math.cos(card.rotation.y)*offset.z;
      card.position.z = offset.y - Math.sin(card.rotation.y)*offset.z;
    }
    if (!comparison) return renderer.render(scene,camera);
    const {copy,helper}=comparison;
    const {width,height}=canvas;
    const half=Math.floor((width-1)/2), ratio=renderer.getPixelRatio();
    const bones=skeleton.visible;
    camera.aspect=half/height;
    camera.updateProjectionMatrix();
    renderer.clear();
    renderer.setScissorTest(true);
    try {
      for (const right of [false,true]) {
        model.visible=!right;
        copy.visible=right;
        skeleton.visible=bones && !right;
        helper.visible=bones && right;
        const x=right?(width-half)/ratio:0;
        renderer.setViewport(x,0,half/ratio,height/ratio);
        renderer.setScissor(x,0,half/ratio,height/ratio);
        renderer.render(scene,camera);
      }
    } finally {
      model.visible=true;
      copy.visible=helper.visible=false;
      skeleton.visible=bones;
      renderer.setScissorTest(false);
      renderer.setViewport(0,0,width/ratio,height/ratio);
      camera.aspect=figure.clientWidth/figure.clientHeight;
      camera.updateProjectionMatrix();
    }
  }
  function split(enabled) {
    if (!enabled) {
      if (!comparison) return;
      const {copy,helper}=comparison;
      scene.remove(copy,helper);
      helper.dispose();
      copy.traverse(node=>node.skeleton?.dispose());
      comparison=null;
      return;
    }
    // Object3D.clone shares the source skin. Rebind it to the copied bones
    // while sharing immutable geometry and the current material settings.
    const copy=skinCopy();
    const helper=new THREE.SkeletonHelper(copy);
    helper.material.depthTest=false;
    helper.renderOrder=10;
    scene.add(copy,helper);
    comparison={copy,helper};
    return copy;
  }
  function skinCopy() {
    const copy=model.clone(), nodes=new Map();
    function pair(source,target) {
      nodes.set(source,target);
      source.children.forEach((child,i)=>pair(child,target.children[i]));
    }
    pair(model,copy);
    for (const [source,target] of nodes) if (source.isSkinnedMesh) {
      target.skeleton=source.skeleton.clone();
      target.skeleton.bones=source.skeleton.bones.map(b=>nodes.get(b));
    }
    return copy;
  }
  // Render synchronously into a square of the existing WebGL back buffer.
  // Keep the live transport, overlays and split view out of the sheet.
  function photos(root,render) {
    const stage=new THREE.Scene(),lens=camera.clone();
    stage.background=scene.background;
    stage.fog=scene.fog;
    stage.add(root,key.clone(),hemi.clone());
    lens.aspect=1;
    lens.updateProjectionMatrix();
    const side=Math.min(canvas.width,canvas.height,512),ratio=renderer.getPixelRatio();
    try {
      renderer.setViewport(0,0,side/ratio,side/ratio);
      render(tile=>{
        renderer.render(stage,lens);
        tile.getContext("2d").drawImage(canvas,0,canvas.height-side,side,side,0,0,tile.width,tile.height);
      });
    } finally {
      stage.remove(root);
      renderer.setViewport(0,0,canvas.width/ratio,canvas.height/ratio);
      draw();
    }
  }
  function fitScale() {
    const direction = camera.position.clone().sub(controls.target);
    const halfHeight = Math.tan(camera.fov*Math.PI/360);
    const widthDistance = (offset.z+.32)/(camera.aspect*halfHeight);
    const heightDistance = (Math.max(controls.target.y-card.position.y,card.position.y+1.6-controls.target.y)+.15)/halfHeight;
    direction.setLength(Math.max(direction.length(),widthDistance,heightDistance));
    camera.position.copy(controls.target).add(direction);
    controls.update();
  }
  function resize() {
    const w = figure.clientWidth, h = figure.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w,h,false);
    camera.aspect = w/h;
    camera.updateProjectionMatrix();
    if (card?.visible) fitScale();
    draw();
  }
  const observer = new ResizeObserver(resize);
  controls.addEventListener("change",draw);
  return {
    async open(bytes,signal,report,view) {
      const manager = new THREE.LoadingManager();
      manager.setURLModifier(url => {
        if (!url.startsWith("blob:")) throw new Error("External resource");
        return url;
      });
      const gltf = await new GLTFLoader(manager).parseAsync(bytes,"");
      if (signal.aborted) return dispose(gltf.scene);
      model = gltf.scene;
      const characterMesh = model.getObjectByProperty("isMesh",true);
      scene.add(model);
      model.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(model,true);
      const size = box.getSize(new THREE.Vector3());
      box.getCenter(controls.target);
      camera.position.copy(controls.target);
      if (size.z > size.y) {
        const distance = size.length()*2.05;
        camera.position.addScaledVector(new THREE.Vector3(0.82,0.22,0.53).normalize(),distance);
      } else camera.position.z -= Math.max(size.y,size.x)*2.15 + size.z/2;
      if (view) {
        camera.position.copy(view.eye);
        controls.target.copy(view.target);
      }
      skeleton = new THREE.SkeletonHelper(model);
      skeleton.visible = false;
      skeleton.renderOrder = 10;
      skeleton.material.depthTest = false;
      card = scaleCard();
      card.visible = false;
      card.position.y = box.min.y;
      offset = new THREE.Vector3(controls.target.x,controls.target.z,Math.hypot(size.x,size.z)/2+.34);
      scene.add(skeleton,card);
      light("studio");
      figure.prepend(canvas);
      controls.update();
      observer.observe(figure);
      resize();
      mixer = new THREE.AnimationMixer(model);
      let playing = false, motion;
      function schedule() {
        if (!playing || document.hidden || !figure.clientWidth || renderer.getContext().isContextLost()) {
          stopClock();
        } else if (frame === undefined) {
          frame = requestAnimationFrame(tick);
        }
      }
      const track=gltf.parser.json.extras?.headOffset;
      const clip=bakedMorphClip(track,gltf.animations);
      const driver=clip && bakedHeadMotion(track,morphTake(clip),headJoint(model),gltf.parser.associations);
      player = playback(mixer,gltf.animations,()=>{
        motion?.move();
        draw();
      },(time,duration,running) => {
        playing = running;
        report(time,duration,running);
        schedule();
      },driver && {clip,driver});
      function resume() { draw(); schedule(); }
      document.addEventListener("visibilitychange",resume,{signal});
      canvas.addEventListener("webglcontextlost",stopClock,{signal});
      canvas.addEventListener("webglcontextrestored",resume,{signal});
      const visibility = new ResizeObserver(schedule);
      visibility.observe(figure);
      signal.addEventListener("abort",() => visibility.disconnect(),{once:true});
      let original;
      return {face:(panel,library,label)=>facePane(THREE,{canvas,label,library,clips:gltf.animations,
          offset:gltf.parser.json.extras?.headOffset,associations:gltf.parser.associations,
          model,camera,controls,draw,box,size,signal},panel),
        animation:(...args)=>motion=animationPane(THREE,{model,offset:gltf.parser.json.extras?.headOffset,
          associations:gltf.parser.associations,clips:gltf.animations,scene,draw,signal,player,split,skinCopy,photos},...args),
        parts:(panel,api,params,bar)=>partsPane({panel,api,params,bar,signal,mesh:characterMesh,bytes,manager,dispose,
          renderer,canvas,camera,scene,controls,draw,player,clips:gltf.animations,atlas:()=>original}),
        chain:(root,api,params,bar,review,showBone)=>chainEditor({root,api,params,bar,review,showBone,signal,
          mesh:characterMesh,scene,camera,canvas,draw,controls}),
        restAxis({from,points}) {
          const bone=characterMesh.skeleton.bones.find(b=>b.name===from);
          if (!bone) return;
          const length=new THREE.Vector3().fromArray(points[0]).distanceTo(new THREE.Vector3().fromArray(points[1]));
          const axis=new THREE.ArrowHelper(new THREE.Vector3(0,1,0),new THREE.Vector3(),length,0xffcb36);
          for (const part of axis.children) {
            part.material.depthTest=false;
            part.material.transparent=true;
            part.renderOrder=16;
          }
          bone.add(axis);
          signal.addEventListener("abort",()=>{ axis.removeFromParent(); axis.dispose(); },{once:true});
          draw();
          return enabled=>{ axis.visible=enabled; draw(); };
        },
        springs:(...args)=>springPane(THREE,model,player,...args),
        testPose:(root,mode)=>testPose(THREE,{model,associations:gltf.parser.associations,
          draw,signal,camera,canvas,controls,scene},root,mode),
        heatmap:root=>heatmap(THREE,{model,draw,signal,camera,controls},root),
        height:size.y,clips:gltf.animations,player,light,
        async attach(socket,item) {
          const bone = characterMesh.skeleton?.bones.find(b=>b.name===socket.bone);
          if (!bone) throw Error("Missing hand");
          const bytes = Uint8Array.from(atob(item.glb),c=>c.charCodeAt(0));
          const {scene:prop} = await new GLTFLoader(manager).parseAsync(bytes.buffer,"");
          if (signal.aborted) return dispose(prop);
          const anchor = new THREE.Group();
          anchor.name = "socket_"+socket.name;
          anchor.position.fromArray(socket.pos);
          anchor.quaternion.fromArray(socket.quat);
          anchor.scale.fromArray(socket.scale);
          prop.position.fromArray(item.grip).negate();
          prop.traverse(n=>{ if (n.isMesh) n.material.wireframe = characterMesh.material.wireframe; });
          anchor.visible = false;
          anchor.add(prop);
          bone.add(anchor);
          return {
            toggle(enabled) { anchor.visible=enabled; draw(); },
            edit(...args) { socketEditor({THREE,camera,canvas,controls,scene,anchor,signal,draw,
              pause:()=>{ if (playing) player.toggle(); }},...args); }
          };
        },
        prepareTint(bits) {
          const map = characterMesh?.material.map;
          if (map?.image?.width !== 2048 || map.image.height !== 2048 || map.channel !== 0)
            throw Error("Unsupported atlas");
          const canvas = document.createElement("canvas");
          canvas.width = canvas.height = 2048;
          const ctx = canvas.getContext("2d",{willReadFrequently:true});
          ctx.drawImage(map.image,0,0);
          const source = ctx.getImageData(0,0,2048,2048).data;
          original=source;
          return hex => {
            ctx.putImageData(new ImageData(tint(source,bits,hex),2048),0,0);
            map.image.close?.();
            map.image = canvas;
            map.needsUpdate = true;
            draw();
          };
        },
        skeleton(enabled) { skeleton.visible = enabled; draw(); },
        wireframe(enabled) {
          model.traverse(node => {
            if (node.isMesh) for (const material of [node.material].flat()) material.wireframe = enabled;
          });
          draw();
        },
        scale(enabled) {
          card.visible = enabled;
          if (enabled) fitScale();
          draw();
        }
      };
    },
    clear() {
      stopClock();
      observer.disconnect();
      canvas.remove();
      if (!model) return;
      mixer?.stopAllAction();
      mixer?.uncacheRoot(model);
      mixer = player = null;
      split(false);
      scene.remove(model,skeleton,card);
      skeleton.dispose();
      dispose(card);
      skeleton = card = null;
      dispose(model);
      model = null;
      renderer.renderLists.dispose();
      figure.dataset.textures = renderer.info.memory.textures;
      figure.dataset.geometries = renderer.info.memory.geometries;
    },
  };
}
