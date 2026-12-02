// The phone's first screen (issue 176): pair with a gateway by scanning the code another device shows, or by typing
// its address and the code.
import { type FormEvent, useState } from "react";
import { checkGateway, parseDeepLink } from "./links.ts";

export function Pair({
  scan,
  onPair,
}: {
  /** The camera's reading, or undefined when cancelled or there's no camera. */
  scan?: () => Promise<string | undefined>;
  onPair(gateway: string, code: string): Promise<void>;
}) {
  const [address, setAddress] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const pair = async (gateway: string, pairCode: string) => {
    const checked = checkGateway(gateway);
    if (!checked.ok) return setError(checked.reason);
    if (!pairCode.trim()) return setError("Enter the code from your other device.");
    setBusy(true);
    setError(undefined);
    try {
      await onPair(checked.url, pairCode.trim());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  const fromCamera = async () => {
    if (!scan) return;
    setError(undefined);
    try {
      const read = await scan();
      if (!read) return;
      const link = parseDeepLink(read);
      if (link?.kind !== "pair") return setError("That isn't a SmartyPrompts pairing code.");
      await pair(link.gateway, link.code);
    } catch (err) {
      setError(`The camera couldn't read it: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void pair(address, code);
  };

  return (
    <main className="onboarding" aria-labelledby="onboarding-title">
      <div className="onboarding-step">
        <form className="onboarding-form" onSubmit={submit} noValidate>
          <h1 id="onboarding-title" className="onboarding-title">
            Pair with your bots
          </h1>
          <p className="onboarding-lead">
            On a computer that uses SmartyPrompts, open Settings and choose Pair a device. Scan the code it shows.
          </p>
          {scan && (
            <div className="onboarding-actions">
              <button type="button" className="button primary" disabled={busy} onClick={() => void fromCamera()}>
                Scan a code
              </button>
            </div>
          )}
          <div className="onboarding-fields">
            <label className="onboarding-field">
              <span className="onboarding-label">Server address</span>
              <input
                className="onboarding-input"
                value={address}
                inputMode="url"
                autoCapitalize="off"
                spellCheck={false}
                placeholder="https://bots.example.com"
                onChange={(e) => setAddress(e.target.value)}
              />
            </label>
            <label className="onboarding-field">
              <span className="onboarding-label">Code</span>
              <input
                className="onboarding-input"
                value={code}
                autoCapitalize="characters"
                spellCheck={false}
                onChange={(e) => setCode(e.target.value)}
              />
            </label>
          </div>
          <p className="onboarding-note" data-tone="error" role="alert">
            {error}
          </p>
          <div className="onboarding-actions">
            <button type="submit" className="button secondary" disabled={busy}>
              {busy ? "Pairing…" : "Pair"}
            </button>
          </div>
        </form>
      </div>
    </main>
  );
}
