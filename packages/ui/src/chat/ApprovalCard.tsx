// The approval card: the bot asks before a tool acts, the user allows it or denies it with an optional reason.
// Laid out like the reference's choice cards (prompt, then lettered choices).
import { type FormEvent, type KeyboardEvent, useRef, useState } from "react";
import type { EntryBody } from "../../../contracts/src/index.ts";
import { orphanHint } from "./rows.ts";

type Approval = Extract<EntryBody, { kind: "approval" }>;

export function ApprovalCard({
  body,
  answer,
  prompt,
  always,
  detail,
  prose = false,
}: {
  body: Approval;
  /** Sends the decision; rejects when the gateway refuses it. `remember`: the "Always allow" choice. */
  answer(allow: boolean, reason?: string, remember?: boolean): Promise<unknown>;
  /** The question, when it isn't "Allow <tool>?" (cards about the user's computer, issue 31). */
  prompt?: string;
  /** Offers "Always allow" with this label, between Allow and Deny. */
  always?: string;
  /** What's shown under the question, in place of the summary. */
  detail?: string;
  /** The detail is words (what a routine will do, issue 33), not a command or a path: no code font. */
  prose?: boolean;
}) {
  const [denying, setDenying] = useState(false);
  const [reason, setReason] = useState("");
  const [sending, setSending] = useState(false);
  const denyButton = useRef<HTMLButtonElement>(null);

  const send = async (allow: boolean, why?: string, remember?: boolean) => {
    if (sending) return;
    setSending(true);
    try {
      await answer(allow, why, remember);
    } catch {
      // The caller shows the error. The card stays as it was, so the user can try again.
    } finally {
      setSending(false);
    }
  };

  const cancelDeny = () => {
    if (sending) return; // the denial is on its way; keep the reason until it's answered
    setDenying(false);
    setReason("");
    // Put focus back where the user started, not on the page.
    requestAnimationFrame(() => denyButton.current?.focus());
  };

  const submitDeny = (e: FormEvent) => {
    e.preventDefault();
    void send(false, reason.trim() || undefined);
  };

  const onReasonKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      cancelDeny();
    }
  };

  return (
    <section className="card" aria-label={`Permission request: ${body.tool}`}>
      <p className="card-prompt">{prompt ?? `Allow ${body.tool}?`}</p>
      {orphanHint(body) && <p className="card-hint">{orphanHint(body)}</p>}
      {(detail ?? body.summary) && (
        <p className="card-detail">
          {prose ? (
            <span className="card-prose">{detail ?? body.summary}</span>
          ) : (
            <code className="card-code">{detail ?? body.summary}</code>
          )}
        </p>
      )}
      {body.state !== "pending" ? (
        <p className="card-result" data-state={body.state}>
          {resultText(body)}
        </p>
      ) : denying ? (
        <form className="deny-form" onSubmit={submitDeny}>
          <input
            className="deny-reason"
            aria-label="Reason for denying (optional)"
            placeholder="Tell the bot why (optional)"
            value={reason}
            // biome-ignore lint/a11y/noAutofocus: the user just chose Deny; the reason field is the next step.
            autoFocus
            maxLength={500}
            onChange={(e) => setReason(e.target.value)}
            onKeyDown={onReasonKey}
          />
          <button type="submit" className="button primary" disabled={sending}>
            Deny
          </button>
          <button type="button" className="button secondary" disabled={sending} onClick={cancelDeny}>
            Cancel
          </button>
        </form>
      ) : (
        <div className="choices">
          <button type="button" className="choice" disabled={sending} onClick={() => void send(true)}>
            <span className="key-cap" aria-hidden="true">
              A
            </span>
            {always ? "Allow once" : "Allow"}
          </button>
          {always && (
            <button
              type="button"
              className="choice"
              disabled={sending}
              onClick={() => void send(true, undefined, true)}
            >
              <span className="key-cap" aria-hidden="true">
                B
              </span>
              {always}
            </button>
          )}
          <button type="button" className="choice" ref={denyButton} disabled={sending} onClick={() => setDenying(true)}>
            <span className="key-cap" aria-hidden="true">
              {always ? "C" : "B"}
            </span>
            Deny
          </button>
        </div>
      )}
    </section>
  );
}

function resultText(body: Approval): string {
  switch (body.state) {
    case "approved":
      return "Allowed";
    case "denied":
      return body.reason ? `Denied: ${body.reason}` : "Denied";
    case "expired":
      return "Expired";
    case "pending":
      return "Waiting";
  }
}
