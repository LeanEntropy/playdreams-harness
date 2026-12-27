// Approval cards (plan contract "Paid approval"). The host pushes an `approval` event for every paid
// request a terminal session makes; this module shows its quote (cost, model, count) with Approve and
// Reject, and posts the decision to /api/approve/<requestId> with the page key, which only this page
// and the host worker hold. It also holds the per-session auto-approve cap (a page-key route that
// names its target session; default 0, off). An
// approval is NOT an action-registry entry and never an MCP tool, so no button here carries a
// data-action attribute. Every string is set with textContent.
const CAP_ROUTE = "/api/approvals/cap";
const pageKey = () => globalThis.SS_PAGE?.pageKey ?? null;
const usd = (n) => (Number.isFinite(n) ? `$${n.toFixed(2)}` : "$?");

// A character publish plan (characters/server/publish.mjs): what lands in the game, and where.
const EXTRAS = [
  ["sockets", "socket"],
  ["loadouts", "loadout"],
  ["items", "item"],
  ["springs", "spring"],
  ["faceClips", "face clip"],
];
function publishLines(p) {
  const inc = p.includes && typeof p.includes === "object" ? p.includes : {};
  const extras = EXTRAS.flatMap(([k, noun]) =>
    Number.isInteger(inc[k]) && inc[k] > 0 ? [`${inc[k]} ${noun}${inc[k] === 1 ? "" : "s"}`] : [],
  );
  if (inc.eyeAtlas === true) extras.push("eye atlas");
  const looks = Array.isArray(inc.extensions) ? inc.extensions : [];
  if (looks.length) extras.push("Game look settings");
  return [
    `character ${String(p.id)} · revision ${String(p.rev)}`,
    `to ${String(p.destination)} (${String(p.profile)})`,
    extras.length ? `includes ${extras.join(" · ")}` : "no extras: the model only",
    // The values of the game's own effects, in the words Export shows beside its button.
    ...(looks.length ? ["Game look settings that go into the game:", ...looks.map(String)] : []),
  ];
}

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

/**
 * approvalCards({ log, settings, post, get, say, onAdd }) → { show(data), load() }. Cards join the
 * conversation (`log`) where they arrive; the cap control lives in the chat settings menu
 * (`settings`). `post(path, body, extra)` and `get(path, extra)` are the chat panel's fetch helpers
 * (token and generation headers included); `say(text)` reports an error under the conversation;
 * `onCaps(caps)` hands the current caps to the chat's status row.
 */
export function approvalCards({ log, settings, post, get, say, onAdd = () => {}, onCaps = () => {} }) {
  const box = {
    append(n) {
      n.classList.add("sc-row", "sc-row-system");
      n.setAttribute("aria-live", "assertive");
      log.append(n);
      onAdd(n);
    },
  };
  const cards = new Map();
  const keyed = () => ({ "x-pd-page-key": pageKey() });

  function quoteText(d) {
    if (d.kind === "destructive") return `${d.name ?? "request"}: confirm (no cost)`;
    // A budget request (budget-routes.mjs): an agent asks for a looser spend limit; Approve applies it.
    if (d.kind === "budget") {
      const b = d.budget ?? {};
      return `budget raise: ${b.change ?? "?"} · asked by ${b.requester ?? "?"} · ${b.reason ?? ""}`;
    }
    const q = d.quote ?? {};
    const parts = [usd(q.usd), q.model, Number.isInteger(q.count) ? `${q.count}×` : null];
    return `${d.name ?? "paid request"}: ${parts.filter(Boolean).join(" · ")}`;
  }

  function show(d) {
    if (!d || typeof d !== "object") return;
    if (d.state === "auto") {
      box.append(el("div", "sc-approval sc-approval-auto", `auto-approved ${quoteText(d)}`));
      return;
    }
    if (typeof d.requestId !== "string") return;
    let card = cards.get(d.requestId);
    if (d.state !== "pending") {
      if (card) {
        // The decided card stays in the conversation as a one-line record.
        card.replaceChildren(el("span", null, `${d.state}: ${quoteText(d)}`));
        card.classList.add("sc-approval-done");
        cards.delete(d.requestId);
      }
      return;
    }
    if (card) return;
    card = el("div", "sc-approval");
    card.append(el("div", "sc-approval-quote", quoteText(d)));
    // A pinned request shows the stored plan it approves (prompt, refs), not its arguments.
    const p = d.plan;
    if (p && typeof p.prompt === "string")
      card.append(el("div", "sc-hint", `${p.prompt.slice(0, 240)} · ${p.refs?.length ?? 0} ref(s)`));
    else if (p?.action === "char_publish") for (const line of publishLines(p)) card.append(el("div", "sc-hint", line));
    if (!pageKey()) {
      card.append(el("div", "sc-hint", "open the studio from the terminal (studio_open) to approve"));
    } else {
      for (const [label, decision] of [
        ["Approve", "approve"],
        [d.kind === "budget" ? "Decline" : "Reject", "reject"],
      ]) {
        const b = el("button", `btn sc-${decision}`, label);
        b.type = "button";
        b.addEventListener("click", async () => {
          for (const x of card.querySelectorAll("button")) x.disabled = true;
          try {
            await post(`/api/approve/${encodeURIComponent(d.requestId)}`, { decision }, keyed());
          } catch (e) {
            say(e.message);
            for (const x of card.querySelectorAll("button")) x.disabled = false;
          }
        });
        card.append(b);
      }
    }
    cards.set(d.requestId, card);
    box.append(card);
  }

  // One cap per terminal session (link): pick the session, then its limit. Default 0 (off).
  function capControl(initial, links) {
    let caps = initial;
    onCaps(caps);
    const row = el("form", "sc-cap");
    if (!links.length) {
      row.append(el("span", "sc-hint", "No terminal session connected."));
      return settings.append(row);
    }
    const capOf = (id) => caps.find((c) => c.linkId === id) ?? { usd: 0, spentUsd: 0 };
    const pick = el("select", "sc-cap-link");
    pick.id = "sc-cap-link";
    for (const l of links) {
      const label = [l.linkId, l.client ?? "?", l.branch ?? "", l.startedAt ?? ""].join(" · ");
      const o = el("option", null, label);
      o.value = l.linkId;
      o.title = label;
      pick.append(o);
    }
    const input = el("input", "sc-cap-input");
    input.id = "sc-cap-input";
    input.type = "number";
    input.min = "0";
    input.max = "100";
    input.step = "0.01";
    const spent = el("span", "sc-hint");
    const sync = () => {
      pick.title = pick.selectedOptions[0]?.textContent ?? "";
      const c = capOf(pick.value);
      input.value = String(c.usd ?? 0);
      spent.textContent = `used ${usd(c.spentUsd ?? 0)} by this session`;
    };
    pick.addEventListener("change", sync);
    // Label above a full-width select, then the amount line. The option text (link id, client,
    // branch, start time) is long: it must ellipsize inside the panel, never widen the row.
    const linkLabel = el("label", "sc-sub", "Auto-approve for session");
    linkLabel.htmlFor = pick.id;
    const amountLabel = el("label", null, "up to $");
    amountLabel.htmlFor = input.id;
    const set = el("button", "btn sc-cap-set", "Set");
    set.type = "submit";
    const amount = el("div", "sc-cap-amount");
    amount.append(amountLabel, input, set, spent);
    row.append(linkLabel, pick, amount);
    sync();
    row.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      try {
        const r = await post(CAP_ROUTE, { linkId: pick.value, usd: Number(input.value) }, keyed());
        caps = [...caps.filter((c) => c.linkId !== r.cap.linkId), r.cap];
        onCaps(caps);
        sync();
      } catch (e) {
        say(e.message);
      }
    });
    settings.append(row);
  }

  async function load() {
    if (!pageKey()) {
      settings.append(el("p", "sc-hint", "Open the studio from the terminal (studio_open) to set it."));
      return;
    }
    try {
      const r = await get(CAP_ROUTE, keyed());
      capControl(Array.isArray(r.caps) ? r.caps : [], Array.isArray(r.links) ? r.links : []);
      for (const d of r.pending ?? []) show(d);
    } catch {}
  }

  return { show, load };
}
