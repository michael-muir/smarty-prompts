// "Where should your bots run?" (issue 161): this computer, a server to sign in to, or a code from another device.
// Choosing a server signs in through the app shell, which keeps the token and restarts with it.
import { type FormEvent, type KeyboardEvent, useState } from "react";
import { parseInviteLink } from "../../../contracts/src/invite.ts";
import type { WhereChoice, WhereControls } from "../../../contracts/src/platform.ts";

type Pick = "local" | "server" | "code";

const CHOICES: { pick: Pick; key: string; title: string; note: string }[] = [
  {
    pick: "local",
    key: "A",
    title: "This computer",
    note: "Bots run here while the app is open. Nothing leaves this computer.",
  },
  {
    pick: "server",
    key: "B",
    title: "My server",
    note: "Bots keep working when this device is off. Use it from your phone too.",
  },
  { pick: "code", key: "C", title: "Scan a code", note: "Pair with a server another device already uses." },
];

export function ServerChoice({
  where,
  onThisComputer,
  onBack,
}: {
  where: WhereControls;
  /** This computer: go on to setting up the model here. */
  onThisComputer(): void;
  onBack?: () => void;
}) {
  const [pick, setPick] = useState<Pick>("local");
  const [form, setForm] = useState<Pick>();
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const go = (p: Pick) => {
    if (p === "local") onThisComputer();
    else {
      setForm(p);
      setError(undefined);
    }
  };

  const onKeys = (e: KeyboardEvent) => {
    const at = CHOICES.findIndex((c) => c.key === e.key.toUpperCase());
    const choice = CHOICES[at];
    if (choice && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      setPick(choice.pick);
      go(choice.pick);
    }
  };

  // An invite link pasted as the address (issue 286): joining the team instead of signing in.
  const invite = form === "server" ? parseInviteLink(url) : undefined;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !form) return;
    // A pasted pairing link carries the address too: the shell reads it.
    const pasted = form === "code" && code.trim().startsWith("smartyprompts:");
    if (!pasted && !url.trim()) return setError("Enter the server's address.");
    const choice: WhereChoice =
      form === "server"
        ? invite
          ? { kind: "join", url: invite.url, token: invite.token, name: name.trim(), password }
          : { kind: "sign-in", url: url.trim(), name: name.trim(), password }
        : // With a pasted link the shell takes the address from it; the field may stay empty.
          { kind: "code", url: url.trim() || "https://from-the-link.invalid", code: code.trim() };
    if (form === "server" && (!name.trim() || !password)) {
      return setError(invite ? "Choose a name and a password." : "Enter the account's name and password.");
    }
    if (form === "code" && !code.trim()) return setError("Enter the code from your other device.");
    setBusy(true);
    setError(undefined);
    const result = await where.choose(choice).catch((err: unknown) => ({
      ok: false as const,
      error: err instanceof Error ? err.message : String(err),
    }));
    if (!result.ok) {
      setBusy(false);
      setError(result.error);
    }
    // On success the app restarts; the button keeps saying so meanwhile.
  };

  if (form) {
    return (
      <form className="onboarding-form" onSubmit={(e) => void submit(e)} noValidate>
        <h1 id="onboarding-title" className="onboarding-title">
          {form === "server" ? (invite ? "Join the team" : "Sign in to your server") : "Pair with a code"}
        </h1>
        <p className="onboarding-lead">
          {form === "server"
            ? invite
              ? "You were invited. Choose the name and password you'll sign in with."
              : "Use the account you made on the server, or paste an invite link."
            : "On a device that already uses the server, open Settings and choose Pair a device. Enter the code it shows, or paste its link."}
        </p>
        <div className="onboarding-fields">
          <label className="onboarding-field">
            <span className="onboarding-label">
              {form === "server" ? "Server address or invite link" : "Server address"}
            </span>
            <input
              className="onboarding-input"
              value={url}
              inputMode="url"
              spellCheck={false}
              placeholder="https://bots.example.com"
              // biome-ignore lint/a11y/noAutofocus: the first field of the step the person just chose.
              autoFocus
              onChange={(e) => setUrl(e.target.value)}
            />
          </label>
          {form === "server" ? (
            <>
              <label className="onboarding-field">
                <span className="onboarding-label">Name</span>
                <input
                  className="onboarding-input"
                  value={name}
                  autoComplete="username"
                  spellCheck={false}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <label className="onboarding-field">
                <span className="onboarding-label">Password</span>
                <input
                  className="onboarding-input"
                  type="password"
                  value={password}
                  autoComplete={invite ? "new-password" : "current-password"}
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
                spellCheck={false}
                autoCapitalize="characters"
                onChange={(e) => setCode(e.target.value)}
              />
            </label>
          )}
        </div>
        <p className="onboarding-note" data-tone="error" role="alert">
          {error}
        </p>
        <div className="onboarding-actions">
          <button type="button" className="button secondary" disabled={busy} onClick={() => setForm(undefined)}>
            Back
          </button>
          <button type="submit" className="button primary" disabled={busy}>
            {busy ? "Connecting…" : "Connect"}
          </button>
        </div>
      </form>
    );
  }

  return (
    <div className="onboarding-form">
      <h1 id="onboarding-title" className="onboarding-title">
        Where should your bots run?
      </h1>
      <p className="onboarding-lead">You can change this later in Settings.</p>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the A, B and C keys pick a choice, as on cards. */}
      <section className="card server-choice" aria-label="Where your bots run" onKeyDown={onKeys}>
        <div className="choices">
          {CHOICES.map((c) => (
            <button
              key={c.pick}
              type="button"
              className="choice"
              aria-pressed={pick === c.pick}
              data-chosen={pick === c.pick || undefined}
              onClick={() => {
                setPick(c.pick);
                go(c.pick);
              }}
            >
              <span className="key-cap" aria-hidden="true">
                {c.key}
              </span>
              <span>
                <span className="server-choice-title">{c.title}</span>
                <span className="server-choice-note">{c.note}</span>
              </span>
            </button>
          ))}
        </div>
      </section>
      <div className="onboarding-actions">
        {onBack && (
          <button type="button" className="button secondary" onClick={onBack}>
            Back
          </button>
        )}
        <button type="button" className="button primary" onClick={() => go(pick)}>
          Continue
        </button>
      </div>
    </div>
  );
}
