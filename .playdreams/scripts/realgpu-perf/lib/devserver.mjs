// Opt-in for runs against a Vite DEV server (config "freezeDevServer": true): serve a stub in place of
// /@vite/client so a parallel agent saving a source file cannot HMR-reload the page mid-measurement.
// CSS injection keeps working. A dev-server run is labelled "dev build"; gate numbers belong to a production build.
export const VITE_CLIENT_STUB = `
const sheets = new Map();
export function createHotContext() {
  return { data: {}, accept() {}, acceptExports() {}, dispose() {}, prune() {}, decline() {}, invalidate() {}, on() {}, off() {}, send() {} };
}
export function updateStyle(id, css) {
  let s = sheets.get(id);
  if (!s) { s = document.createElement("style"); s.setAttribute("type", "text/css"); s.setAttribute("data-vite-dev-id", id); document.head.appendChild(s); sheets.set(id, s); }
  s.textContent = css;
}
export function removeStyle(id) { const s = sheets.get(id); if (s) { s.remove(); sheets.delete(id); } }
export function injectQuery(url) { return url; }
export class ErrorOverlay extends HTMLElement {}
`;

/** Route the Vite client to the stub. Returns a label for the result file. */
export async function freezeViteClient(page) {
  await page.route(/\/@vite\/client(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: "application/javascript", body: VITE_CLIENT_STUB }),
  );
  return "dev build (Vite HMR client stubbed)";
}
