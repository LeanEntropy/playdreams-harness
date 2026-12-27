// The reduced-motion switch. The device setting decides until the player chooses in
// the game; that choice is remembered. Read it at the moment of an effect, never once
// at start: both can change while the game runs.

const KEY = "reduced-motion";

export function reducedMotion(): boolean {
  let saved: string | null = null;
  try {
    saved = window.localStorage.getItem(KEY);
  } catch {
    // Storage is blocked in some embedded pages; the device setting still counts.
  }
  return saved === null
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : saved === "1";
}

export function setReducedMotion(on: boolean): void {
  try {
    window.localStorage.setItem(KEY, on ? "1" : "0");
  } catch {
    // Not remembered without storage.
  }
}
