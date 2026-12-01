// Run in the app by capture.mjs: applies mobile.css and adds the few phone-only controls the desktop app lacks yet.
(css) => {
  let style = document.getElementById("mobile-css");
  if (!style) {
    style = document.createElement("style");
    style.id = "mobile-css";
    document.head.appendChild(style);
  }
  style.textContent = css;

  const shell = document.querySelector(".shell");
  const header = document.querySelector(".chat-header");
  if (header && !header.querySelector(".phone-menu-button")) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "phone-menu-button";
    button.setAttribute("aria-label", "Open menu");
    button.innerHTML =
      '<svg class="icon" viewBox="0 0 16 16" width="18" height="18" fill="none" stroke="currentColor" ' +
      'stroke-width="1.4" stroke-linecap="round"><path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11"/></svg>';
    button.onclick = () => shell?.toggleAttribute("data-drawer");
    header.prepend(button);
  }
  // A tap outside the drawer closes it, as does choosing anything in it (a long press opens a menu and keeps it).
  shell?.addEventListener("click", (e) => {
    if (!shell.hasAttribute("data-drawer") || e.target.closest(".phone-menu-button")) return;
    if (!e.target.closest(".sidebar") || e.target.closest(".sidebar button")) shell.removeAttribute("data-drawer");
  });

  // A long press on a bot opens its menu: the same menu a right-click opens on the desktop.
  window.__openBotMenu = (botId) => {
    const tile = document.querySelector(`.bot-tile[data-bot-id="${botId}"]`);
    tile?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    return Boolean(tile);
  };

  // A long press on a message opens its actions as a sheet, built from the bot menu's own classes.
  window.__showMessageActions = () => {
    const scrim = document.createElement("div");
    scrim.className = "sheet-scrim";
    document.body.appendChild(scrim);
    const sheet = document.createElement("div");
    sheet.className = "bot-menu message-sheet";
    sheet.setAttribute("role", "menu");
    const reactions = ["👍", "❤️", "😂", "🎉", "🤔", "👀"]
      .map((r) => `<button type="button" class="sheet-reaction">${r}</button>`)
      .join("");
    const items = ["Reply in a thread", "Copy text", "Edit", "Delete"]
      .map((t) => `<button type="button" class="bot-menu-item" role="menuitem">${t}</button>`)
      .join("");
    sheet.innerHTML = `<div class="sheet-reactions">${reactions}</div><div class="bot-menu-separator"></div>${items}`;
    document.body.appendChild(sheet);
    return true;
  };
  // New in Phase 7: onboarding asks where the bots run, as a choice card (A/B/C keys), before the model step.
  window.__serverChoice = () => {
    const form = document.querySelector(".onboarding-form");
    if (!form) return false;
    const choice = (key, title, note) =>
      `<button type="button" class="choice"><span class="key-cap" aria-hidden="true">${key}</span>` +
      `<span><span class="server-choice-title">${title}</span><span class="server-choice-note">${note}</span></span></button>`;
    form.innerHTML =
      '<h1 class="onboarding-title">Where should your bots run?</h1>' +
      '<p class="onboarding-lead">You can change this later in Settings.</p>' +
      '<section class="card server-choice"><div class="choices">' +
      choice("A", "This computer", "Bots run here while the app is open. Nothing leaves this computer.") +
      choice("B", "My server", "Bots keep working when this device is off. Use it from your phone too.") +
      choice("C", "Scan a code", "Pair with a server another device already uses.") +
      '</div></section><div class="onboarding-actions">' +
      '<button type="button" class="button primary">Continue</button></div>';
    return true;
  };

  // New in Phase 7: the bot's computer full screen, with Take control and a screenshot, in the computer view's classes.
  window.__computerView = (inControl) => {
    const view = document.createElement("div");
    view.className = "computer-view phone-computer";
    const face = document.querySelector(".name-pill .avatar")?.outerHTML ?? "";
    view.innerHTML =
      `<div class="computer-view-top phone-computer-top">${face}<span class="phone-computer-title">Bot's computer</span>` +
      `<button type="button" class="button ${inControl ? "primary" : "secondary"} small">${inControl ? "Hand back" : "Take control"}</button>` +
      '<button type="button" class="computer-view-close" aria-label="Close"><svg class="icon" viewBox="0 0 16 16">' +
      '<path d="M4 4l8 8M12 4l-8 8"/></svg></button></div>' +
      '<div class="computer-view-screen" data-phase="settled"><div class="computer-view-desktop phone-desktop">' +
      '<div class="phone-desktop-window"><div class="phone-desktop-bar"></div><div class="phone-desktop-page">' +
      "<span></span><span></span><span></span></div></div></div></div>" +
      (inControl ? '<p class="phone-computer-note">You have control. The bot waits until you hand it back.</p>' : "");
    document.body.appendChild(view);
    return true;
  };
  return true;
};
