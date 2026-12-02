// The web app's sign-in (issue 175): the account's name and password; the gateway answers with the session cookie.
import { type FormEvent, useState } from "react";

export function SignIn({ onSignedIn }: { onSignedIn(): void }) {
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!name.trim() || !password) return setError("Enter your name and password.");
    setBusy(true);
    setError(undefined);
    try {
      const res = await fetch("/api/v1/auth/sign-in", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", "x-smartyprompts": "1" },
        body: JSON.stringify({ name: name.trim(), password }),
      });
      if (res.ok) return onSignedIn();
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
            Sign in to SmartyPrompts
          </h1>
          <p className="onboarding-lead">Use the account made on your server.</p>
          <div className="onboarding-fields">
            <label className="onboarding-field">
              <span className="onboarding-label">Name</span>
              <input
                className="onboarding-input"
                value={name}
                autoComplete="username"
                spellCheck={false}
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
                autoComplete="current-password"
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
          </div>
          <p className="onboarding-note" data-tone="error" role="alert">
            {error}
          </p>
          <div className="onboarding-actions">
            <button type="submit" className="button primary" disabled={busy}>
              {busy ? "Signing in…" : "Sign in"}
            </button>
          </div>
        </form>
      </div>
    </main>
  );
}
