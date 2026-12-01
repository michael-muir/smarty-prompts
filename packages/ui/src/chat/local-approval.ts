// What an approval card about the user's own computer (issue 31) says: its question, and the "Always allow" choice
// with the rule it would make. Apart from React so it can be tested.

import { describeAction, LOCAL_TOOL, suggestRule } from "../../../../server/src/local/rules.ts";
import { isLocalCard } from "../../../contracts/src/gateway-calls.ts";
import type { EntryBody, LocalCardInput } from "../../../contracts/src/index.ts";

type Approval = Extract<EntryBody, { kind: "approval" }>;

export interface LocalCardView {
  card: LocalCardInput;
  prompt: string;
  /** What Allow will do, written here from the action (not the gateway's summary, which could say otherwise). */
  detail: string;
  /** The "Always allow" choice's label; none when nothing sensible can be remembered (a link to open). */
  always?: string;
}

/** The local card's view, or undefined for any other approval. */
export function localCardView(body: Approval, botName: string): LocalCardView | undefined {
  if (body.tool !== LOCAL_TOOL || !isLocalCard(body.input)) return undefined;
  const card = body.input;
  const rule = suggestRule("", card.local, card.machine);
  const prompt = `Allow ${botName} to do this on ${card.machine.name}?`;
  const detail = describeAction(card.local, card.machine.name);
  if (!rule?.match) return { card, prompt, detail };
  const where = rule.match;
  const always = {
    exec: `Always allow ${where} for ${botName}`,
    upload: `Always let ${botName} copy files from ${where}`,
    download: `Always let ${botName} save files to ${where}`,
    list: `Always let ${botName} list ${where}`,
    open: `Always let ${botName} open files in ${where}`,
  }[rule.kind];
  return { card, prompt, detail, always };
}
