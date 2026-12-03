// A run's view of the vault (#35), for the vault tools: a list without secrets, and using an item after the user
// approves (or a standing grant allows). Secret fields go to the run's environment only, never into an answer.

import { type DataOwner, owns } from "../teams/owner.ts";
import type { VaultAccess, VaultItem } from "../types.ts";
import { addressLine, siteHost, type VaultStore } from "./store.ts";

const KIND_WORDS = { login: "login", card: "payment card", contact: "contact info" } as const;

const clip = (text: string, max = 200) => {
  const s = text.replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

const expiry = (i: VaultItem) => `${String(i.expMonth ?? 0).padStart(2, "0")}/${String(i.expYear ?? 0).slice(-2)}`;

/** One item in words for the model: never a password, number, code, email, phone or address. */
export function itemLine(i: VaultItem): string {
  switch (i.kind) {
    case "login":
      return `- "${i.title}" (id ${i.id}): login${i.username ? ` for ${i.username}` : ""}${
        i.sites?.length ? ` on ${i.sites.join(", ")}` : ""
      }`;
    case "card":
      return `- "${i.title}" (id ${i.id}): payment card, ${i.brand} ending ${i.last4}, expires ${expiry(i)}`;
    case "contact":
      return `- "${i.title}" (id ${i.id}): contact info${i.name ? ` for ${i.name}` : ""}`;
  }
}

/** The part of a variable name from an item's title: GITHUB from "GitHub", WORK_EMAIL from "Work email". */
export function slugOf(title: string): string {
  const s = title
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 24)
    .replace(/_+$/, "");
  return s === "" ? "ITEM" : /^[0-9]/.test(s) ? `I${s}` : s;
}

/** How the run's commands are written: PowerShell reads a variable as $env:NAME; Claude runs them with run_command. */
export interface VaultShell {
  powershell: boolean;
  /** The tool whose commands get the values, when only one does (Claude's run_command, not its own Bash). */
  via?: string;
}

/** Where a value is, in words the model can act on. */
function whereIs(names: string[], shell: VaultShell): string {
  const refs = names.map((n) => (shell.powershell ? `$env:${n}` : `$${n}`));
  const commands = shell.via ? `commands you run with ${shell.via}` : "commands you run";
  return `${refs.join(" and ")} in the ${commands}`;
}

/**
 * The vault for one run of one bot. `grantRun` adds approved values to the run's environment (and so to what's
 * redacted); they last until the run ends.
 */
export function vaultAccess(
  store: VaultStore,
  botId: string,
  grantRun: (vars: Readonly<Record<string, string>>) => void,
  shell: VaultShell = { powershell: false },
  owner?: DataOwner,
): VaultAccess {
  // On a team a run sees only the vault of the person who started it (#285).
  const mine = (item: VaultItem | undefined) => (item && owns(owner, item.personId) ? item : undefined);
  const items = () => store.list().filter((i) => owns(owner, i.personId));
  const find = (ref: string) => {
    const want = ref.trim().toLowerCase();
    return mine(store.get(ref.trim())) ?? items().find((i) => i.title.toLowerCase() === want);
  };
  // Each item's variable prefix in this run, so two items with one slug don't share variables.
  const prefixes = new Map<string, string>();
  const prefixFor = (item: VaultItem) => {
    const had = prefixes.get(item.id);
    if (had) return had;
    const base = `VAULT_${slugOf(item.title)}`;
    const taken = new Set(prefixes.values());
    let prefix = base;
    for (let n = 2; taken.has(prefix); n++) prefix = `${base}_${n}`;
    prefixes.set(item.id, prefix);
    return prefix;
  };

  return {
    list: () => {
      const list = items();
      if (list.length === 0) return "The user's vault is empty. They can add items in Settings › Vault.";
      return list.map(itemLine).join("\n");
    },

    use: async (ref, rawSite, reason, opts) => {
      const item = find(ref);
      if (!item) {
        return {
          ok: false,
          text: `There's no vault item "${clip(ref, 60)}". Call list_vault to see what's saved.`,
        };
      }
      const site = rawSite === undefined || rawSite.trim() === "" ? undefined : siteHost(rawSite);
      if (rawSite !== undefined && rawSite.trim() !== "" && !site) {
        return {
          ok: false,
          text: `"${clip(rawSite, 60)}" isn't a web address. Give the site's host, like github.com.`,
        };
      }
      if (item.kind !== "contact" && !site) {
        return { ok: false, text: `Say which site you'll use the ${KIND_WORDS[item.kind]} on, like github.com.` };
      }

      // A standing grant covers a login only on its saved sites: anywhere else, the user is asked.
      const granted =
        item.grants.includes(botId) &&
        (item.kind === "contact" || (item.kind === "login" && site !== undefined && (item.sites ?? []).includes(site)));
      if (!granted) {
        const q = question(item, site, reason, { notes: store.secretsOf(item.id).notes !== undefined });
        const decision = await opts.requestApproval(
          {
            tool: "use_vault_item",
            summary: `${q.prompt} ${q.detail}`,
            input: { item: item.id, site: site ?? "", question: q.prompt, detail: q.detail },
          },
          opts.signal,
        );
        if (!decision.allow) {
          const why = decision.reason.trim();
          return { ok: false, text: `The user said no${why ? `: ${why}` : "."} Nothing from the vault was shared.` };
        }
      }
      // The item may have been changed or deleted while the card waited.
      const now = mine(store.get(item.id));
      if (!now) return { ok: false, text: "That item was deleted from the vault. Nothing was shared." };
      const secrets = store.secretsOf(now.id);
      const prefix = prefixFor(now);
      switch (now.kind) {
        case "login": {
          if (!secrets.password) return { ok: false, text: "That login has no saved password." };
          grantRun({ [`${prefix}_PASSWORD`]: secrets.password });
          return {
            ok: true,
            text: [
              `You can use the login "${now.title}" on ${site} for the rest of this run.`,
              now.username ? `Username: ${now.username}` : "It has no username saved.",
              `The password is in ${whereIs([`${prefix}_PASSWORD`], shell)}. Never print it or write it to a file.`,
              secrets.notes ? `Notes: ${secrets.notes}` : undefined,
              site && now.sites?.length && !now.sites.includes(site)
                ? `It's saved for ${now.sites.join(", ")}, not ${site}.`
                : undefined,
            ]
              .filter(Boolean)
              .join("\n"),
          };
        }
        case "card": {
          if (!secrets.number || !secrets.cvc) return { ok: false, text: "That card's details are missing." };
          grantRun({ [`${prefix}_NUMBER`]: secrets.number, [`${prefix}_CVC`]: secrets.cvc });
          return {
            ok: true,
            text: [
              `You can use the ${now.brand} card ending ${now.last4} on ${site} for the rest of this run.`,
              `Name on the card: ${now.holder}. Expires ${expiry(now)} (month ${now.expMonth}, year ${now.expYear}).`,
              secrets.billing ? `Billing address: ${addressLine(secrets.billing)}` : "No billing address is saved.",
              `The number and security code are in ${whereIs([`${prefix}_NUMBER`, `${prefix}_CVC`], shell)}. ` +
                "Never print them or write them to a file. Ask again for each purchase.",
            ].join("\n"),
          };
        }
        case "contact":
          return {
            ok: true,
            text: [
              `Contact info "${now.title}":`,
              now.name ? `Name: ${now.name}` : undefined,
              secrets.email ? `Email: ${secrets.email}` : undefined,
              secrets.phone ? `Phone: ${secrets.phone}` : undefined,
              secrets.address ? `Address: ${addressLine(secrets.address)}` : undefined,
            ]
              .filter(Boolean)
              .join("\n"),
          };
      }
    },
  };
}

/** The approval card's question, and under it the bot's reason and what it will get. */
export function question(
  item: VaultItem,
  site: string | undefined,
  reason: string,
  saved: { notes?: boolean } = {},
): { prompt: string; detail: string } {
  const why = clip(reason) || "No reason given.";
  switch (item.kind) {
    case "login": {
      const elsewhere = site && item.sites?.length && !item.sites.includes(site) ? " (not one of its saved sites)" : "";
      return {
        prompt: `Use your login "${item.title}"${item.username ? ` (${item.username})` : ""} on ${site}${elsewhere}?`,
        detail: `${why} The bot's commands get the password; the AI never sees it${
          saved.notes ? ", but it does see the login's notes." : "."
        }`,
      };
    }
    case "card":
      return {
        prompt: `Use your ${item.brand} ending ${item.last4} on ${site}?`,
        detail:
          `${why} The bot's commands get the number and security code for this run; the AI sees the name, expiry ` +
          "and billing address.",
      };
    case "contact":
      return {
        prompt: `Share your contact info "${item.title}"?`,
        detail: `${why} The AI sees its name, email, phone and address.`,
      };
  }
}
