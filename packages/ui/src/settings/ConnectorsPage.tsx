// Settings › Connected apps (#34): the user's apps with their status, tools and bots, the catalog, and custom apps.
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { CatalogEntry, PublicBot, PublicConnector, ToolPermission } from "../../../contracts/src/index.ts";
import { CustomAppDialog } from "../connectors/CustomAppDialog.tsx";
import {
  botsText,
  catalogRows,
  menuFor,
  needsAttention,
  PERMISSION_CHOICES,
  SIGN_IN_POLL_MS,
  SIGN_IN_WAIT_MS,
  signInOutcome,
  statusText,
  wantsSignIn,
} from "../connectors/connector-view.ts";
import { IntegrationsSection } from "../connectors/IntegrationsSection.tsx";
import "../connectors/connectors.css";
import { call } from "../gateway.ts";
import { ConfirmDialog } from "../shell/BotMenu.tsx";
import { PopupMenu } from "../shell/PopupMenu.tsx";
import { Section, Select } from "./controls.tsx";

type Action = ReturnType<typeof menuFor>[number];

const LABELS: Record<Action, string> = {
  refresh: "Connect again",
  "sign-in": "Sign in",
  "sign-out": "Sign out",
  off: "Turn off",
  on: "Turn on",
  remove: "Remove",
};

const ICONS: Record<Action, ReactNode> = {
  refresh: <path d="M13 8a5 5 0 11-1.5-3.6M13 2.5v2.5h-2.5" />,
  "sign-in": <path d="M9.5 3H13v10H9.5M3 8h7M7.5 5.5L10 8l-2.5 2.5" />,
  "sign-out": <path d="M6.5 3H3v10h3.5M7 8h6.5M11 5.5L13.5 8 11 10.5" />,
  off: <path d="M8 2.5v5M4.8 4.6a4.5 4.5 0 106.4 0" />,
  on: <path d="M8 2.5v5M4.8 4.6a4.5 4.5 0 106.4 0" />,
  remove: <path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5M7 7v4M9 7v4" />,
};

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function ConnectorsPage({ bots }: { bots: readonly PublicBot[] }) {
  const [connectors, setConnectors] = useState<PublicConnector[]>();
  const [catalog, setCatalog] = useState<CatalogEntry[]>([]);
  const [error, setError] = useState<string>();
  const [note, setNote] = useState<string>();
  const [busy, setBusy] = useState<string>();
  const [open, setOpen] = useState<string>();
  const [menu, setMenu] = useState<{ c: PublicConnector; at: { x: number; y: number } }>();
  const [removing, setRemoving] = useState<PublicConnector>();
  const [removeBusy, setRemoveBusy] = useState(false);
  const [removeError, setRemoveError] = useState<string>();
  const [adding, setAdding] = useState(false);
  // A sign-in in the browser: which app, and until when the page checks on it.
  const [waiting, setWaiting] = useState<{ id: string; until: number }>();
  const opener = useRef<HTMLButtonElement | null>(null);
  const names = new Map(bots.map((b) => [b.id, b.name]));

  const reload = useCallback(async () => {
    try {
      setConnectors(await call("listConnectors"));
    } catch (err) {
      setError(`Couldn't read your apps: ${message(err)}`);
    }
  }, []);

  useEffect(() => {
    void reload();
    call("connectorCatalog").then(setCatalog, (err: unknown) => setError(`Couldn't read the catalog: ${message(err)}`));
  }, [reload]);

  // While a sign-in is open in the browser, check every 2 s (one check at a time) until the app is ready, the
  // sign-in fails or is turned down, or 5 minutes pass.
  useEffect(() => {
    if (!waiting) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      if (Date.now() > waiting.until) {
        setWaiting(undefined);
        setNote("The sign-in didn't finish. Try Sign in again.");
        return;
      }
      try {
        const list = await call("listConnectors");
        if (!live) return;
        setConnectors(list);
        const c = list.find((x) => x.id === waiting.id);
        const outcome = signInOutcome(c);
        if (outcome !== "waiting") {
          setWaiting(undefined);
          setNote(outcome === "ready" && c ? `${c.name} is connected.` : undefined);
          return;
        }
      } catch (err) {
        console.warn("Couldn't check on the sign-in:", err);
      }
      if (live) timer = setTimeout(() => void check(), SIGN_IN_POLL_MS);
    };
    timer = setTimeout(() => void check(), SIGN_IN_POLL_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [waiting]);

  /** Runs a change, says what went wrong, and reads the list again. */
  const act = async (id: string, work: () => Promise<unknown>) => {
    setBusy(id);
    setError(undefined);
    setNote(undefined);
    try {
      await work();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(undefined);
      await reload();
    }
  };

  /** Starts a sign-in (inside an `act`): the browser opens and the page waits for it. */
  const startSignIn = async (c: PublicConnector) => {
    const r = await call("signInConnector", c.id);
    if ("opened" in r) {
      setWaiting({ id: c.id, until: Date.now() + SIGN_IN_WAIT_MS });
      setNote(`Finish signing in to ${c.name} in your browser.`);
    } else setNote(`${c.name} is connected.`);
  };

  const signIn = (c: PublicConnector) => act(c.id, () => startSignIn(c));

  /** After adding (inside an `act`): connect, and sign in when the app asks for it. */
  const connectNew = async (c: PublicConnector) => {
    const fresh = await call("refreshConnector", c.id);
    if (fresh.status === "needs-sign-in") await startSignIn(fresh);
  };

  const addFromCatalog = (e: CatalogEntry) =>
    act(e.id, async () => {
      const c = await call("addConnector", { name: e.name, catalogId: e.id, transport: { kind: "url", url: e.url } });
      setOpen(c.id);
      await connectNew(c);
    });

  const choose = (action: Action) => {
    const c = menu?.c;
    setMenu(undefined);
    if (!c) return;
    if (action === "remove") {
      setRemoveError(undefined);
      setRemoving(c);
    } else if (action === "sign-in") void signIn(c);
    else if (action === "sign-out") void act(c.id, () => call("signOutConnector", c.id));
    else if (action === "refresh") void act(c.id, () => call("refreshConnector", c.id));
    else void act(c.id, () => call("updateConnector", c.id, { enabled: action === "on" }));
  };

  const confirmRemove = async () => {
    if (!removing) return;
    setRemoveBusy(true);
    try {
      await call("removeConnector", removing.id);
      setRemoving(undefined);
      await reload();
    } catch (err) {
      setRemoveError(message(err));
    } finally {
      setRemoveBusy(false);
    }
  };

  if (!connectors) {
    return (
      <p className="settings-note" data-tone={error ? "error" : undefined}>
        {error ?? "Loading…"}
      </p>
    );
  }
  const rows = catalogRows(catalog, connectors);
  return (
    <>
      <p className="settings-note connectors-intro">
        Connect the apps you use, so your bots can work with them. You choose which bots get each app, and which of its
        tools need your OK first.
      </p>
      {(error || note) && (
        <p
          className="settings-note connectors-intro"
          data-tone={error ? "error" : undefined}
          role={error ? "alert" : "status"}
        >
          {error ?? note}
        </p>
      )}

      <Section title="Your apps">
        {connectors.length === 0 ? (
          <p className="connector-empty">No apps yet. Add one below.</p>
        ) : (
          <ul className="connector-list">
            {connectors.map((c) => (
              <li key={c.id} className="connector-item">
                <div className="connector-row">
                  <button
                    type="button"
                    className="connector-open"
                    aria-expanded={open === c.id}
                    onClick={() => setOpen(open === c.id ? undefined : c.id)}
                  >
                    <span className="settings-label">{c.name}</span>
                    <span
                      className="settings-description"
                      data-tone={needsAttention(c) && waiting?.id !== c.id ? "attention" : undefined}
                    >
                      {busy === c.id
                        ? "Working…"
                        : waiting?.id === c.id
                          ? "Waiting for you to sign in…"
                          : statusText(c)}{" "}
                      · {botsText(c.bots, names)}
                    </span>
                  </button>
                  {wantsSignIn(c) && (
                    <button
                      type="button"
                      className="button secondary small"
                      disabled={busy === c.id || waiting?.id === c.id}
                      onClick={() => void signIn(c)}
                    >
                      Sign in
                    </button>
                  )}
                  <button
                    type="button"
                    className="icon-button connector-more"
                    aria-label={`${c.name}: more`}
                    title="More"
                    aria-haspopup="menu"
                    onClick={(e) => {
                      const box = e.currentTarget.getBoundingClientRect();
                      opener.current = e.currentTarget;
                      setMenu({ c, at: { x: box.right - 180, y: box.bottom + 4 } });
                    }}
                  >
                    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
                      <circle cx="3.5" cy="8" r="1.2" fill="currentColor" />
                      <circle cx="8" cy="8" r="1.2" fill="currentColor" />
                      <circle cx="12.5" cy="8" r="1.2" fill="currentColor" />
                    </svg>
                  </button>
                </div>
                {open === c.id && (
                  <ConnectorDetail
                    c={c}
                    bots={bots}
                    busy={busy === c.id}
                    onChange={(change) => void act(c.id, () => call("updateConnector", c.id, change))}
                  />
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Add an app">
        <ul className="connector-list">
          {rows.map((e) => (
            <li key={e.id} className="connector-row">
              <span className="connector-text">
                <span className="settings-label">{e.name}</span>
                <span className="settings-description">{e.description}</span>
              </span>
              <button
                type="button"
                className="button secondary small"
                disabled={e.added || busy === e.id}
                onClick={() => void addFromCatalog(e)}
              >
                {e.added ? "Added" : busy === e.id ? "Connecting…" : "Connect"}
              </button>
            </li>
          ))}
          <li className="connector-row">
            <span className="connector-text">
              <span className="settings-label">Another app</span>
              <span className="settings-description">Any MCP server: a URL, or a command on this computer.</span>
            </span>
            <button type="button" className="button secondary small" onClick={() => setAdding(true)}>
              Add
            </button>
          </li>
        </ul>
      </Section>

      {menu && (
        <PopupMenu<Action>
          label={menu.c.name}
          items={menuFor(menu.c).map((key) => ({
            key,
            label: LABELS[key],
            icon: ICONS[key],
            ...(key === "remove" ? { danger: true, startsGroup: true } : {}),
          }))}
          at={menu.at}
          opener={opener}
          onSelect={choose}
          onClose={(restore) => {
            setMenu(undefined);
            if (restore) opener.current?.focus();
          }}
        />
      )}
      {removing && (
        <ConfirmDialog
          title={`Remove ${removing.name}?`}
          text="Your bots stop using it, and its sign-in and saved values are deleted from this computer."
          confirmLabel="Remove"
          busyLabel="Removing…"
          danger
          busy={removeBusy}
          error={removeError}
          onConfirm={() => void confirmRemove()}
          onCancel={() => {
            setRemoving(undefined);
            requestAnimationFrame(() => opener.current?.focus());
          }}
        />
      )}
      {adding && (
        <CustomAppDialog
          onAdd={async (input) => {
            const c = await call("addConnector", input);
            setAdding(false);
            setOpen(c.id);
            await act(c.id, () => connectNew(c));
          }}
          onClose={() => setAdding(false)}
        />
      )}
      <IntegrationsSection bots={bots} />
    </>
  );
}

/** One app opened: its tools with their permissions, and which bots get it. */
function ConnectorDetail({
  c,
  bots,
  busy,
  onChange,
}: {
  c: PublicConnector;
  bots: readonly PublicBot[];
  busy: boolean;
  onChange(change: { permissions?: Record<string, ToolPermission>; bots?: "all" | string[] }): void;
}) {
  const chosen = c.bots === "all" ? bots.map((b) => b.id) : c.bots;
  return (
    <div className="connector-detail">
      <div className="connector-field">
        <span className="settings-label" id={`${c.id}-bots`}>
          Bots that can use it
        </span>
        <Select<"all" | "some">
          id={`${c.id}-bots-mode`}
          label="Bots that can use it"
          value={c.bots === "all" ? "all" : "some"}
          disabled={busy}
          options={[
            { value: "all", label: "All bots" },
            { value: "some", label: "Only these" },
          ]}
          onChange={(mode) => onChange({ bots: mode === "all" ? "all" : chosen })}
        />
      </div>
      {c.bots !== "all" && (
        <fieldset className="connector-bots" aria-labelledby={`${c.id}-bots`}>
          {bots.map((b) => (
            <label key={b.id} className="connector-check">
              <input
                type="checkbox"
                checked={c.bots.includes(b.id)}
                disabled={busy}
                onChange={(e) =>
                  onChange({ bots: e.target.checked ? [...chosen, b.id] : chosen.filter((id) => id !== b.id) })
                }
              />
              {b.name}
            </label>
          ))}
        </fieldset>
      )}
      <div className="connector-field">
        <span className="settings-label">Tools</span>
        {c.tools.length === 0 && (
          <span className="settings-description">
            {c.status === "ready" ? "This app has no tools." : "Its tools show once it's connected."}
          </span>
        )}
      </div>
      {c.tools.length > 0 && (
        <ul className="connector-tools">
          {c.tools.map((t) => (
            <li key={t.name} className="connector-tool">
              <span className="connector-text">
                <span className="connector-tool-name">{t.name}</span>
                {t.description && <span className="settings-description">{t.description}</span>}
              </span>
              <Select<ToolPermission>
                id={`${c.id}-tool-${t.name}`}
                label={`${t.name}: permission`}
                value={t.permission}
                disabled={busy}
                options={PERMISSION_CHOICES}
                onChange={(p) => onChange({ permissions: { [t.name]: p } })}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
