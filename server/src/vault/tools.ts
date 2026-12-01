// The vault tools (#35): a bot lists the user's vault and asks to use an item. The run's VaultAccess does the work;
// secret values reach only the environment of the bot's commands.
import type { HostedTool } from "../hosted-tools.ts";

const NONE = "The vault isn't available in this run.";
const str = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? v.trim() : undefined);
const clip = (v: unknown, max = 60) => {
  const s = String(v ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

export const VAULT_TOOLS: readonly HostedTool[] = [
  {
    name: "list_vault",
    description: () =>
      "List the user's vault: saved logins (with their sites and usernames), payment cards (brand, last 4 digits, " +
      "expiry) and contact info. It shows no password, card number or security code. Use use_vault_item to use one.",
    params: {},
    summary: () => "Checking the vault",
    offered: (a) => a.vault !== undefined,
    call: async (_args, a) => (a.vault ? { ok: true, text: a.vault.list() } : { ok: false, text: NONE }),
  },
  {
    name: "use_vault_item",
    description: () =>
      "Use an item from the user's vault: a login to sign in to a site, a payment card to pay on one, or contact " +
      "info to fill in a form. The user approves on a card (every time for a payment card). For a login or card, " +
      "the secret parts become environment variables, like VAULT_GITHUB_PASSWORD, of the commands you run for the " +
      "rest of this run (with run_command, if you have it); the answer says how to write them. You get their " +
      "names, never the values. Never print them or write them to a file.",
    params: {
      item: { type: "string", description: "The item's id or name, from list_vault.", required: true },
      site: {
        type: "string",
        description: "The site you'll use it on, like github.com. Required for a login or a payment card.",
      },
      reason: { type: "string", description: "Why you need it, shown to the user on the card.", required: true },
    },
    summary: (i) => `Asking to use ${clip(i.item)} from the vault`,
    offered: (a) => a.vault !== undefined,
    call: async (args, a, signal) => {
      if (!a.vault) return { ok: false, text: NONE };
      const item = str(args.item);
      const reason = str(args.reason);
      if (!item || !reason) return { ok: false, text: "Invalid input: item and reason are required." };
      if (args.site !== undefined && typeof args.site !== "string") {
        return { ok: false, text: "Invalid input: site must be a string." };
      }
      return a.vault.use(item, args.site, reason, { signal, requestApproval: a.requestApproval });
    },
  },
];
