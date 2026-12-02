// Which page may use the microphone (#36): only the app's own page, and only for audio (never camera or screen).

/** Electron's media request details, as far as this check needs them. */
export interface MediaDetails {
  mediaTypes?: readonly string[];
  requestingUrl?: string;
}

export function allowPermission(
  permission: string,
  details: MediaDetails,
  isOwnPage: (url: string) => boolean,
): boolean {
  if (permission !== "media") return false;
  const url = details.requestingUrl;
  if (!url || !isOwnPage(url)) return false;
  // Audio only: never the camera or the screen.
  const types = details.mediaTypes ?? [];
  return types.length > 0 && types.every((t) => t === "audio");
}
