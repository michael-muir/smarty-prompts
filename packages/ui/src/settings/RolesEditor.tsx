// The model roles editor (issue 165 UI): main model and fallbacks, the approval model and whether it answers approvals,
// and the computer-use model. Used for the account in Settings and for one bot from its panel.
import { useEffect, useId, useState } from "react";
import type { ApprovalMode, ModelRef, ModelRoles, ProviderId, ProviderSummary } from "../../../contracts/src/index.ts";
import { Row, Section, Select, Switch } from "./controls.tsx";
import {
  changeRef,
  moveRef,
  newRef,
  removeRef,
  roleProviders,
  THINKING_LEVELS,
  type Thinking,
  toRoles,
} from "./model-roles.ts";

export type RolesChange = { roles?: Partial<ModelRoles>; approvals?: ApprovalMode };

export function RolesEditor({
  roles,
  approvals,
  providers,
  emptyMain,
  onChange,
}: {
  roles: Partial<ModelRoles>;
  approvals: ApprovalMode;
  providers: readonly ProviderSummary[];
  /** What happens with no main model: the bot's own model, or the account's roles. */
  emptyMain: string;
  /** Saves a change; rejects with a reason to show. */
  onChange(change: RolesChange): Promise<void>;
}) {
  const [main, setMain] = useState<ModelRef[]>(roles.main ?? []);
  const [approval, setApproval] = useState<ModelRef | undefined>(roles.approval);
  const [computerUse, setComputerUse] = useState<ModelRef[]>(roles.computerUse ?? []);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  // What's saved changed (another window, a reload): start from it.
  useEffect(() => {
    setMain(roles.main ?? []);
    setApproval(roles.approval);
    setComputerUse(roles.computerUse ?? []);
  }, [roles]);

  const save = async (
    next: { main?: ModelRef[]; approval?: ModelRef | null; computerUse?: ModelRef[] },
    mode?: ApprovalMode,
  ) => {
    const m = next.main ?? main;
    const a = next.approval === null ? undefined : (next.approval ?? approval);
    const c = next.computerUse ?? computerUse;
    setMain(m);
    setApproval(a);
    setComputerUse(c);
    setBusy(true);
    setError(undefined);
    try {
      await onChange({
        roles: toRoles({ main: m, ...(a ? { approval: a } : {}), computerUse: c }),
        ...(mode ? { approvals: mode } : {}),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      // Back to what's saved.
      setMain(roles.main ?? []);
      setApproval(roles.approval);
      setComputerUse(roles.computerUse ?? []);
    } finally {
      setBusy(false);
    }
  };

  const first = newRef(providers);

  return (
    <>
      <Section title="Main model">
        {main.length === 0 && <Row label={emptyMain} />}
        {main.map((ref, i) => (
          <RefRow
            // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity of their own; order is the point.
            key={i}
            label={i === 0 ? "Main" : `Fallback ${i}`}
            refValue={ref}
            providers={providers}
            busy={busy}
            onChange={(change) => void save({ main: changeRef(main, i, change) })}
            onUp={i > 0 ? () => void save({ main: moveRef(main, i, -1) }) : undefined}
            onDown={i < main.length - 1 ? () => void save({ main: moveRef(main, i, 1) }) : undefined}
            onRemove={() => void save({ main: removeRef(main, i) })}
          />
        ))}
        {first && (
          <Row label="" description="If a model can't answer (busy, down, too long), the next one takes over.">
            <button
              type="button"
              className="button secondary small"
              disabled={busy}
              onClick={() => void save({ main: [...main, first] })}
            >
              {main.length ? "Add a fallback" : "Choose a main model"}
            </button>
          </Row>
        )}
      </Section>

      <Section title="Approvals">
        <Row
          label="Let a model answer approvals"
          description="It allows what's clearly safe and asks you about the rest. It never sees secrets."
          htmlFor="roles-auto"
        >
          <Switch
            id="roles-auto"
            checked={approvals === "automatic"}
            onChange={(on) => void save({}, on ? "automatic" : "ask")}
          />
        </Row>
        {approval ? (
          <RefRow
            label="Approval model"
            refValue={approval}
            providers={providers}
            busy={busy}
            onChange={(change) => {
              const next = changeRef([approval], 0, change)[0];
              if (next) void save({ approval: next });
            }}
            onRemove={() => void save({ approval: null })}
          />
        ) : (
          first && (
            <Row label="Approval model" description="None yet: approvals always ask you.">
              <button
                type="button"
                className="button secondary small"
                disabled={busy}
                onClick={() => void save({ approval: first })}
              >
                Choose
              </button>
            </Row>
          )
        )}
      </Section>

      <Section title="Computer use">
        {computerUse.map((ref, i) => (
          <RefRow
            // biome-ignore lint/suspicious/noArrayIndexKey: as above.
            key={i}
            label={i === 0 ? "Computer-use model" : `Fallback ${i}`}
            refValue={ref}
            providers={providers}
            busy={busy}
            onChange={(change) => void save({ computerUse: changeRef(computerUse, i, change) })}
            onRemove={() => void save({ computerUse: removeRef(computerUse, i) })}
          />
        ))}
        {computerUse.length === 0 && first && (
          <Row label="Computer-use model" description="Does screen work for a main model that can't see images.">
            <button
              type="button"
              className="button secondary small"
              disabled={busy}
              onClick={() => void save({ computerUse: [first] })}
            >
              Choose
            </button>
          </Row>
        )}
      </Section>
      <p className="settings-note" role="status" data-tone={error ? "error" : undefined}>
        {error ?? "Roles apply to bots on API models; Claude Code, Codex and Cursor bots use their own."}
      </p>
    </>
  );
}

function RefRow({
  label,
  refValue,
  providers,
  busy,
  onChange,
  onUp,
  onDown,
  onRemove,
}: {
  label: string;
  refValue: ModelRef;
  providers: readonly ProviderSummary[];
  busy: boolean;
  onChange(change: { provider?: ProviderId; model?: string; thinking?: Thinking | "" }): void;
  onUp?: () => void;
  onDown?: () => void;
  onRemove(): void;
}) {
  const id = useId();
  const [model, setModel] = useState(refValue.model);
  useEffect(() => setModel(refValue.model), [refValue.model]);
  // Every provider by name; one without a key can't be picked, but a saved row on it still reads right.
  const usable = roleProviders(providers);
  const options = providers.map((p) => ({
    value: p.id,
    label: p.label,
    disabled: p.id !== refValue.provider && !usable.includes(p),
  }));
  if (!providers.some((p) => p.id === refValue.provider))
    options.unshift({ value: refValue.provider, label: refValue.provider, disabled: false });
  return (
    <Row label={label} htmlFor={id}>
      <div className="settings-inline roles-row">
        <Select<ProviderId>
          id={id}
          value={refValue.provider}
          options={options}
          disabled={busy}
          onChange={(provider) => onChange({ provider })}
        />
        <input
          className="settings-input"
          aria-label={`${label}: model name`}
          value={model}
          placeholder="Default model"
          spellCheck={false}
          disabled={busy}
          onChange={(e) => setModel(e.target.value)}
          onBlur={() => model.trim() !== refValue.model && onChange({ model })}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
        />
        <Select
          id={`${id}-thinking`}
          value={refValue.thinking ?? ""}
          label={`${label}: thinking`}
          options={THINKING_LEVELS}
          disabled={busy}
          onChange={(thinking) => onChange({ thinking: thinking as Thinking | "" })}
        />
        {onUp && (
          <button
            type="button"
            className="button secondary small"
            aria-label={`Move ${label} up`}
            disabled={busy}
            onClick={onUp}
          >
            Up
          </button>
        )}
        {onDown && (
          <button
            type="button"
            className="button secondary small"
            aria-label={`Move ${label} down`}
            disabled={busy}
            onClick={onDown}
          >
            Down
          </button>
        )}
        <button
          type="button"
          className="button secondary small"
          aria-label={`Remove ${label}`}
          disabled={busy}
          onClick={onRemove}
        >
          Remove
        </button>
      </div>
    </Row>
  );
}
