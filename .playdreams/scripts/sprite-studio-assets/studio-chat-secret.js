// The chat's secret-shape guard, page side. The host refuses secret-shaped text once
// (SECRET_SHAPE, chat-routes.mjs: the one shape check, never a copy here); the page then keeps the
// draft in the composer, says where keys belong, and a second Send of the same text goes through
// with the key part removed. One guard for the chat and the image threads.
export const SECRET_WARNING =
  "This looks like a key or token. Put keys on the Keys page, never in the chat. Press Send again to send it with the key part removed.";
export const SECRET_SENT = "Sent with the key part removed.";

export function createSecretGate() {
  let acked = null;
  return {
    /** The POST body for `text`: marked secretOk when the artist already saw the warning for it. */
    body(text, body) {
      return text === acked ? { ...body, secretOk: true } : body;
    },
    /** true when the host refused `text` as secret-shaped (the draft goes back, the warning shows). */
    refused(e, text) {
      if (e?.code !== "SECRET_SHAPE") return false;
      acked = text;
      return true;
    },
    sent(text) {
      if (text === acked) acked = null;
    },
  };
}

export const secretGate = createSecretGate();
