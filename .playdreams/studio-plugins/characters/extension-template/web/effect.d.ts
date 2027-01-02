// Types for the effect beside this file, for a TypeScript game. Keep Values the same as the fields in
// extension.json.
import type { Camera, Object3D, Scene } from "three";

export interface Values {
  strength: number;
}

export interface Stage {
  root: Object3D;
  scene: Scene;
  camera: Camera;
  size: number;
  values: Values;
}

export interface Effect {
  set(values: Values): void;
  tick(seconds: number): void;
  dispose(): void;
  check(): { ok: boolean; text: string }[];
}

export function mount(stage: Stage): Effect;
