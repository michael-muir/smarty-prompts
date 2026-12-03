// The full-screen viewer for a Library item (issue 263): a page in a sandboxed frame, a doc as Markdown, a file as text.
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { LibraryItem } from "../../../contracts/src/index.ts";
import { Markdown } from "../chat/Markdown.tsx";
import { call } from "../gateway.ts";
import { platform } from "../platform.ts";
import { Switch } from "../settings/controls.tsx";
import { absoluteLink, sharingState, VIEWER_SANDBOX } from "./panel-state.ts";
import "../settings/settings.css";
import "./library.css";

/** How long "Link copied" stays. */
const COPIED_MS = 2000;

export function PageViewer({
  botId,
  item: given,
  onClose,
  onChange,
}: {
  botId: string;
  item: LibraryItem;
  onClose(): void;
  /** The item after the person changed one of its Sharing switches (issue 274). */
  onChange?(item: LibraryItem): void;
}) {
  const [item, setItem] = useState(given);
  const [content, setContent] = useState<string>();
  const [error, setError] = useState<string>();
  const [copied, setCopied] = useState<"copied" | string>();
  const closeButton = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const [sharing, setSharing] = useState(false);
  const [reachable, setReachable] = useState<boolean>();
  const [publicUrl, setPublicUrl] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [shareNote, setShareNote] = useState<string>();
  const networkOn = item.network !== undefined;

  const html = item.kind === "page" || item.kind === "app";
  // A new view link when the network switch changes: the gateway sends the new CSP with the next load.
  // biome-ignore lint/correctness/useExhaustiveDependencies: networkOn is the reason to load again.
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
  }, [botId, item.id, html, networkOn]);

  useEffect(() => {
    if (!sharing || reachable !== undefined) return;
    let live = true;
    call("shareLibraryItem", botId, item.id).then(
      (r) => live && setReachable(r.reachable),
      (err: unknown) => console.warn("Couldn't check whether the gateway is reachable:", err),
    );
    return () => {
      live = false;
    };
  }, [sharing, reachable, botId, item.id]);

  const changed = (next: LibraryItem) => {
    setItem(next);
    onChange?.(next);
  };
  const setNetwork = async (on: boolean) => {
    setBusy(true);
    try {
      changed(await call("setLibraryNetwork", botId, item.id, on));
      setShareNote(undefined);
    } catch (err) {
      setShareNote(`Couldn't change it: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };
  const setPublic = async (on: boolean) => {
    setBusy(true);
    try {
      if (on) {
        const made = await call("makeLibraryPublic", botId, item.id);
        changed(made.item);
        setReachable(made.reachable);
        setPublicUrl(made.url);
      } else {
        changed(await call("revokeLibraryPublic", botId, item.id));
        setPublicUrl(undefined);
      }
      setShareNote(undefined);
    } catch (err) {
      setShareNote(`Couldn't change it: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };
  const copyPublic = async () => {
    if (!publicUrl) return;
    try {
      await navigator.clipboard.writeText(publicUrl);
      setCopied("copied");
    } catch (err) {
      setCopied(`Couldn't copy the link: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  const state = sharingState(item, reachable);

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
        <button
          type="button"
          className="button secondary small page-viewer-share"
          aria-expanded={sharing}
          aria-controls="page-viewer-sharing"
          onClick={() => setSharing((s) => !s)}
        >
          Sharing
        </button>
        <button type="button" className="button secondary small" onClick={() => void copyLink()}>
          Copy link
        </button>
        <button ref={closeButton} type="button" className="page-viewer-close" aria-label="Close" onClick={onClose}>
          <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </div>
      {sharing && (
        <section id="page-viewer-sharing" className="page-viewer-sharing" aria-label="Sharing">
          {state.canUseNetwork && (
            <div className="page-viewer-option">
              <label htmlFor="library-network" className="page-viewer-option-text">
                Allow this app to use the internet
              </label>
              <Switch
                id="library-network"
                checked={state.network}
                disabled={busy}
                onChange={(on) => void setNetwork(on)}
              />
            </div>
          )}
          <div className="page-viewer-option">
            <label htmlFor="library-public" className="page-viewer-option-text">
              Public link
              <span className="page-viewer-option-note">Anyone with the link can open this, without signing in</span>
            </label>
            <Switch
              id="library-public"
              checked={state.publicLink}
              disabled={busy}
              onChange={(on) => void setPublic(on)}
            />
          </div>
          {publicUrl && (
            <div className="page-viewer-option">
              <span className="page-viewer-option-text">
                <code className="page-viewer-link">{publicUrl}</code>
                <span className="page-viewer-option-note">Copy it now: it's shown once</span>
              </span>
              <button type="button" className="button secondary small" onClick={() => void copyPublic()}>
                Copy
              </button>
            </div>
          )}
          {state.publicLink && !publicUrl && (
            <p className="page-viewer-option-note">Turn it off and on again for a new link</p>
          )}
          {state.changedNote && <p className="page-viewer-option-note">{state.changedNote}</p>}
          {state.reachNote && <p className="page-viewer-option-note">{state.reachNote}</p>}
          {shareNote && (
            <p className="page-viewer-option-note" role="alert">
              {shareNote}
            </p>
          )}
        </section>
      )}
      <div className="page-viewer-body">
        {error ? (
          <p className="library-empty">Couldn't open it: {error}</p>
        ) : content === undefined ? (
          <p className="library-empty">Loading…</p>
        ) : html ? (
          // `content` is the view link. No allow-same-origin: the page gets an opaque origin and can't reach the app or
          // its gateway; the gateway's CSP stops all network use unless the person allowed it (issue 274).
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
