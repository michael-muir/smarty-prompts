// Settings › Vault logic (#35): tabs and search, row lines, the item form both ways, and the approval card's text.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { EntryBody, VaultItem } from "../../server/src/types.ts";
import {
  emptyForm,
  formFromItem,
  formProblems,
  formToInput,
  parseExpiry,
  rowLine,
  shownItems,
  tabCount,
  vaultCardView,
} from "../src/renderer/src/vault/vault-view.ts";
import { checkCall } from "../src/shared/ipc.ts";

const base = { createdAt: 0, updatedAt: 0, grants: [] };
const ITEMS: VaultItem[] = [
  { ...base, id: "l", kind: "login", title: "GitHub", username: "pat", sites: ["github.com", "gist.github.com"] },
  {
    ...base,
    id: "c",
    kind: "card",
    title: "Travel",
    brand: "Visa",
    last4: "4242",
    expMonth: 8,
    expYear: 2031,
    holder: "Pat",
  },
  { ...base, id: "p", kind: "contact", title: "Home", name: "Pat Lee" },
];

test("vault page: tabs count, search matches, and rows say what each item is", () => {
  assert.deepEqual(
    (["all", "login", "card", "contact"] as const).map((t) => tabCount(ITEMS, t)),
    [3, 1, 1, 1],
  );
  assert.deepEqual(
    shownItems(ITEMS, "all", "gist").map((i) => i.id),
    ["l"],
    "sites are searched",
  );
  assert.deepEqual(
    shownItems(ITEMS, "all", "4242").map((i) => i.id),
    ["c"],
  );
  assert.deepEqual(
    shownItems(ITEMS, "card", "pat").map((i) => i.id),
    [],
    "the tab and the search both apply",
  );
  assert.equal(rowLine(ITEMS[0] as VaultItem), "pat · github.com +1");
  assert.equal(rowLine(ITEMS[1] as VaultItem), "Visa ending 4242 · Expires 08/31");
  assert.equal(rowLine(ITEMS[2] as VaultItem), "Pat Lee · Contact info");
});

test("vault page: the form's checks, and what it sends", () => {
  assert.deepEqual(parseExpiry("8/31"), { month: 8, year: 2031 });
  assert.deepEqual(parseExpiry("08/2031"), { month: 8, year: 2031 });
  assert.equal(parseExpiry("13/31"), undefined);

  const login = { ...emptyForm("login"), title: "GitHub", password: "pw", sites: "github.com\n gist.github.com ," };
  assert.deepEqual(formProblems(login, false), {});
  assert.match(formProblems({ ...login, password: "" }, false).password ?? "", /password/);
  assert.deepEqual(formProblems({ ...login, password: "" }, true), {}, "an edit keeps the saved password");
  assert.deepEqual(formToInput(login), {
    kind: "login",
    title: "GitHub",
    grants: [],
    username: "",
    sites: ["github.com", "gist.github.com"],
    notes: "",
    password: "pw",
  });
  assert.ok(!("password" in formToInput({ ...login, password: "" })), "an empty password isn't sent");

  const card = { ...emptyForm("card"), holder: "Pat", number: "4242 4242 4242 4242", expiry: "08/31", cvc: "737" };
  assert.deepEqual(formProblems(card, false), {});
  assert.match(formProblems({ ...card, cvc: "7" }, false).cvc ?? "", /3 or 4/);
  assert.match(
    formProblems({ ...card, number: "1234 5678 90" }, false).number ?? "",
    /12 to 19 digits/,
    "digits counted",
  );
  assert.deepEqual(formProblems({ ...card, number: "", cvc: "" }, true), {}, "an edit keeps the saved number and code");
  const half = { ...card, address: { ...card.address, line1: "1 Main St" } };
  assert.match(formProblems(half, false).address ?? "", /street, city/);
  assert.deepEqual(formToInput(card), {
    kind: "card",
    title: "",
    holder: "Pat",
    expMonth: 8,
    expYear: 2031,
    number: "4242 4242 4242 4242",
    cvc: "737",
  });

  assert.match(formProblems(emptyForm("contact"), false).contact ?? "", /at least/);
});

test("vault page: a saved item's form holds no secret", () => {
  const form = formFromItem(ITEMS[1] as VaultItem, {
    billing: { line1: "1 Main St", city: "Springfield", postalCode: "12345", country: "US" },
  });
  assert.equal(form.number, "");
  assert.equal(form.cvc, "");
  assert.equal(form.expiry, "08/31");
  assert.equal(form.address.city, "Springfield");
  const auto = formFromItem({ ...(ITEMS[1] as VaultItem), title: "Visa ending 4242" }, {});
  assert.equal(auto.title, "", "a title the gateway made follows the card");
  assert.equal(formFromItem({ ...(ITEMS[2] as VaultItem), title: "Pat Lee" }, {}).title, "");
  assert.deepEqual(formToInput(form), {
    kind: "card",
    title: "Travel",
    holder: "Pat",
    expMonth: 8,
    expYear: 2031,
    billing: { line1: "1 Main St", city: "Springfield", postalCode: "12345", country: "US" },
  });
});

test("vault page: the approval card reads as a question, and main checks what the page sends", () => {
  const body: Extract<EntryBody, { kind: "approval" }> = {
    kind: "approval",
    tool: "use_vault_item",
    summary: "Use your Visa ending 4242 on a.example? To pay. …",
    input: { item: "c", site: "a.example", question: "Use your Visa ending 4242 on a.example?", detail: "To pay." },
    state: "pending",
  };
  assert.deepEqual(vaultCardView(body), { prompt: "Use your Visa ending 4242 on a.example?", detail: "To pay." });
  assert.equal(vaultCardView({ ...body, tool: "shell" }), undefined);

  assert.equal(
    typeof checkCall("addVaultItem", [{ kind: "login", title: "A", password: "x", sites: ["a.com"] }]),
    "object",
  );
  assert.equal(typeof checkCall("addVaultItem", [{ kind: "boat", title: "A" }]), "string");
  assert.equal(
    typeof checkCall("addVaultItem", [{ kind: "login", title: "A", script: "x" }]),
    "string",
    "no other keys",
  );
  assert.equal(typeof checkCall("updateVaultItem", ["v1", { kind: "card", title: "", expMonth: 8.5 }]), "string");
  assert.equal(typeof checkCall("vaultItem", ["v1"]), "object");
});
