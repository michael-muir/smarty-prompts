// What the share switch says about a bot's secrets (issue 308): sharing a bot shares the keys it was given.

/** "2 secrets", "1 secret". */
export const secretsLabel = (count: number): string => (count === 1 ? "1 secret" : `${count} secrets`);

/** The note under the switch, or undefined when the bot holds no secrets. */
export function secretsNote(count: number | undefined, shared: boolean): string | undefined {
  if (!count) return undefined;
  return shared
    ? `It holds ${secretsLabel(count)}, which the team's runs can use.`
    : `It holds ${secretsLabel(count)}. Sharing it lets the team's runs use them.`;
}

/** The confirm step before sharing, or undefined when there's nothing to warn about. */
export function shareConfirmText(botName: string, count: number | undefined): string | undefined {
  if (!count) return undefined;
  const them = count === 1 ? "it" : "them";
  return `${botName} holds ${secretsLabel(count)} it was given in chat. Once shared, everyone on the team can chat with ${botName}, and its runs can use ${them}. The secrets stay with the bot, and nobody can read their values.`;
}
