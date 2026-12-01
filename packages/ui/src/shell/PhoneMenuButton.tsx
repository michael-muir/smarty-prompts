// The chat header's menu button (issue 174): on a phone it opens the rail as a drawer. Wider windows hide it (CSS).
export function PhoneMenuButton({ open, onToggle }: { open: boolean; onToggle(): void }) {
  return (
    <button
      type="button"
      className="phone-menu-button"
      aria-label={open ? "Close menu" : "Open menu"}
      aria-expanded={open}
      aria-controls="app-drawer"
      onClick={onToggle}
    >
      <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
      </svg>
    </button>
  );
}
