// The team as the UI knows it (issue 286): read once, read again after a change. `me` is null in local mode (no accounts).
import { useEffect, useSyncExternalStore } from "react";
import type { Account, TeamView } from "../../../contracts/src/index.ts";
import { call } from "../gateway.ts";

let current: TeamView | undefined;
let loading: Promise<void> | undefined;
const listeners = new Set<() => void>();

function set(next: TeamView): void {
  current = next;
  for (const l of listeners) l();
}

/** Reads the team again; a failure keeps what was known and is logged. */
export function refreshTeam(): Promise<void> {
  loading = call("team")
    .then(set)
    .catch((err: unknown) => console.warn("Couldn't read the team:", err))
    .finally(() => {
      loading = undefined;
    });
  return loading;
}

/** The team, once read; undefined until then. */
export function useTeam(): TeamView | undefined {
  const team = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
  useEffect(() => {
    if (!current && !loading) void refreshTeam();
  }, []);
  return team;
}

/** True on a gateway with more than one person: then names show on messages and sharing matters. */
export const isTeam = (team: TeamView | undefined): team is TeamView & { me: Account } =>
  !!team?.me && team.people.length > 1;

export const personOf = (team: TeamView | undefined, id: string | undefined): Account | undefined =>
  id ? team?.people.find((p) => p.id === id) : undefined;

/** One or two letters for a person's avatar. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? `${words[0]?.[0] ?? ""}${words.at(-1)?.[0] ?? ""}` : (words[0]?.slice(0, 2) ?? "");
  return letters.toUpperCase() || "?";
}

/** For tests and the review captures: set the team without asking the gateway. */
export function setTeamForTests(team: TeamView | undefined): void {
  current = team;
  for (const l of listeners) l();
}
