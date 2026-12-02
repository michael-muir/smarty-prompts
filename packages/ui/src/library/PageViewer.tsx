// The full-screen viewer for a Library item (issue 263): a page in a sandboxed frame, a doc as Markdown, a file as text.
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { LibraryItem } from "../../../contracts/src/index.ts";
import { Markdown } from "../chat/Markdown.tsx";
import { call } from "../gateway.ts";
import { platform } from "../platform.ts";
import { absoluteLink, VIEWER_SANDBOX } from "./panel-state.ts";
import "./library.css";

/** How long "Link copied" stays. */
const COPIED_MS = 2000;

export function PageViewer({ botId, item, onClose }: { botId: string; item: LibraryItem; onClose(): void }) {
  const [content, setContent] = useState<string>();
  const [error, setError] = useState<string>();
  const [copied, setCopied] = useState<"copied" | string>();
  const closeButton = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDivElement>(null);

  const html = item.kind === "page" || item.kind === "app";
  useEffect(() => {
    let live = true;
    // A page or app loads from the gateway in the frame, under the gateway's sandbox CSP; a doc or file is text here.
    (html ? call("viewLibraryItem", botId, item.id) : call("libraryContent", botId, item.id)).then(
      (text) => live && setContent(text),
      (err: unknown) => live && setError(err instanceof Error ? err.message : String(err)),
    );
    return () => {
      live = false;
    };
  }, [botId, item.id, html]);

  useEffect(() => {
    closeButton.current?.focus();
    const onEscape = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      onClose();
    };
    document.addEventListener("keydown", onEscape);
    return () => document.removeEventListener("keydown", onEscape);
  }, [onClose]);

  useEffect(() => {
    if (copied !== "copied") return;
    const timer = setTimeout(() => setCopied(undefined), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  const copyLink = async () => {
    try {
      const [{ url }, gateway] = await Promise.all([
        call("shareLibraryItem", botId, item.id),
        platform().gateway.connection(),
      ]);
      await navigator.clipboard.writeText(absoluteLink(url, gateway.ok ? gateway.url : undefined));
      setCopied("copied");
    } catch (err) {
      setCopied(`Couldn't copy the link: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  // Tab stays in the dialog: its buttons, round and round (the frame's own content can't take focus out).
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // Escape closes the viewer only: the portal passes keys up to the panel, which Escape would close too.
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== "Tab") return;
    const items = [...(dialog.current?.querySelectorAll<HTMLElement>("button, iframe") ?? [])];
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
    <div
      ref={dialog}
      className="page-viewer"
      role="dialog"
      aria-modal="true"
      aria-label={item.title}
      onKeyDown={onKeyDown}
    >
      <div className="page-viewer-top">
        <h2 className="page-viewer-title">{item.title}</h2>
        <span className="page-viewer-note" role="status">
          {copied === "copied" ? "Link copied" : (copied ?? "")}
        </span>
        <button type="button" className="button secondary small" onClick={() => void copyLink()}>
          Copy link
        </button>
        <button ref={closeButton} type="button" className="page-viewer-close" aria-label="Close" onClick={onClose}>
          <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </div>
      <div className="page-viewer-body">
        {error ? (
          <p className="library-empty">Couldn't open it: {error}</p>
        ) : content === undefined ? (
          <p className="library-empty">Loading…</p>
        ) : html ? (
          // `content` is the view link. No allow-same-origin: the page gets an opaque origin and can't reach the app or
          // its gateway; the gateway's CSP stops all network use.
          <iframe className="page-viewer-frame" title={item.title} sandbox={VIEWER_SANDBOX} src={content} />
        ) : item.kind === "doc" ? (
          <div className="page-viewer-doc">
            <Markdown text={content} />
          </div>
        ) : (
          <pre className="page-viewer-doc page-viewer-text">{content}</pre>
        )}
      </div>
    </div>,
    document.body,
  );
}
