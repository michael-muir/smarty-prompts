// The "Updating SmartyPrompts…" window's page (#403), shown between "Restart to update" and the installer; kept
// free of Electron so it can be tested.

/** tokens.css's values, dark then light, which a test keeps in step. */
export const UPDATING_TOKENS = {
  dark: {
    surface: "#1f1f1f", // --color-surface
    text: "#f5f5f5", // --color-text
    secondary: "rgb(245 245 245 / 0.66)", // --color-text-secondary
    line: "rgb(245 245 245 / 0.06)", // --color-line
    accent: "#116dd2", // --color-accent
  },
  light: {
    surface: "#ffffff",
    text: "#121212",
    secondary: "rgb(18 18 18 / 0.66)",
    line: "rgb(18 18 18 / 0.08)",
    accent: "#116dd2",
  },
  radius: "8px", // --radius-md
} as const;

export const UPDATING_SIZE = { width: 320, height: 96 } as const;

/** The page: a title, a line and an indeterminate bar that stops moving for reduced motion. No script. */
export function updatingHtml(): string {
  const { dark: d, light: l, radius } = UPDATING_TOKENS;
  return `<!doctype html><html><head><meta charset="utf-8"><title>Updating SmartyPrompts</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
:root{--surface:${d.surface};--text:${d.text};--secondary:${d.secondary};--line:${d.line};--accent:${d.accent}}
@media (prefers-color-scheme:light){:root{--surface:${l.surface};--text:${l.text};--secondary:${l.secondary};--line:${l.line};--accent:${l.accent}}}
html,body{margin:0;height:100%;overflow:hidden;background:var(--surface);color:var(--text);font:13px system-ui,sans-serif}
main{box-sizing:border-box;height:100%;padding:20px 24px;display:flex;flex-direction:column;justify-content:center;gap:6px;
border:1px solid var(--line);border-radius:${radius};-webkit-app-region:drag}
h1{margin:0;font-size:14px;font-weight:600}
p{margin:0;color:var(--secondary)}
.bar{position:relative;height:4px;margin-top:8px;border-radius:2px;background:var(--line);overflow:hidden}
.bar::after{content:"";position:absolute;inset:0 auto 0 0;width:40%;border-radius:2px;background:var(--accent);
animation:slide 1.4s ease-in-out infinite}
@keyframes slide{from{transform:translateX(-100%)}to{transform:translateX(250%)}}
@media (prefers-reduced-motion:reduce){.bar::after{animation:none;width:100%;opacity:.5}}
</style></head><body><main role="status" aria-live="polite">
<h1>Updating SmartyPrompts…</h1><p>It opens again when the update is installed.</p>
<div class="bar" role="progressbar" aria-label="Installing the update"></div></main></body></html>`;
}
