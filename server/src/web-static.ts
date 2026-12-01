// The web app's files at / (when WEB_DIR is set), and the versioned API prefix. Only http.ts serves them.
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import { pipeline } from "node:stream/promises";

export const API_PREFIX = "/api/v1";

/** The route a path names: `/api/v1/bots` and `/bots` are the same route. */
export function apiPath(pathname: string): string {
  if (pathname === API_PREFIX) return "/";
  return pathname.startsWith(`${API_PREFIX}/`) ? pathname.slice(API_PREFIX.length) : pathname;
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

/**
 * The file in `webDir` a request asks for, or undefined when it isn't a web file request: only GET/HEAD of `/`
 * or of a path whose last segment has a dot, never under /api/, never outside the folder.
 */
export function webFile(method: string, pathname: string, webDir: string): string | undefined {
  if (method !== "GET" && method !== "HEAD") return undefined;
  if (pathname === "/api" || pathname.startsWith("/api/")) return undefined;
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return undefined;
  }
  if (decoded.includes("\0")) return undefined;
  const last = decoded.split("/").pop() ?? "";
  const name = decoded === "/" ? "index.html" : last.includes(".") ? decoded.slice(1) : undefined;
  if (!name) return undefined;
  const root = resolve(webDir);
  const file = resolve(root, name);
  const rel = relative(root, file);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return undefined;
  return join(root, rel);
}

/** Sends the web file a request asks for. False when it isn't one, or the file isn't there: the API takes it. */
export async function serveWeb(req: IncomingMessage, res: ServerResponse, webDir: string): Promise<boolean> {
  const url = new URL(req.url ?? "/", "http://localhost");
  const method = req.method ?? "GET";
  const file = webFile(method, url.pathname, webDir);
  if (!file) return false;
  const info = await stat(file).catch(() => undefined);
  if (!info?.isFile()) return false;
  res.writeHead(200, {
    "content-type": TYPES[extname(file).toLowerCase()] ?? "application/octet-stream",
    "content-length": info.size,
    "content-security-policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:",
    "x-content-type-options": "nosniff",
    "cache-control": "no-cache",
  });
  if (method === "HEAD") {
    res.end();
    return true;
  }
  await pipeline(createReadStream(file), res);
  return true;
}
