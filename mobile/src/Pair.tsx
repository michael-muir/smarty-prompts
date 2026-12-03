// The phone's first screen (issue 176): pair with a gateway by scanning the code another device shows, or by typing
// its address and the code. Pasting an invite link instead joins that gateway's team (#286).
import { type FormEvent, useState } from "react";
import { parseInviteLink } from "../../packages/contracts/src/invite.ts";
import { checkGateway, parseDeepLink } from "./links.ts";

export function Pair({
  scan,
  onPair,
  onJoin,
}: {
  /** The camera's reading, or undefined when cancelled or there's no camera. */
  scan?: () => Promise<string | undefined>;
  onPair(gateway: string, code: string): Promise<void>;
  /** A new account on the team the invite is for. */
  onJoin(gateway: string, token: string, name: string, password: string): Promise<void>;
}) {
  const [address, setAddress] = useState("");
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const invite = parseInviteLink(address);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    try {
      await work();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  const pair = async (gateway: string, pairCode: string) => {
    const checked = checkGateway(gateway);
    if (!checked.ok) return setError(checked.reason);
    if (!pairCode.trim()) return setError("Enter the code from your other device.");
    await run(() => onPair(checked.url, pairCode.trim()));
  };

  const join = async () => {
    if (!invite) return;
    const checked = checkGateway(invite.url);
    if (!checked.ok) return setError(checked.reason);
    if (!name.trim() || !password) return setError("Choose a name and a password.");
    await run(() => onJoin(checked.url, invite.token, name.trim(), password));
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
    if (invite) void join();
    else void pair(address, code);
  };

  return (
    <main className="onboarding" aria-labelledby="onboarding-title">
      <div className="onboarding-step">
        <form className="onboarding-form" onSubmit={submit} noValidate>
          <h1 id="onboarding-title" className="onboarding-title">
            {invite ? "Join the team" : "Pair with your bots"}
          </h1>
          <p className="onboarding-lead">
            {invite
              ? "You were invited. Choose the name and password you'll sign in with."
              : "On a computer that uses SmartyPrompts, open Settings and choose Pair a device. Scan the code it shows, or paste an invite link."}
          </p>
          {scan && !invite && (
            <div className="onboarding-actions">
              <button type="button" className="button primary" disabled={busy} onClick={() => void fromCamera()}>
                Scan a code
              </button>
            </div>
          )}
          <div className="onboarding-fields">
            <label className="onboarding-field">
              <span className="onboarding-label">Server address or invite link</span>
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
            {invite ? (
              <>
                <label className="onboarding-field">
                  <span className="onboarding-label">Name</span>
                  <input
                    className="onboarding-input"
                    value={name}
                    autoComplete="username"
                    autoCapitalize="words"
                    spellCheck={false}
                    maxLength={60}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
                <label className="onboarding-field">
                  <span className="onboarding-label">Password</span>
                  <input
                    className="onboarding-input"
                    type="password"
                    value={password}
                    autoComplete="new-password"
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </label>
              </>
            ) : (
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
            )}
          </div>
          <p className="onboarding-note" data-tone="error" role="alert">
            {error}
          </p>
          <div className="onboarding-actions">
            <button type="submit" className={invite ? "button primary" : "button secondary"} disabled={busy}>
              {invite ? (busy ? "Joining…" : "Join") : busy ? "Pairing…" : "Pair"}
            </button>
          </div>
        </form>
      </div>
    </main>
  );
}
