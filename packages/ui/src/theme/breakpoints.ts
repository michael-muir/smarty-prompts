// The layout breakpoints (issue 174): tokens.css's --bp-phone and --bp-desktop, for code. CSS can't read custom properties
// inside @media, so the stylesheets write the same widths out; a test keeps all three in step.
import { useSyncExternalStore } from "react";

/** --bp-phone: a window narrower than this is a phone. */
export const BP_PHONE = 640;
/** --bp-desktop: from this width the desktop layout, unchanged. */
export const BP_DESKTOP = 1100;

export type Layout = "phone" | "narrow" | "desktop";

export function layoutFor(width: number): Layout {
  if (width < BP_PHONE) return "phone";
  return width < BP_DESKTOP ? "narrow" : "desktop";
}

const PHONE_QUERY = `(max-width: ${BP_PHONE - 1}px)`;
const DESKTOP_QUERY = `(min-width: ${BP_DESKTOP}px)`;

function current(): Layout {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return "desktop";
  if (window.matchMedia(PHONE_QUERY).matches) return "phone";
  return window.matchMedia(DESKTOP_QUERY).matches ? "desktop" : "narrow";
}

function subscribe(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  const queries = [window.matchMedia(PHONE_QUERY), window.matchMedia(DESKTOP_QUERY)];
  for (const q of queries) q.addEventListener("change", onChange);
  return () => {
    for (const q of queries) q.removeEventListener("change", onChange);
  };
}

/** The layout the window is in now; re-renders when it changes. */
export function useLayout(): Layout {
  return useSyncExternalStore(subscribe, current, () => "desktop");
}
