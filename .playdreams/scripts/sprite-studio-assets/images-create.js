// The Images page's Create panel (images.js docks it in the detail panel): the backends, the form,
// its live quote, and Generate. A paid Generate asks the host for approval and waits on the EXISTING
// card (studio-approval.js, in the docked chat); the chat re-announces each card as an `ss:approval`
// window event. A $0 run is the artist's own click (the page key is its approval).
import { createBodies, renderDetail } from "./images-view.js";
import { apiFetch, sessionToken, TOKEN_HEADER } from "./ss-common.js";
import { uiEvent } from "./studio-reducer.js";
import { studio } from "./studio-ui.js";

/**
 * Mount Create into `detail`. `active()` says whether the panel shows Create now; `open()` makes it
 * (the page's mode switch); `made(ids)` runs after a Generate stores images.
 */
export function mountCreate(detail, { active, open, made }) {
  let backends = [];
  let form = {};
  let quote = null;
  let status = "";
  let pending = null; // { requestId, body, key } while the approval card waits
  let pricing = null;

  const formEl = () => detail.querySelector("#im-create");
  const readForm = () => (formEl() ? Object.fromEntries(new FormData(formEl()).entries()) : {});
  const paint = () => {
    if (active()) detail.innerHTML = renderDetail({ backends, form, quote, status });
  };
  function say(text) {
    status = text;
    const el = detail.querySelector("#im-status");
    if (el) el.textContent = text;
  }

  function requote() {
    clearTimeout(pricing);
    pricing = setTimeout(async () => {
      const { estimate } = createBodies(form, backends);
      if (!estimate.backend) return;
      try {
        const q = await apiFetch("images/estimate", { method: "POST", body: estimate });
        quote = { usd: q.upperBoundUsd, count: q.count, model: q.model, fit: q.fit ?? null };
      } catch (e) {
        quote = null;
        status = `${e.code ?? "ERROR"}: ${e.message}`;
      }
      paint();
    }, 250);
  }

  async function postGenerate(body, key, extra = {}) {
    const res = await fetch("/api/art-studio/images/generate", {
      method: "POST",
      headers: { [TOKEN_HEADER]: sessionToken(), "Content-Type": "application/json", "Idempotency-Key": key, ...extra },
      body: JSON.stringify(body),
      cache: "no-store",
    });
    return res.json().catch(() => ({ ok: false, code: "BAD_JSON", error: `the studio answered ${res.status}` }));
  }

  function finished(out) {
    pending = null;
    if (!out.ok) return say(`${out.code ?? "ERROR"}: ${out.error ?? ""}`);
    const ids = out.imageIds ?? [];
    say(`${ids.length} image${ids.length === 1 ? "" : "s"} made`);
    made(ids);
  }

  async function generate() {
    const { generate: body } = createBodies(form, backends);
    const key = crypto.randomUUID().replace(/-/g, "");
    // Anything priced asks the host, whose card appears in the chat for the artist to approve.
    const free = quote && quote.usd === 0 && globalThis.SS_PAGE?.pageKey;
    say("asking the studio…");
    const out = await postGenerate(body, key, free ? { "x-pd-page-key": globalThis.SS_PAGE.pageKey } : {});
    if (out.code === "NEEDS_CONFIRMATION" && typeof out.requestId === "string") {
      pending = { requestId: out.requestId, body, key };
      studio.dispatch(uiEvent("studio_set_view", { chat: true }));
      return say("Approve the quote in the chat to start.");
    }
    finished(out);
  }

  window.addEventListener("ss:approval", async (e) => {
    const d = e.detail;
    if (!pending || d?.requestId !== pending.requestId) return;
    if (d.state === "approved") {
      say("approved: generating…");
      const { body, key, requestId } = pending;
      finished(await postGenerate(body, key, { "x-pd-approval": requestId }));
    } else if (d.state === "rejected" || d.state === "expired") {
      pending = null;
      say(`the request was ${d.state}`);
    }
  });

  detail.addEventListener("change", (e) => {
    if (!e.target.closest("#im-create")) return;
    form = readForm();
    if (e.target.name === "model") paint();
    requote();
  });
  detail.addEventListener("input", (e) => {
    if (e.target.closest("#im-create") && e.target.name !== "model") form = readForm();
  });
  detail.addEventListener("submit", (e) => {
    if (e.target.id !== "im-create") return;
    e.preventDefault();
    form = readForm();
    if (pending) return say("waiting on the approval card in the chat");
    generate().catch((err) => say(err.message));
  });

  return {
    readForm,
    /** Show Create, with `patch` merged into the form (Edit from this, New image, Start fresh). */
    show(patch = null) {
      if (patch) form = { ...form, ...patch };
      open();
      paint();
      requote();
    },
    /** Load the backends (the Model list); a failure is the panel's status line. */
    async init() {
      try {
        backends = (await apiFetch("images/backends")).backends ?? [];
      } catch (e) {
        status = `${e.code ?? "ERROR"}: ${e.message}`;
      }
    },
    /** The first paint when no image is selected: the form's own defaults become the form. */
    first() {
      paint();
      form = readForm();
      requote();
    },
  };
}
