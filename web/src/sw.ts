// The service worker (issue 175): keeps the app's own files (the shell) so it opens fast and installs as an app. It
// never stores what the gateway answers. The build turns this file into /sw.js with the shell's file list filled in.

/** Filled in by the build: the shell's paths, and a version that changes with them (so a new build updates). */
const SHELL_JSON = "__SHELL__";
export const SHELL: readonly string[] = SHELL_JSON.startsWith("[") ? JSON.parse(SHELL_JSON) : [];
export const VERSION = "__VERSION__";
export const CACHE = `shell-${VERSION}`;

/** The shell path a request is for, or undefined when the network should answer it (the API, anything else). */
export function shellPath(url: string, origin: string, method: string, shell: readonly string[]): string | undefined {
  if (method !== "GET") return undefined;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  if (u.origin !== origin || u.pathname.startsWith("/api/")) return undefined;
  return shell.includes(u.pathname) ? u.pathname : undefined;
}

/** Old shells, to drop once this one is active. */
export function staleCaches(keys: readonly string[], current: string): string[] {
  return keys.filter((k) => k.startsWith("shell-") && k !== current);
}

// The worker's side. Only in a service worker: tests import the functions above.
type Cache = { addAll(paths: readonly string[]): Promise<void>; match(path: string): Promise<Response | undefined> };
type Worker = {
  location: { origin: string };
  caches: { open(name: string): Promise<Cache>; keys(): Promise<string[]>; delete(name: string): Promise<boolean> };
  clients: { claim(): Promise<void> };
  skipWaiting(): Promise<void>;
  addEventListener(type: string, listener: (event: never) => void): void;
};
type Waiting = { waitUntil(p: Promise<unknown>): void };
type FetchEvent = Waiting & { request: Request; respondWith(r: Promise<Response>): void };

const scope = globalThis as unknown as Partial<Worker> & { registration?: unknown };
if (scope.registration !== undefined && scope.addEventListener && scope.caches && scope.clients && scope.location) {
  const sw = scope as Worker;
  sw.addEventListener("install", (e: Waiting) => {
    e.waitUntil(sw.caches.open(CACHE).then((c) => c.addAll(SHELL)));
  });
  sw.addEventListener("activate", (e: Waiting) => {
    e.waitUntil(
      sw.caches
        .keys()
        .then((keys) => Promise.all(staleCaches(keys, CACHE).map((k) => sw.caches.delete(k))))
        .then(() => sw.clients.claim()),
    );
  });
  // The page's "Restart" on the update pill: this worker takes over, and the page reloads.
  sw.addEventListener("message", (e: { data: unknown }) => {
    if (e.data === "skip-waiting") void sw.skipWaiting();
  });
  sw.addEventListener("fetch", (e: FetchEvent) => {
    const path = shellPath(e.request.url, sw.location.origin, e.request.method, SHELL);
    if (!path) return;
    e.respondWith(
      sw.caches
        .open(CACHE)
        .then((c) => c.match(path))
        .then((hit) => hit ?? fetch(e.request)),
    );
  });
}
