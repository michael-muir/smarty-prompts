// The Settings window: a modal with page navigation on the left. Keeps keyboard focus inside while open, closes on
// Escape or a click outside, and gives focus back to whatever opened it.
import { type KeyboardEvent, type ReactNode, useEffect, useRef } from "react";
import { UPDATE_ICON } from "./UpdatesPage.tsx";
import "./settings.css";

export type SettingsPage =
  | "general"
  | "team"
  | "computer"
  | "permissions"
  | "models"
  | "apps"
  | "vault"
  | "mailboxes"
  | "bridges"
  | "routines"
  | "memory"
  | "skills"
  | "voice"
  | "usage"
  | "updates";

const PAGES: readonly { id: SettingsPage; label: string; icon: ReactNode }[] = [
  {
    id: "general",
    label: "General",
    icon: (
      <path
        d="M8 5.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5zM8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
    ),
  },
  {
    id: "team",
    label: "Team",
    icon: (
      <path
        d="M6 7.5a2.25 2.25 0 100-4.5 2.25 2.25 0 000 4.5zM2 13c0-2.2 1.8-3.8 4-3.8s4 1.6 4 3.8M11 7.2a1.9 1.9 0 100-3.8M11.5 9.3c1.5.3 2.5 1.6 2.5 3.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    ),
  },
  {
    id: "computer",
    label: "Computer",
    icon: (
      <path
        d="M2.5 3.5h11v7.5h-11zM6 13.5h4M8 11v2.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    ),
  },
  {
    id: "permissions",
    label: "Permissions",
    icon: (
      <path
        d="M8 2 3 4v4c0 3 2.2 5.2 5 6 2.8-.8 5-3 5-6V4z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    ),
  },
  {
    id: "models",
    label: "Models & keys",
    icon: (
      <path
        d="M10 2.5a3.5 3.5 0 00-3.3 4.6L2.5 11.3V13.5h2.2v-1.4h1.4v-1.4h1.4l1.3-1.3A3.5 3.5 0 1010 2.5zm1 2.3a.8.8 0 110 1.6.8.8 0 010-1.6z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
    ),
  },
  {
    id: "apps",
    label: "Connected apps",
    icon: (
      <path
        d="M6.5 9.5l3-3M5 7.5L3.5 9a2.1 2.1 0 003 3L8 10.5M11 8.5L12.5 7a2.1 2.1 0 00-3-3L8 5.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    ),
  },
  {
    id: "vault",
    label: "Vault",
    icon: (
      <path
        d="M2.5 3h11v10h-11zM8 6a2 2 0 100 4 2 2 0 000-4zM8 6V5M8 11v-1M10 8h1M5 8h1"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    ),
  },
  {
    id: "mailboxes",
    label: "Mailboxes",
    icon: (
      <path
        d="M2.5 4h11v8h-11zM2.5 4.5 8 9l5.5-4.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    ),
  },
  {
    id: "bridges",
    label: "Bridges",
    icon: (
      <path
        d="M2.5 3.5h8v6h-4l-2.5 2v-2h-1.5zM12.5 6.5h1v5h-1v1.5l-2-1.5h-3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    ),
  },
  {
    id: "routines",
    label: "Routines",
    icon: (
      <path
        d="M8 2.5a5.5 5.5 0 105.5 5.5M8 5v3l2 1.5M11 2.5h2.5V5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    ),
  },
  {
    id: "memory",
    label: "Memory",
    icon: (
      <path
        d="M6 2.5a2.5 2.5 0 00-2.5 2.5 2.5 2.5 0 00-1 4.3A2.5 2.5 0 006 13.5h.5V2.5zM10 2.5a2.5 2.5 0 012.5 2.5 2.5 2.5 0 011 4.3A2.5 2.5 0 0110 13.5h-.5V2.5z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
    ),
  },
  {
    id: "skills",
    label: "Skills",
    icon: (
      <path
        d="M3.5 2.5h6l3 3v8h-9zM9.5 2.5v3h3M5.5 8.5h5M5.5 11h3.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    ),
  },
  {
    id: "voice",
    label: "Voice",
    icon: (
      <path
        d="M5.5 2.5h5v6a2.5 2.5 0 01-5 0zM3.5 8a4.5 4.5 0 009 0M8 12.5v1.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    ),
  },
  {
    id: "usage",
    label: "Usage",
    icon: (
      <path
        d="M3 13.5V9M6.3 13.5V5M9.7 13.5V7.5M13 13.5V2.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    ),
  },
  {
    id: "updates",
    label: "Updates",
    icon: UPDATE_ICON,
  },
];

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex="0"]';

export function SettingsDialog({
  page,
  onPage,
  onClose,
  children,
  voice = false,
  knowledge = false,
  team = false,
}: {
  /** The gateway has accounts (issue 286): only then is there a Team page. */
  team?: boolean;
  /** The gateway keeps memory and skills (issue 262): only then are there Memory and Skills pages. */
  knowledge?: boolean;
  /** Voice chat is on here (#36): only then is there a Voice page. */
  voice?: boolean;
  page: SettingsPage;
  onPage(page: SettingsPage): void;
  onClose(): void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);
  const title = PAGES.find((p) => p.id === page)?.label ?? "Settings";

  useEffect(() => {
    // Remember who opened it, and give focus back on close.
    opener.current = document.activeElement;
    dialog.current?.querySelector<HTMLElement>(".settings-nav-item[aria-current='page']")?.focus();
    return () => {
      const back = opener.current;
      if (back instanceof HTMLElement && back.isConnected) back.focus();
    };
  }, []);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape" && !e.defaultPrevented) {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key !== "Tab") return;
    // Wrap Tab around the dialog's own controls.
    const items = [...(dialog.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
    const first = items[0];
    const last = items.at(-1);
    if (!first || !last) return;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the scrim only closes on a click outside; Escape covers keyboards.
    // biome-ignore lint/a11y/useKeyWithClickEvents: as above.
    <div
      className="settings-scrim"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialog}
        className="settings-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        onKeyDown={onKeyDown}
      >
        <nav className="settings-nav" aria-label="Settings pages">
          {PAGES.filter(
            (p) =>
              (voice || p.id !== "voice") &&
              (knowledge || (p.id !== "memory" && p.id !== "skills")) &&
              (team || p.id !== "team"),
          ).map((p) => (
            <button
              key={p.id}
              type="button"
              className="settings-nav-item"
              aria-current={p.id === page ? "page" : undefined}
              onClick={() => onPage(p.id)}
            >
              <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
                {p.icon}
              </svg>
              {p.label}
            </button>
          ))}
        </nav>
        <div className="settings-content">
          <button type="button" className="settings-close" aria-label="Close settings" onClick={onClose}>
            <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
          <h2 id="settings-title" className="settings-title">
            {title}
          </h2>
          {children}
        </div>
      </div>
    </div>
  );
}
