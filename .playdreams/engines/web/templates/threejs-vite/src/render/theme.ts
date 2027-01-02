// Visual tokens (colours only). Gameplay numbers live in tuning.ts; this file
// is the art layer, kept separate so a redressing pass never touches the sim.
// Scene/material colours are 0xRRGGBB ints (THREE.Color); HUD colours are CSS
// strings (the HUD is a DOM overlay).

export const THEME = {
  fontStack: "Segoe UI, Roboto, system-ui, sans-serif",

  // Scene
  background: 0x0b0e14,
  fog: 0x0b0e14,
  ground: 0x141a2b,
  gridLine: 0x2b3860,
  wall: 0x2f3d63,
  wallEmissive: 0x172142,

  // Lighting
  skyTop: 0x3a4a75,
  skyGround: 0x0a0d15,
  keyLight: 0xfff2df,

  // Entities
  player: 0x66ccff,
  playerEmissive: 0x1d6f9c,
  orb: 0xffd166,
  orbEmissive: 0xffab1f,
  hazard: 0xff5a5f,
  hazardEmissive: 0xd11f2a,

  // HUD (CSS)
  hudText: "#e6edf7",
  hudDim: "#7d8aa6",
  win: "#7cf29c",
  lose: "#ff8b8f",
} as const;
