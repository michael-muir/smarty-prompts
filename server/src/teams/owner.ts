// Whose personal data a request or a run uses (#285): memory, vault items and connected apps belong to one person.

/**
 * A person whose data is in use. Undefined means local mode (no accounts): everything, as before teams.
 * `teamOwner`: the team's owner also owns every record saved before teams (one with no personId).
 */
export type DataOwner = { id: string; teamOwner: boolean } | undefined;

/** Whether a record saved by `personId` (undefined: from before teams) is `owner`'s. */
export function owns(owner: DataOwner, personId: string | undefined): boolean {
  if (!owner) return true;
  return personId === undefined ? owner.teamOwner : personId === owner.id;
}

/**
 * Whether `owner`'s runs may use a gateway-wide connection (#309): Composio, Pipedream, API sources and Google or
 * Microsoft connections are the team owner's, and reach everyone else's runs only when shared with the team.
 */
export const usesConnection = (owner: DataOwner, shared: boolean | undefined): boolean =>
  !owner || owner.teamOwner || shared === true;

/** The personId to save on a new record: none in local mode. */
export const savedBy = (owner: DataOwner): { personId?: string } => (owner ? { personId: owner.id } : {});

/**
 * The key a person's mailboxes are stored under (#280, #285). Mailboxes from before teams, and in local mode, are
 * under "owner", which is the team owner's; everyone else's are under their account id.
 */
export const mailboxKey = (owner: DataOwner): string => (!owner || owner.teamOwner ? "owner" : owner.id);

/** The data owner for a person id, given the team's owner; undefined (local mode) when there's no team. */
export function dataOwner(personId: string | undefined, teamOwnerId: string | undefined): DataOwner {
  if (teamOwnerId === undefined) return undefined;
  const id = personId ?? teamOwnerId;
  return { id, teamOwner: id === teamOwnerId };
}
