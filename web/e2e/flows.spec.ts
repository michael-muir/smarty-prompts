// The web app's core flows (issue 175), in every engine and at every width: sign in, chat, a bot's panel, Settings,
// an approval card, sign out. Nothing the page does may break the gateway's CSP.
import { expect, type Page, test } from "@playwright/test";
import { ACCOUNT } from "./setup.ts";

function watchCsp(page: Page): string[] {
  const violations: string[] = [];
  page.on("console", (msg) => {
    if (/Content[- ]Security[- ]Policy|CSP/i.test(msg.text())) violations.push(msg.text());
  });
  return violations;
}

async function signIn(page: Page) {
  await page.goto("/");
  await page.getByLabel("Name").fill(ACCOUNT.name);
  await page.getByLabel("Password").fill(ACCOUNT.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByPlaceholder("Message Nova")).toBeVisible();
}

const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) < 640;

/** The rail's buttons: on a phone, in the drawer. */
async function rail(page: Page) {
  if (isPhone(page)) await page.getByRole("button", { name: "Open menu" }).click();
}

test("a wrong password is refused with a plain message", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Name").fill(ACCOUNT.name);
  await page.getByLabel("Password").fill("not the password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toContainText("don't match");
});

test("sign in, chat with a bot, open its panel and Settings, sign out", async ({ page }, info) => {
  // One gateway for every project: each says something of its own.
  const said = `hello from ${info.project.name}`;
  const csp = watchCsp(page);
  await signIn(page);

  const box = page.getByPlaceholder("Message Nova");
  await box.fill(said);
  await box.press("Enter");
  await expect(page.getByText(`Nova here. You said: ${said}`)).toBeVisible();

  await page.locator(".name-pill").click();
  await expect(page.locator("#bot-panel")).toBeVisible();
  await page.keyboard.press("Escape");

  await rail(page);
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");

  expect(csp).toEqual([]);

  const out = await page.request.post("/api/v1/auth/sign-out", { headers: { "x-smartyprompts": "1" } });
  expect(out.status()).toBe(204);
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
});

test("an approval card is answered from the browser", async ({ page }) => {
  await signIn(page);
  const box = page.getByPlaceholder("Message Nova");
  const done = page.getByText("Done. The command printed hello.");
  // The earlier projects' answers stream in first: count once the transcript has settled.
  let before = -1;
  for (let now = await done.count(); now !== before; now = await done.count()) {
    before = now;
    await page.waitForTimeout(750);
  }
  await box.fill("/tool");
  await box.press("Enter");
  await page.getByRole("button", { name: "Allow", exact: true }).last().click();
  await expect(done).toHaveCount(before + 1);
});

test("the app installs: manifest, icons and a service worker", async ({ page, browserName }) => {
  await signIn(page);
  const manifest = await page.request.get("/manifest.webmanifest");
  expect(manifest.ok()).toBe(true);
  expect((await manifest.json()).display).toBe("standalone");
  expect(manifest.headers()["content-security-policy"]).toContain("default-src 'self'");
  const page0 = await page.request.get("/");
  expect(page0.headers()["content-security-policy"]).toContain("default-src 'self'");
  // No inline script: every <script> loads a same-origin file.
  expect(await page0.text()).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/);
  // Every engine here supports service workers on http://127.0.0.1 (a secure context).
  const registered = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    return reg.active?.scriptURL ?? "";
  });
  expect(registered, browserName).toContain("/sw.js");
});

test("join a team from an invite link (#286): the link opens sign-up, then the shared bot", async ({
  page,
  browser,
}, info) => {
  await signIn(page);
  const changes = { "x-smartyprompts": "1" };
  // The owner shares Nova and makes a link, as Settings › Team does.
  await page.request.put("/api/v1/bots/nova/sharing", { headers: changes, data: { visibility: "team" } });
  const made = await page.request.post("/api/v1/team/invites", { headers: changes });
  expect(made.status()).toBe(201);
  const { url } = (await made.json()) as { url: string };
  const link = new URL(url);

  // Someone else, in their own browser.
  const other = await browser.newContext({ viewport: page.viewportSize() });
  try {
    const them = await other.newPage();
    const csp = watchCsp(them);
    await them.goto(`/${link.hash}`);
    await expect(them.getByRole("heading", { name: "Join the team" })).toBeVisible();
    await them.getByLabel("Name").fill(`Bo ${info.project.name}`);
    await them.getByLabel("Password").fill("another long password");
    await them.getByRole("button", { name: "Join" }).click();
    await expect(them.getByPlaceholder("Message Nova")).toBeVisible();
    // The token left the address bar, and the link is spent.
    expect(new URL(them.url()).hash).toBe("");
    const again = await other.request.post("/api/v1/auth/invite", {
      headers: changes,
      data: { token: link.hash.replace("#join=", "") },
    });
    expect((await again.json()).open).toBe(false);
    expect(csp).toEqual([]);
  } finally {
    await other.close();
  }
});
