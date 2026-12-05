// Settings › Connected apps, more sources (issues 171-173): an OpenAPI or GraphQL API, the Composio and Pipedream
// catalogs' keys, finding and connecting their apps, and which bots may use each connection. Keys go to the gateway
// and are never shown back.
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from "react";
import type {
  ConnectStepView,
  IntegrationCatalog,
  IntegrationConnection,
  IntegrationSource,
  IntegrationSources,
} from "../../../client/src/gateway-client.ts";
import type { PublicBot } from "../../../contracts/src/index.ts";
import { call } from "../gateway.ts";
import { Row, Section, Select, Switch } from "../settings/controls.tsx";
import { useTeam } from "../team/team-state.ts";
import {
  type ApiForm,
  AUTH_CHOICES,
  apiFormRequest,
  botsText,
  catalogCountText,
  connectLabel,
  deviceCodeText,
  EMPTY_API_FORM,
  EMPTY_OWN_APP_FORM,
  GROUP_LABELS,
  isConnectable,
  isLoopbackRedirect,
  isOwnApp,
  OWN_APP_SETUP,
  type OwnAppForm,
  type OwnAppService,
  ownAppRequest,
  ownAppSteps,
  ownAppText,
  pipedreamRequest,
  shareText,
  showsShareSwitch,
  sourceLabel,
  stepText,
  toggleBot,
} from "./integrations-view.ts";

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
type Note = { tone: "ok" | "error"; text: string; url?: string } | undefined;

/** Whether a service's sign-in can use a device code here (issue 306): on a server, where the service offers one. */
function offersCode(sources: IntegrationSources, service: OwnAppService): boolean {
  const info = sources.signIn;
  return !!info && info.deviceCode.includes(service) && !isLoopbackRedirect(info.redirects[service]);
}

/**
 * A device-code sign-in (issue 306): starts it, shows the code, and checks every few seconds until it's done. Stops
 * checking when the page goes.
 */
function useDeviceSignIn(onDone: () => void) {
  const [note, setNote] = useState<Note>();
  const timer = useRef<ReturnType<typeof setInterval>>(undefined);
  useEffect(() => () => clearInterval(timer.current), []);
  const start = async (service: OwnAppService, id: string) => {
    clearInterval(timer.current);
    try {
      const code = await call("startDeviceSignIn", service, id);
      setNote({ tone: "ok", text: deviceCodeText(code), url: code.verificationUri });
      timer.current = setInterval(() => {
        call("deviceSignInStatus", service, id).then(
          (s) => {
            if (s.status === "waiting") return;
            clearInterval(timer.current);
            setNote({ tone: s.status === "done" ? "ok" : "error", text: s.message ?? "The sign-in stopped." });
            if (s.status === "done") onDone();
          },
          (err: unknown) => {
            clearInterval(timer.current);
            setNote({ tone: "error", text: message(err) });
          },
        );
      }, 3000);
    } catch (err) {
      setNote({ tone: "error", text: message(err) });
    }
  };
  return { note, setNote, start };
}

export function IntegrationsSection({ bots }: { bots: readonly PublicBot[] }) {
  const [sources, setSources] = useState<IntegrationSources>();
  const [connections, setConnections] = useState<IntegrationConnection[]>([]);
  const [error, setError] = useState<string>();

  const reload = useCallback(async () => {
    try {
      const [s, c] = await Promise.all([call("integrationSources"), call("integrationConnections")]);
      setSources(s);
      setConnections(c);
      setError(undefined);
    } catch (err) {
      setError(`Couldn't read the connected apps: ${message(err)}`);
    }
  }, []);
  useEffect(() => void reload(), [reload]);

  if (!sources)
    return error ? (
      <p className="settings-note" data-tone="error">
        {error}
      </p>
    ) : null;
  return (
    <div className="integrations" id="integrations">
      <Connections connections={connections} bots={bots} sources={sources} onChanged={() => void reload()} />
      <AddApi onAdded={() => void reload()} />
      <Catalogs sources={sources} onChanged={() => void reload()} />
      <FindApp sources={sources} onConnected={() => void reload()} />
    </div>
  );
}

function Connections({
  connections,
  bots,
  sources,
  onChanged,
}: {
  connections: readonly IntegrationConnection[];
  bots: readonly PublicBot[];
  sources: IntegrationSources;
  onChanged(): void;
}) {
  const device = useDeviceSignIn(onChanged);
  const [open, setOpen] = useState<string>();
  const [confirm, setConfirm] = useState<string>();
  const [note, setNote] = useState<Note>();
  const shareId = useId();
  // On a team, its owner and admins decide which connections members' chats may use (issue 309).
  const sharing = showsShareSwitch(useTeam());
  const names = new Map(bots.map((b) => [b.id, b.name]));
  const all = bots.map((b) => b.id);
  if (connections.length === 0) return null;

  const run = async (what: () => Promise<unknown>) => {
    setNote(undefined);
    try {
      await what();
      onChanged();
    } catch (err) {
      setNote({ tone: "error", text: message(err) });
    }
  };

  return (
    <Section title="API and catalog connections">
      {connections.map((c) => {
        const key = `${c.provider}:${c.id}`;
        return (
          <div key={key} className="integration-item">
            <Row
              label={c.name}
              description={
                isOwnApp(c.provider)
                  ? `${ownAppText(c)} · ${botsText(c.bots, names)}`
                  : `${sourceLabel(c.provider)}${c.tools !== undefined ? ` · ${c.tools} tools` : ""} · ${botsText(c.bots, names)}`
              }
            >
              <div className="settings-inline">
                {isOwnApp(c.provider) && c.signedIn === false && (
                  <button
                    type="button"
                    className="button secondary small"
                    onClick={() => {
                      const provider = c.provider;
                      if (!isOwnApp(provider)) return;
                      void run(async () => {
                        const step = await call("signInIntegrationAgain", provider, c.id);
                        setNote({
                          tone: "ok",
                          text: stepText(step),
                          ...(step.kind === "oauth" ? { url: step.url } : {}),
                        });
                      });
                    }}
                  >
                    Sign in
                  </button>
                )}
                {isOwnApp(c.provider) && c.signedIn === false && offersCode(sources, c.provider) && (
                  <button
                    type="button"
                    className="button secondary small"
                    onClick={() => {
                      const provider = c.provider;
                      if (isOwnApp(provider)) void device.start(provider, c.id);
                    }}
                  >
                    Sign in with a code
                  </button>
                )}
                <button
                  type="button"
                  className="button secondary small"
                  aria-expanded={open === key}
                  onClick={() => setOpen(open === key ? undefined : key)}
                >
                  Bots
                </button>
                {confirm === key ? (
                  <button
                    type="button"
                    className="button danger small"
                    onClick={() => void run(() => call("removeIntegration", c.provider, c.id))}
                  >
                    Disconnect {c.name}
                  </button>
                ) : (
                  <button type="button" className="button secondary small" onClick={() => setConfirm(key)}>
                    Disconnect
                  </button>
                )}
              </div>
            </Row>
            {sharing && (
              <div className="integration-share">
                <label className="integration-share-label" htmlFor={`${shareId}-${key}`}>
                  Share with the team
                  <span className="integration-share-note">{shareText(c.shared)}</span>
                </label>
                <Switch
                  id={`${shareId}-${key}`}
                  checked={c.shared === true}
                  onChange={(on) => void run(() => call("setIntegrationShared", c.provider, c.id, on))}
                />
              </div>
            )}
            {open === key && (
              <fieldset className="integration-bots">
                <legend className="visually-hidden">Bots that may use {c.name}</legend>
                {bots.map((b) => (
                  <label key={b.id} className="integration-bot">
                    <input
                      type="checkbox"
                      checked={c.bots === null || c.bots.includes(b.id)}
                      onChange={() =>
                        void run(() => call("setIntegrationBots", c.provider, c.id, toggleBot(c.bots, all, b.id)))
                      }
                    />
                    {b.name}
                  </label>
                ))}
              </fieldset>
            )}
          </div>
        );
      })}
      <NoteLine note={note} />
      <NoteLine note={device.note} />
    </Section>
  );
}

/** A status line, with the sign-in link when there is one. */
function NoteLine({ note }: { note: Note }) {
  if (!note) return null;
  return (
    <p className="settings-note" role="status" data-tone={note.tone}>
      {note.text}{" "}
      {note.url && (
        <a href={note.url} target="_blank" rel="noopener noreferrer">
          Open the sign-in page
        </a>
      )}
    </p>
  );
}

/** Connecting Google or Microsoft with the person's own app: the setup steps, its client ID, and the groups. */
function OwnAppConnect({
  service,
  sources,
  onConnected,
}: {
  service: OwnAppService;
  sources: IntegrationSources;
  onConnected(): void;
}) {
  const ids = { account: useId(), clientId: useId(), secret: useId(), steps: useId(), redirect: useId() };
  const redirect = sources.signIn?.redirects[service];
  const canCode = offersCode(sources, service);
  const [useCode, setUseCode] = useState(false);
  const device = useDeviceSignIn(onConnected);
  const [form, setForm] = useState<OwnAppForm>(EMPTY_OWN_APP_FORM);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>();
  const setup = OWN_APP_SETUP[service];

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const req = ownAppRequest(service, form);
    if ("error" in req) return setNote({ tone: "error", text: req.error });
    setBusy(true);
    setNote(undefined);
    try {
      const step = await call("connectIntegration", req.app, req.account);
      // The secret is with the gateway now: the page keeps no copy.
      setForm(EMPTY_OWN_APP_FORM);
      if (canCode && useCode) await device.start(service, step.connection.id);
      else setNote({ tone: "ok", text: stepText(step), ...(step.kind === "oauth" ? { url: step.url } : {}) });
      onConnected();
    } catch (err) {
      setNote({ tone: "error", text: message(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="own-app" onSubmit={(e) => void submit(e)} noValidate aria-describedby={ids.steps}>
      <div className="own-app-steps" id={ids.steps}>
        <p className="settings-value">
          You connect with your own {sourceLabel(service)} app, so nothing goes through anyone else:
        </p>
        <ol>
          {ownAppSteps(service, redirect).map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        {redirect && !isLoopbackRedirect(redirect) && (
          <p className="settings-value" id={ids.redirect}>
            Redirect URL to register: <code className="own-app-redirect">{redirect}</code>
          </p>
        )}
      </div>
      <Row label="Client ID" htmlFor={ids.clientId}>
        <input
          id={ids.clientId}
          className="settings-input"
          autoComplete="off"
          spellCheck={false}
          placeholder={setup.idHint}
          value={form.clientId}
          onChange={(e) => setForm({ ...form, clientId: e.target.value })}
        />
      </Row>
      {setup.secret && (
        <Row label="Client secret" description="Kept by the gateway; never shown again." htmlFor={ids.secret}>
          <input
            id={ids.secret}
            className="settings-input"
            type="password"
            autoComplete="off"
            value={form.clientSecret}
            onChange={(e) => setForm({ ...form, clientSecret: e.target.value })}
          />
        </Row>
      )}
      <fieldset className="integration-bots">
        <legend className="settings-value">What bots may use</legend>
        {(Object.keys(GROUP_LABELS) as (keyof typeof GROUP_LABELS)[]).map((g) => (
          <label key={g} className="integration-bot">
            <input
              type="checkbox"
              checked={form.groups.includes(g)}
              onChange={() =>
                setForm({
                  ...form,
                  groups: form.groups.includes(g) ? form.groups.filter((x) => x !== g) : [...form.groups, g],
                })
              }
            />
            {GROUP_LABELS[g]}
          </label>
        ))}
      </fieldset>
      <Row label="Account name" description="Like “work”." htmlFor={ids.account}>
        <input
          id={ids.account}
          className="settings-input"
          value={form.account}
          placeholder="personal"
          onChange={(e) => setForm({ ...form, account: e.target.value })}
        />
      </Row>
      {canCode && (
        <fieldset className="integration-bots">
          <legend className="visually-hidden">How to sign in</legend>
          <label className="integration-bot">
            <input type="checkbox" checked={useCode} onChange={() => setUseCode(!useCode)} />
            Sign in with a code on another device instead
          </label>
        </fieldset>
      )}
      <Row label="">
        <button type="submit" className="button primary small" disabled={busy}>
          {busy ? "Connecting…" : "Connect"}
        </button>
      </Row>
      <p className="settings-value">Sending mail and adding events always ask you first.</p>
      <NoteLine note={note} />
      <NoteLine note={device.note} />
    </form>
  );
}

function AddApi({ onAdded }: { onAdded(): void }) {
  const ids = {
    kind: useId(),
    name: useId(),
    url: useId(),
    base: useId(),
    scheme: useId(),
    param: useId(),
    key: useId(),
  };
  const [form, setForm] = useState<ApiForm>(EMPTY_API_FORM);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>();
  const set = (patch: Partial<ApiForm>) => setForm((f) => ({ ...f, ...patch }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const req = apiFormRequest(form);
    if ("error" in req) return setNote({ tone: "error", text: req.error });
    setBusy(true);
    setNote(undefined);
    try {
      const step = await call("connectIntegration", req.app, req.account);
      // The key is with the gateway now: the page keeps no copy.
      setForm(EMPTY_API_FORM);
      setNote({ tone: "ok", text: stepText(step) });
      onAdded();
    } catch (err) {
      setNote({ tone: "error", text: message(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} noValidate>
      <Section title="Add an API">
        <Row label="Kind" htmlFor={ids.kind}>
          <Select
            id={ids.kind}
            value={form.kind}
            options={[
              { value: "openapi", label: "OpenAPI" },
              { value: "graphql", label: "GraphQL" },
            ]}
            onChange={(kind) => set({ kind })}
          />
        </Row>
        <Row label="Name" htmlFor={ids.name}>
          <input
            id={ids.name}
            className="settings-input"
            value={form.name}
            placeholder="Billing API"
            onChange={(e) => set({ name: e.target.value })}
          />
        </Row>
        <Row
          label={form.kind === "openapi" ? "OpenAPI document" : "GraphQL address"}
          description={form.kind === "openapi" ? "The address of its openapi.json." : undefined}
          htmlFor={ids.url}
        >
          <input
            id={ids.url}
            className="settings-input"
            value={form.url}
            inputMode="url"
            spellCheck={false}
            placeholder="https://api.example.com/openapi.json"
            onChange={(e) => set({ url: e.target.value })}
          />
        </Row>
        {form.kind === "openapi" && (
          <Row label="Base address" description="Only if the document doesn't say where the API is." htmlFor={ids.base}>
            <input
              id={ids.base}
              className="settings-input"
              value={form.baseUrl}
              inputMode="url"
              spellCheck={false}
              placeholder="https://api.example.com"
              onChange={(e) => set({ baseUrl: e.target.value })}
            />
          </Row>
        )}
        <Row label="Key" htmlFor={ids.scheme}>
          <Select id={ids.scheme} value={form.scheme} options={AUTH_CHOICES} onChange={(scheme) => set({ scheme })} />
        </Row>
        {(form.scheme === "header" || form.scheme === "query") && (
          <Row label={form.scheme === "header" ? "Header name" : "Parameter name"} htmlFor={ids.param}>
            <input
              id={ids.param}
              className="settings-input"
              value={form.param}
              spellCheck={false}
              placeholder={form.scheme === "header" ? "X-Api-Key" : "api_key"}
              onChange={(e) => set({ param: e.target.value })}
            />
          </Row>
        )}
        {form.scheme !== "none" && (
          <Row label="The key" description="Kept by the gateway; never shown again." htmlFor={ids.key}>
            <input
              id={ids.key}
              className="settings-input"
              type="password"
              autoComplete="off"
              value={form.key}
              onChange={(e) => set({ key: e.target.value })}
            />
          </Row>
        )}
        <Row label="">
          <button type="submit" className="button primary small" disabled={busy}>
            {busy ? "Adding…" : "Add"}
          </button>
        </Row>
      </Section>
      {note && (
        <p className="settings-note" role="status" data-tone={note.tone}>
          {note.text}
        </p>
      )}
    </form>
  );
}

function Catalogs({ sources, onChanged }: { sources: IntegrationSources; onChanged(): void }) {
  const ids = { composio: useId(), pdId: useId(), pdSecret: useId(), pdProject: useId(), pdEnv: useId() };
  const [composio, setComposio] = useState("");
  const [pd, setPd] = useState({ clientId: "", clientSecret: "", projectId: "", environment: "production" });
  const [note, setNote] = useState<Note>();
  const [busy, setBusy] = useState(false);

  const run = async (what: () => Promise<unknown>, done: string, clear: () => void) => {
    setBusy(true);
    setNote(undefined);
    try {
      await what();
      clear();
      setNote({ tone: "ok", text: done });
      onChanged();
    } catch (err) {
      setNote({ tone: "error", text: message(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section title="App catalogs">
      <Row
        label="Composio"
        description={sources.composio.configured ? "Key saved." : "Paste a Composio API key to use its apps."}
        htmlFor={ids.composio}
      >
        <div className="settings-inline">
          <input
            id={ids.composio}
            className="settings-input"
            type="password"
            autoComplete="off"
            placeholder={sources.composio.configured ? "Replace the key" : "Composio key"}
            value={composio}
            onChange={(e) => setComposio(e.target.value)}
          />
          <button
            type="button"
            className="button secondary small"
            disabled={busy || !composio.trim()}
            onClick={() =>
              void run(
                () => call("setComposioKey", composio.trim()),
                "Composio key saved.",
                () => setComposio(""),
              )
            }
          >
            Save
          </button>
          {sources.composio.configured && (
            <button
              type="button"
              className="button secondary small"
              disabled={busy}
              onClick={() =>
                void run(
                  () => call("removeIntegrationKey", "composio"),
                  "Composio key removed.",
                  () => {},
                )
              }
            >
              Remove
            </button>
          )}
        </div>
      </Row>
      <Row
        label="Pipedream"
        description={
          sources.pipedream.configured ? "Keys saved." : "A Pipedream Connect project's client id and secret."
        }
      >
        {sources.pipedream.configured && (
          <button
            type="button"
            className="button secondary small"
            disabled={busy}
            onClick={() =>
              void run(
                () => call("removeIntegrationKey", "pipedream"),
                "Pipedream keys removed.",
                () => {},
              )
            }
          >
            Remove
          </button>
        )}
      </Row>
      <Row label="Client id" htmlFor={ids.pdId}>
        <input
          id={ids.pdId}
          className="settings-input"
          autoComplete="off"
          value={pd.clientId}
          onChange={(e) => setPd({ ...pd, clientId: e.target.value })}
        />
      </Row>
      <Row label="Client secret" htmlFor={ids.pdSecret}>
        <input
          id={ids.pdSecret}
          className="settings-input"
          type="password"
          autoComplete="off"
          value={pd.clientSecret}
          onChange={(e) => setPd({ ...pd, clientSecret: e.target.value })}
        />
      </Row>
      <Row label="Project id" htmlFor={ids.pdProject}>
        <input
          id={ids.pdProject}
          className="settings-input"
          placeholder="proj_…"
          value={pd.projectId}
          onChange={(e) => setPd({ ...pd, projectId: e.target.value })}
        />
      </Row>
      <Row label="Environment" htmlFor={ids.pdEnv}>
        <div className="settings-inline">
          <Select
            id={ids.pdEnv}
            value={pd.environment}
            options={[
              { value: "production", label: "Production" },
              { value: "development", label: "Development" },
            ]}
            onChange={(environment) => setPd({ ...pd, environment })}
          />
          <button
            type="button"
            className="button secondary small"
            disabled={busy}
            onClick={() => {
              const keys = pipedreamRequest(pd);
              if ("error" in keys) return setNote({ tone: "error", text: keys.error });
              void run(
                () => call("setPipedreamKeys", keys),
                "Pipedream keys saved.",
                () => setPd({ clientId: "", clientSecret: "", projectId: "", environment: pd.environment }),
              );
            }}
          >
            Save
          </button>
        </div>
      </Row>
      {note && (
        <p className="settings-note" role="status" data-tone={note.tone}>
          {note.text}
        </p>
      )}
    </Section>
  );
}

function FindApp({ sources, onConnected }: { sources: IntegrationSources; onConnected(): void }) {
  const ids = { q: useId(), category: useId(), account: useId() };
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [catalog, setCatalog] = useState<IntegrationCatalog>();
  const [shown, setShown] = useState(PAGE);
  const [chosen, setChosen] = useState<Chosen>();
  const [account, setAccount] = useState("");
  const [note, setNote] = useState<Note>();
  const [busy, setBusy] = useState(false);
  const catalogs = sources.composio.configured || sources.pipedream.configured;

  const load = useCallback(async (text: string, cat: string) => {
    setNote(undefined);
    try {
      setCatalog(await call("integrationCatalog", text, cat || undefined));
      setShown(PAGE);
    } catch (err) {
      setNote({ tone: "error", text: message(err) });
    }
  }, []);
  // The whole list as soon as the section opens; the search and the filter narrow it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the search text is applied on submit, not on each key.
  useEffect(() => void load(query, category), [load, category]);

  const search = (e: FormEvent) => {
    e.preventDefault();
    void load(query, category);
  };

  const connect = async (app: Chosen) => {
    if (app.source !== "composio" && app.source !== "pipedream") return;
    if (!account.trim()) return setNote({ tone: "error", text: "Name the account, like “work”." });
    setBusy(true);
    setNote(undefined);
    try {
      const step: ConnectStepView = await call(
        "connectIntegration",
        { provider: app.source, appId: app.id },
        `${app.name} (${account.trim()})`,
      );
      setNote({ tone: "ok", text: stepText(step), ...(step.kind === "oauth" ? { url: step.url } : {}) });
      setChosen(undefined);
      setAccount("");
      onConnected();
    } catch (err) {
      setNote({ tone: "error", text: message(err) });
    } finally {
      setBusy(false);
    }
  };

  const apps = catalog?.apps ?? [];
  return (
    <Section title="Find an app">
      <Row
        label="Search"
        description={catalogs ? "Every source in one list." : "Built-in apps. Save a catalog key above for more."}
        htmlFor={ids.q}
      >
        <form className="settings-inline" onSubmit={search}>
          <input
            id={ids.q}
            className="settings-input"
            type="search"
            value={query}
            placeholder="GitHub, Slack, Sheets…"
            onChange={(e) => setQuery(e.target.value)}
          />
          <button type="submit" className="button secondary small">
            Search
          </button>
        </form>
      </Row>
      <Row label="Category" htmlFor={ids.category}>
        <Select
          id={ids.category}
          value={category}
          options={[
            { value: "", label: "All categories" },
            ...(catalog?.categories ?? []).map((c) => ({ value: c, label: c })),
            ...(category && !catalog?.categories.includes(category) ? [{ value: category, label: category }] : []),
          ]}
          onChange={setCategory}
        />
      </Row>
      {catalog && (
        <p className="settings-value catalog-count" role="status">
          {catalogCountText(apps.length)}
        </p>
      )}
      {apps.slice(0, shown).map((app) => {
        const connectable = app.offers.filter((o) => isConnectable(o.source));
        return (
          <div key={app.key} className="catalog-app">
            <Row
              label={app.name}
              description={
                <>
                  {app.description}
                  <span className="catalog-badges">
                    <span className="visually-hidden">Available from: </span>
                    {app.offers.map((o) => (
                      <span key={`${o.source}:${o.id}`} className="integration-source">
                        {sourceLabel(o.source)}
                      </span>
                    ))}
                  </span>
                </>
              }
            >
              <div className="settings-inline catalog-actions">
                {connectable.length === 0 && <span className="settings-value">Add it under Your apps</span>}
                {connectable.map((o) => {
                  const isChosen = chosen?.key === app.key && chosen.source === o.source;
                  return (
                    <button
                      key={o.source}
                      type="button"
                      className="button secondary small"
                      aria-expanded={isChosen}
                      onClick={() =>
                        setChosen(isChosen ? undefined : { key: app.key, name: app.name, source: o.source, id: o.id })
                      }
                    >
                      {connectLabel(o.source, connectable.length)}
                      {connectable.length > 1 ? "" : <span className="visually-hidden"> {app.name}</span>}
                    </button>
                  );
                })}
              </div>
            </Row>
            {chosen?.key === app.key && isOwnApp(chosen.source) && (
              <OwnAppConnect service={chosen.source} sources={sources} onConnected={onConnected} />
            )}
            {chosen?.key === app.key && !isOwnApp(chosen.source) && (
              <Row label="Account name" description="To tell accounts apart." htmlFor={ids.account}>
                <div className="settings-inline">
                  <input
                    id={ids.account}
                    className="settings-input"
                    value={account}
                    placeholder="work"
                    onChange={(e) => setAccount(e.target.value)}
                  />
                  <button
                    type="button"
                    className="button primary small"
                    disabled={busy}
                    onClick={() => {
                      if (chosen) void connect(chosen);
                    }}
                  >
                    {busy ? "Connecting…" : "Connect"}
                  </button>
                </div>
              </Row>
            )}
          </div>
        );
      })}
      {apps.length > shown && (
        <Row label="">
          <button type="button" className="button secondary small" onClick={() => setShown(shown + PAGE)}>
            Show more
          </button>
        </Row>
      )}
      <NoteLine note={note} />
    </Section>
  );
}

/** How many catalog apps show at first, and how many more each Show more adds. */
const PAGE = 40;

/** The app and source chosen to connect. */
type Chosen = { key: string; name: string; source: IntegrationSource; id: string };
