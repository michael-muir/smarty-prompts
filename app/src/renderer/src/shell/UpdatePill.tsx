// The small update pill above the composer (issue 136): download progress, then "Update ready" with Restart. It sits
// in a zero-height row, so it floats just above the composer however tall that grows, and takes no room in the chat.
import type { UpdatePill as Pill } from "../../../shared/updates.ts";

export function UpdatePill({ pill, onAction, onHide }: { pill: Pill; onAction(): void; onHide(): void }) {
  return (
    <div className="update-pill-row">
      <div className="update-pill">
        {/* Announced when it appears and when it turns to "Update ready", not at every percent. */}
        <span>
          <span role="status">{pill.percent === undefined ? pill.text : "Updating"}</span>
          {pill.percent !== undefined && <span aria-hidden="true"> · {pill.percent}%</span>}
        </span>
        {pill.percent !== undefined && (
          <>
            <progress className="update-pill-bar" max={100} value={pill.percent} aria-hidden="true" />
          </>
        )}
        {pill.action && (
          <button type="button" className="update-pill-action" onClick={onAction}>
            {pill.action.label}
          </button>
        )}
        <button type="button" className="update-pill-hide" aria-label="Hide" title="Hide" onClick={onHide}>
          <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
        </button>
      </div>
    </div>
  );
}
