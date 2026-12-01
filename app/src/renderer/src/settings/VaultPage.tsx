// Settings › Vault (#35): the user's logins, payment cards and contact info, by kind and search, with new items
// and edits in a dialog. Bots ask on a card before they use one.
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import type { PublicBot, VaultInput, VaultItem, VaultKind } from "../../../../../server/src/types.ts";
import "../connectors/connectors.css";
import { call } from "../gateway.ts";
import { ConfirmDialog } from "../shell/BotMenu.tsx";
import { PopupMenu } from "../shell/PopupMenu.tsx";
import { VaultItemDialog } from "../vault/VaultItemDialog.tsx";
import {
  emptyForm,
  formFromItem,
  KIND_LABELS,
  rowLine,
  shownItems,
  TABS,
  tabCount,
  type VaultForm,
  type VaultTab,
} from "../vault/vault-view.ts";
import "../vault/vault.css";

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export const KIND_ICONS: Record<VaultKind, ReactNode> = {
  login: <path d="M10 2.5a3.5 3.5 0 00-3.3 4.6L2.5 11.3V13.5h2.2v-1.4h1.4v-1.4h1.4l1.3-1.3A3.5 3.5 0 1010 2.5z" />,
  card: <path d="M2 4h12v8H2zM2 6.5h12M4 10h3" />,
  contact: <path d="M8 8a2.5 2.5 0 100-5 2.5 2.5 0 000 5zM3 13.5c.5-2.5 2.5-3.8 5-3.8s4.5 1.3 5 3.8" />,
};

export function VaultPage({ bots }: { bots: readonly PublicBot[] }) {
  const [items, setItems] = useState<VaultItem[]>();
  const [error, setError] = useState<string>();
  const [tab, setTab] = useState<VaultTab>("all");
  const [query, setQuery] = useState("");
  const [menuAt, setMenuAt] = useState<{ x: number; y: number }>();
  const [editing, setEditing] = useState<{ form: VaultForm; id?: string; heading?: string }>();
  const [opening, setOpening] = useState<string>();
  const [removing, setRemoving] = useState<VaultItem>();
  const [removeBusy, setRemoveBusy] = useState(false);
  const [removeError, setRemoveError] = useState<string>();
  const opener = useRef<HTMLButtonElement | null>(null);
  const name = useId();

  const reload = useCallback(async () => {
    try {
      setItems(await call("listVault"));
      setError(undefined);
    } catch (err) {
      setError(`Couldn't read your vault: ${message(err)}`);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const open = async (item: VaultItem) => {
    setOpening(item.id);
    setError(undefined);
    try {
      // The gateway's copy, not the list's: it may have changed since the list was read.
      const fresh = await call("vaultItem", item.id);
      setEditing({ form: formFromItem(fresh.item, fresh.details), id: item.id, heading: fresh.item.title });
    } catch (err) {
      setError(`Couldn't open ${item.title}: ${message(err)}`);
    } finally {
      setOpening(undefined);
    }
  };

  const save = async (input: VaultInput) => {
    setError(undefined);
    const id = editing?.id;
    if (id) await call("updateVaultItem", id, input);
    else await call("addVaultItem", input);
    setEditing(undefined);
    await reload();
  };

  const confirmRemove = async () => {
    if (!removing) return;
    setRemoveBusy(true);
    try {
      await call("removeVaultItem", removing.id);
      setRemoving(undefined);
      await reload();
    } catch (err) {
      setRemoveError(message(err));
    } finally {
      setRemoveBusy(false);
    }
  };

  if (!items) {
    return (
      <p className="settings-note" data-tone={error ? "error" : undefined}>
        {error ?? "Loading…"}
      </p>
    );
  }
  const shown = shownItems(items, tab, query);
  return (
    <>
      <p className="settings-note connectors-intro">
        Save logins, cards and contact info for your bots. A bot asks you before it uses one, and never sees a password,
        card number or security code.
      </p>
      {error && (
        <p className="settings-note connectors-intro" data-tone="error" role="alert">
          {error}
        </p>
      )}
      <div className="vault-bar">
        <fieldset className="usage-periods vault-tabs">
          <legend className="visually-hidden">Show</legend>
          {TABS.map((t) => (
            <label key={t.id} className="usage-period" data-checked={t.id === tab || undefined}>
              <input
                type="radio"
                className="visually-hidden"
                name={name}
                checked={t.id === tab}
                onChange={() => setTab(t.id)}
              />
              {t.label} <span className="vault-count">{tabCount(items, t.id)}</span>
            </label>
          ))}
        </fieldset>
        <input
          type="search"
          className="connector-input vault-search"
          aria-label="Search the vault"
          placeholder="Search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button
          type="button"
          className="button primary small"
          aria-haspopup="menu"
          onClick={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            opener.current = e.currentTarget;
            setMenuAt({ x: box.right - 180, y: box.bottom + 4 });
          }}
        >
          New item
        </button>
      </div>

      <div className="settings-card">
        {items.length === 0 ? (
          <p className="connector-empty">Nothing saved yet. Add a login, card or contact info with New item.</p>
        ) : shown.length === 0 ? (
          <p className="connector-empty">Nothing matches.</p>
        ) : (
          <ul className="connector-list">
            {shown.map((i) => (
              <li key={i.id} className="connector-row">
                <button
                  type="button"
                  className="connector-open vault-open"
                  disabled={opening === i.id}
                  onClick={() => void open(i)}
                >
                  <svg
                    className="icon vault-kind"
                    viewBox="0 0 16 16"
                    aria-hidden="true"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    {KIND_ICONS[i.kind]}
                  </svg>
                  <span className="connector-text">
                    <span className="settings-label">{i.title}</span>
                    <span className="settings-description">
                      <span className="visually-hidden">{KIND_LABELS[i.kind]}: </span>
                      {rowLine(i)}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {menuAt && (
        <PopupMenu<VaultKind>
          label="New item"
          items={(["login", "card", "contact"] as const).map((key) => ({
            key,
            label: KIND_LABELS[key],
            icon: KIND_ICONS[key],
          }))}
          at={menuAt}
          opener={opener}
          onSelect={(kind) => {
            setMenuAt(undefined);
            setEditing({ form: emptyForm(kind) });
          }}
          onClose={(restore) => {
            setMenuAt(undefined);
            if (restore) opener.current?.focus();
          }}
        />
      )}
      {editing && (
        <VaultItemDialog
          initial={editing.form}
          {...(editing.heading ? { heading: editing.heading } : {})}
          editing={editing.id !== undefined}
          bots={bots}
          onSave={save}
          {...(editing.id
            ? {
                onDelete: () => {
                  const item = items.find((i) => i.id === editing.id);
                  setEditing(undefined);
                  setRemoveError(undefined);
                  if (item) setRemoving(item);
                },
              }
            : {})}
          onClose={() => setEditing(undefined)}
        />
      )}
      {removing && (
        <ConfirmDialog
          title={`Delete ${removing.title}?`}
          text="It's removed from this computer's keychain. Bots can't use it any more."
          confirmLabel="Delete"
          busyLabel="Deleting…"
          danger
          busy={removeBusy}
          error={removeError}
          onConfirm={() => void confirmRemove()}
          onCancel={() => setRemoving(undefined)}
        />
      )}
    </>
  );
}
