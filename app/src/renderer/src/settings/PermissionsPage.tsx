// Settings › Permissions (issue 31): the standing rules for acting on this computer, kept on it. Each can be removed,
// and a removal applies to the next request. Laid out after the reference (reference/screens/23-settings-Permissions.png).
import { useCallback, useEffect, useState } from "react";
import type { LocalGrants } from "../../../../../server/src/types.ts";
import { call } from "../gateway.ts";
import { Row, Section } from "./controls.tsx";
import { EMPTY_NEVER, EMPTY_RULES, type RuleRow, ruleLists } from "./permissions.ts";

export function PermissionsPage() {
  const [grants, setGrants] = useState<LocalGrants>();
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState<string>();

  useEffect(() => {
    let live = true;
    const fail = (err: unknown) => live && setProblem(err instanceof Error ? err.message : String(err));
    call("localGrants").then((g) => live && setGrants(g), fail);
    call("listBots").then((bots) => live && setNames(new Map(bots.map((b) => [b.id, b.name]))), fail);
    return () => {
      live = false;
    };
  }, []);

  const remove = useCallback((id: string) => {
    setBusy(id);
    setProblem(undefined);
    call("removeLocalRule", id)
      .then(setGrants, (err: unknown) => setProblem(err instanceof Error ? err.message : String(err)))
      .finally(() => setBusy(undefined));
  }, []);

  const lists = grants ? ruleLists(grants, names) : undefined;
  return (
    <>
      <Section title="Allow without asking">
        <Rules rows={lists?.allow} empty={EMPTY_RULES} busy={busy} remove={remove} />
      </Section>
      <Section title="Never allow">
        <Rules rows={lists?.never} empty={EMPTY_NEVER} busy={busy} remove={remove} />
      </Section>
      {problem && (
        <p className="settings-note" role="status" data-tone="error">
          {problem}
        </p>
      )}
    </>
  );
}

function Rules({
  rows,
  empty,
  busy,
  remove,
}: {
  rows: RuleRow[] | undefined;
  empty: string;
  busy: string | undefined;
  remove(id: string): void;
}) {
  if (!rows) return <Row label="Loading…" />;
  if (!rows.length) return <Row label={empty} />;
  return rows.map((r) => (
    <Row key={r.id} label={`${r.who}: ${r.what}`} description={r.made}>
      <button
        type="button"
        className="button secondary small"
        disabled={busy !== undefined}
        aria-label={`Remove: ${r.who}, ${r.what}`}
        onClick={() => remove(r.id)}
      >
        Remove
      </button>
    </Row>
  ));
}
