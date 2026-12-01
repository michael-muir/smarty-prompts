// What Settings › Vault shows and sends (#35): tabs, search, row lines, the item form, and the approval card's text.
import type {
  EntryBody,
  VaultAddress,
  VaultDetails,
  VaultInput,
  VaultItem,
  VaultKind,
} from "../../../../../server/src/types.ts";

export type VaultTab = "all" | VaultKind;

export const TABS: readonly { id: VaultTab; label: string }[] = [
  { id: "all", label: "All" },
  { id: "login", label: "Logins" },
  { id: "card", label: "Payments" },
  { id: "contact", label: "Contacts" },
];

export const KIND_LABELS: Record<VaultKind, string> = {
  login: "Login",
  card: "Payment card",
  contact: "Contact info",
};

export const tabCount = (items: readonly VaultItem[], tab: VaultTab): number =>
  tab === "all" ? items.length : items.filter((i) => i.kind === tab).length;

/** The items on a tab that match the search: title, username, sites, card brand and digits, contact name. */
export function shownItems(items: readonly VaultItem[], tab: VaultTab, query: string): VaultItem[] {
  const q = query.trim().toLowerCase();
  return items.filter(
    (i) =>
      (tab === "all" || i.kind === tab) &&
      (q === "" ||
        [i.title, i.username, ...(i.sites ?? []), i.brand, i.last4, i.name].some((f) => f?.toLowerCase().includes(q))),
  );
}

const expiry = (i: VaultItem) => `${String(i.expMonth ?? 0).padStart(2, "0")}/${String(i.expYear ?? 0).slice(-2)}`;

/** The line under an item's title. */
export function rowLine(i: VaultItem): string {
  switch (i.kind) {
    case "login": {
      const sites = i.sites ?? [];
      const where = sites.length === 0 ? "" : sites.length === 1 ? sites[0] : `${sites[0]} +${sites.length - 1}`;
      return [i.username, where].filter(Boolean).join(" · ") || "Login";
    }
    case "card":
      return `${i.brand} ending ${i.last4} · Expires ${expiry(i)}`;
    case "contact":
      return i.name && i.name !== i.title ? `${i.name} · Contact info` : "Contact info";
  }
}

/** The item form's fields, as typed. Secret fields start empty on an edit: typing replaces the saved value. */
export interface VaultForm {
  kind: VaultKind;
  title: string;
  grants: string[];
  username: string;
  password: string;
  sites: string;
  notes: string;
  holder: string;
  number: string;
  /** MM/YY. */
  expiry: string;
  cvc: string;
  /** The billing address (card) or the address (contact). */
  address: AddressForm;
  name: string;
  email: string;
  phone: string;
}

export interface AddressForm {
  line1: string;
  line2: string;
  city: string;
  region: string;
  postalCode: string;
  country: string;
}

const emptyAddress = (): AddressForm => ({ line1: "", line2: "", city: "", region: "", postalCode: "", country: "" });

export const emptyForm = (kind: VaultKind): VaultForm => ({
  kind,
  title: "",
  grants: [],
  username: "",
  password: "",
  sites: "",
  notes: "",
  holder: "",
  number: "",
  expiry: "",
  cvc: "",
  address: emptyAddress(),
  name: "",
  email: "",
  phone: "",
});

const addressForm = (a: VaultAddress | undefined): AddressForm =>
  a
    ? {
        line1: a.line1,
        line2: a.line2 ?? "",
        city: a.city,
        region: a.region ?? "",
        postalCode: a.postalCode,
        country: a.country,
      }
    : emptyAddress();

/** The title the gateway gives an item saved without one. */
export const defaultTitle = (i: VaultItem): string | undefined =>
  i.kind === "card" ? `${i.brand} ending ${i.last4}` : i.kind === "contact" ? i.name?.slice(0, 60).trim() : undefined;

/** The form for editing a saved item: what lists and details show; never a secret. */
export function formFromItem(i: VaultItem, d: VaultDetails): VaultForm {
  return {
    ...emptyForm(i.kind),
    // A title the gateway made (a card's "Visa ending 4242", a contact's name) stays empty, so it follows the card
    // or the name when they change.
    title: i.title === defaultTitle(i) ? "" : i.title,
    grants: [...i.grants],
    username: i.username ?? "",
    sites: (i.sites ?? []).join("\n"),
    notes: d.notes ?? "",
    holder: i.holder ?? "",
    expiry: i.expMonth && i.expYear ? expiry(i) : "",
    address: addressForm(i.kind === "card" ? d.billing : d.address),
    name: i.name ?? "",
    email: d.email ?? "",
    phone: d.phone ?? "",
  };
}

const addressStarted = (a: AddressForm) => Object.values(a).some((v) => v.trim() !== "");

/** MM/YY or MM/YYYY as a month and a four-digit year; undefined when it isn't one. */
export function parseExpiry(text: string): { month: number; year: number } | undefined {
  const m = /^\s*(\d{1,2})\s*\/\s*(\d{2}|\d{4})\s*$/.exec(text);
  if (!m) return undefined;
  const month = Number(m[1]);
  const year = Number(m[2]) < 100 ? 2000 + Number(m[2]) : Number(m[2]);
  return month >= 1 && month <= 12 ? { month, year } : undefined;
}

export type FormProblems = Partial<
  Record<"title" | "password" | "number" | "expiry" | "cvc" | "address" | "contact" | "holder", string>
>;

/** What's wrong with the form, field by field; the gateway checks the rest (the card number's digits, expiry). */
export function formProblems(f: VaultForm, editing: boolean): FormProblems {
  const out: FormProblems = {};
  if (f.kind === "login") {
    if (f.title.trim() === "") out.title = "Give the login a name.";
    if (!editing && f.password === "") out.password = "Give the password.";
  }
  if (f.kind === "card") {
    if (f.holder.trim() === "") out.holder = "Give the name on the card.";
    if (!editing || f.number !== "") {
      const digits = f.number.replace(/[ -]/g, "");
      if (!/^\d{12,19}$/.test(digits)) out.number = "Give the card number: 12 to 19 digits.";
    }
    if (!parseExpiry(f.expiry)) out.expiry = "Give the expiry as MM/YY.";
    if ((!editing || f.cvc !== "") && !/^\d{3,4}$/.test(f.cvc.trim())) out.cvc = "3 or 4 digits.";
  }
  if (f.kind === "contact") {
    if (![f.name, f.email, f.phone].some((v) => v.trim() !== "") && !addressStarted(f.address)) {
      out.contact = "Give at least a name, email, phone or address.";
    }
  }
  if ((f.kind === "card" || f.kind === "contact") && addressStarted(f.address)) {
    const a = f.address;
    if ([a.line1, a.city, a.postalCode, a.country].some((v) => v.trim() === "")) {
      out.address = "Give the street, city, postal code and country, or leave the address empty.";
    }
  }
  return out;
}

const addressOf = (a: AddressForm): VaultAddress => ({
  line1: a.line1.trim(),
  ...(a.line2.trim() ? { line2: a.line2.trim() } : {}),
  city: a.city.trim(),
  ...(a.region.trim() ? { region: a.region.trim() } : {}),
  postalCode: a.postalCode.trim(),
  country: a.country.trim(),
});

/** What the form sends: secret fields only when typed, so an edit keeps the saved ones. */
export function formToInput(f: VaultForm): VaultInput {
  const base = { kind: f.kind, title: f.title.trim() };
  switch (f.kind) {
    case "login":
      return {
        ...base,
        grants: f.grants,
        username: f.username.trim(),
        sites: f.sites
          .split(/[\n,]/)
          .map((s) => s.trim())
          .filter(Boolean),
        notes: f.notes,
        ...(f.password !== "" ? { password: f.password } : {}),
      };
    case "card": {
      const exp = parseExpiry(f.expiry);
      return {
        ...base,
        holder: f.holder.trim(),
        ...(exp ? { expMonth: exp.month, expYear: exp.year } : {}),
        ...(f.number.trim() !== "" ? { number: f.number.trim() } : {}),
        ...(f.cvc.trim() !== "" ? { cvc: f.cvc.trim() } : {}),
        ...(addressStarted(f.address) ? { billing: addressOf(f.address) } : {}),
      };
    }
    case "contact":
      return {
        ...base,
        grants: f.grants,
        name: f.name.trim(),
        email: f.email.trim(),
        phone: f.phone.trim(),
        ...(addressStarted(f.address) ? { address: addressOf(f.address) } : {}),
      };
  }
}

/** A use_vault_item approval card (#35) as its question and what the bot will get; else undefined. */
export function vaultCardView(
  body: Extract<EntryBody, { kind: "approval" }>,
): { prompt: string; detail: string } | undefined {
  if (body.tool !== "use_vault_item") return undefined;
  const { question, detail } = body.input;
  return typeof question === "string" && typeof detail === "string"
    ? { prompt: question, detail }
    : { prompt: body.summary, detail: "" };
}
