// Joining a team from an invite link (#286): the person picks their name and password; the gateway answers with the
// session cookie, and the link's token leaves the address bar.
import { type FormEvent, useEffect, useState } from "react";

const post = (path: string, body: unknown) =>
  fetch(`/api/v1${path}`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json", "x-smartyprompts": "1" },
    body: JSON.stringify(body),
  });

export function JoinTeam({ token, onJoined }: { token: string; onJoined(): void }) {
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [open, setOpen] = useState<boolean>();

  useEffect(() => {
    post("/auth/invite", { token })
      .then(async (res) => setOpen(res.ok && ((await res.json()) as { open?: boolean }).open === true))
      .catch((err: unknown) => {
        console.warn("Couldn't check the invite link:", err);
        setOpen(true); // the join itself will say what's wrong
      });
  }, [token]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!name.trim() || !password) return setError("Choose a name and a password.");
    setBusy(true);
    setError(undefined);
    try {
      const res = await post("/auth/join", { token, name: name.trim(), password });
      if (res.ok) return onJoined();
      const body: unknown = await res.json().catch(() => undefined);
      const said = typeof body === "object" && body !== null && "error" in body ? String(body.error) : "";
      setError(said || `The server said ${res.status}.`);
    } catch (err) {
      setError(`Couldn't reach the server. (${err instanceof Error ? err.message : String(err)})`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="onboarding" aria-labelledby="onboarding-title">
      <div className="onboarding-step">
        <form className="onboarding-form" onSubmit={(e) => void submit(e)} noValidate>
          <h1 id="onboarding-title" className="onboarding-title">
            Join the team
          </h1>
          {open === false ? (
            <p className="onboarding-lead" role="alert">
              This invite link doesn't work any more. Ask whoever sent it for a new one.
            </p>
          ) : (
            <>
              <p className="onboarding-lead">Choose the name and password you'll sign in with.</p>
              <div className="onboarding-fields">
                <label className="onboarding-field">
                  <span className="onboarding-label">Name</span>
                  <input
                    className="onboarding-input"
                    value={name}
                    autoComplete="username"
                    spellCheck={false}
                    maxLength={60}
                    // biome-ignore lint/a11y/noAutofocus: the only thing to do on this page.
                    autoFocus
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
              </div>
              <p className="onboarding-note" data-tone="error" role="alert">
                {error}
              </p>
              <div className="onboarding-actions">
                <button type="submit" className="button primary" disabled={busy || open === undefined}>
                  {busy ? "Joining…" : "Join"}
                </button>
              </div>
            </>
          )}
        </form>
      </div>
    </main>
  );
}
