// WebGLRenderer setup + a resize-in-render helper. Plain WebGLRenderer, not
// WebGPURenderer: WebGPU/TSL is deferred for this lane (see the deep-dive
// _threejs-engineering.md "WebGPU deferral"). Lifted/adapted from the
// LeanEntropy/threejs-phaser-game-skills fork (MIT).

import * as THREE from "three";
import { TUNING } from "../config/tuning";

export function createRenderer(canvas: HTMLCanvasElement): THREE.WebGLRenderer {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: false,
    powerPreference: "high-performance",
  });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  return renderer;
}

// Called every frame: resizes the drawing buffer only when the CSS size actually
// changed (cheap no-op otherwise), so the canvas always matches its container and
// stays crisp without a resize-event listener race. DPR is capped so a 3x phone
// never renders 9x the pixels and blows the fill-rate budget.
export function resizeRenderer(
  renderer: THREE.WebGLRenderer,
  camera: THREE.PerspectiveCamera,
  maxDpr = TUNING.render.maxDpr,
): boolean {
  const canvas = renderer.domElement;
  const width = Math.max(1, Math.floor(canvas.clientWidth));
  const height = Math.max(1, Math.floor(canvas.clientHeight));
  const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
  const bufferWidth = Math.floor(width * dpr);
  const bufferHeight = Math.floor(height * dpr);
  const needsResize = canvas.width !== bufferWidth || canvas.height !== bufferHeight;

  if (needsResize) {
    renderer.setPixelRatio(dpr);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  }

  return needsResize;
}
