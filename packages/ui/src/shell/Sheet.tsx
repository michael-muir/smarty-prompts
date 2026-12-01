// A bottom sheet (issue 174): on phones, a menu or a small dialog rises from the bottom over a scrim. Escape and the scrim
// close it; Tab stays inside; focus goes back where it was.
import { type KeyboardEvent, type ReactNode, useEffect, useRef } from "react";
import { createPortal } from "react-dom";

const FOCUSABLE =
  "button:not([disabled]), [href], input:not([disabled]), textarea, select, [tabindex]:not([tabindex='-1'])";

export function Sheet({
  label,
  role = "dialog",
  className,
  onClose,
  children,
}: {
  label: string;
  role?: "dialog" | "menu";
  className?: string;
  onClose(): void;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const before = document.activeElement;
    panel.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    return () => {
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, []);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== "Tab" || !panel.current) return;
    const items = [...panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const first = items[0];
    const last = items[items.length - 1];
    if (!first || !last) return;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return createPortal(
    <>
      <div className="sheet-scrim" aria-hidden="true" onClick={onClose} />
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the role (dialog or menu) is a prop, so the linter can't see it. */}
      {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: as above; both roles take a label. */}
      <div
        ref={panel}
        className={className ? `sheet ${className}` : "sheet"}
        role={role}
        aria-label={label}
        aria-modal={role === "dialog" ? true : undefined}
        onKeyDown={onKeyDown}
      >
        {children}
      </div>
    </>,
    document.body,
  );
}
