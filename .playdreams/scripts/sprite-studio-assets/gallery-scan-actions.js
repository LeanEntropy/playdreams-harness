// The Gallery's Rescan and Stop scanning buttons, split out of gallery.js. `reload` is the page's
// own reload (it redraws filters and the first page); the status note is #g-status.
import { apiFetch } from "./ss-common.js";

const status = () => document.getElementById("g-status");

export async function rescan(btn, reload) {
  btn.disabled = true;
  status().textContent = "scanning…";
  try {
    const r = await apiFetch("gallery/rescan", { method: "POST", body: {} });
    const n = r.superseded?.length ?? 0;
    status().textContent = r.background ? "scanning in the background" : `${r.added.length} added · ${n} superseded${r.complete ? "" : " · still scanning"}`;
    const kept = status().textContent;
    await reload();
    status().textContent = kept;
  } catch (e) {
    status().textContent = `rescan failed: ${e.message}`;
    btn.disabled = false;
  }
}

export async function stopScan(btn) {
  btn.hidden = true; // Stop scanning: halted until Rescan; the status poll keeps the note
  const r = await apiFetch("gallery/scan/stop", { method: "POST", body: {} }).catch((e) => ({ error: e.message }));
  status().textContent = r.error ? `stop failed: ${r.error}` : "Scan stopped · Rescan resumes it";
}
