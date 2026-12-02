// Teach a task (#261): the "Recording" pill's page, kept free of Electron so it can be tested.
/** The pill's colors and shape: tokens.css's dark values, which a test keeps in step. */
export const INDICATOR_TOKENS = {
  surface: "#1f1f1f", // --color-surface
  text: "#f5f5f5", // --color-text
  line: "rgb(245 245 245 / 0.1)", // --color-line-strong
  danger: "#cf2b35", // --color-danger
  focus: "#4d9bff", // --color-focus-ring
  radius: "22px", // --radius-composer
} as const;

export const STOP_URL = "smarty-teach://stop";
export const INDICATOR_SIZE = { width: 210, height: 44 } as const;

/** Seconds as m:ss. */
export const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

/** The pill's page. Stop is a link the window catches, so the page needs no preload and no API. */
export function indicatorHtml(): string {
  const t = INDICATOR_TOKENS;
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
html,body{margin:0;height:100%;background:transparent;overflow:hidden;font:500 13px system-ui,sans-serif;color:${t.text}}
.pill{box-sizing:border-box;height:100%;display:flex;align-items:center;gap:8px;padding:0 6px 0 14px;
background:${t.surface};border:1px solid ${t.line};border-radius:${t.radius};-webkit-app-region:drag}
.dot{width:10px;height:10px;border-radius:50%;background:${t.danger};animation:pulse 1.6s ease-in-out infinite}
@keyframes pulse{50%{opacity:.35}}
@media (prefers-reduced-motion:reduce){.dot{animation:none}}
.time{font-variant-numeric:tabular-nums;opacity:.66;flex:1}
a{-webkit-app-region:no-drag;color:${t.text};text-decoration:none;background:${t.danger};border-radius:${t.radius};padding:6px 12px}
a:focus-visible{outline:2px solid ${t.focus};outline-offset:2px}
</style></head><body><div class="pill" role="status" aria-label="Recording the screen">
<span class="dot"></span><span>Recording</span><span class="time" id="t">0:00</span>
<a href="${STOP_URL}">Stop</a></div></body></html>`;
}
