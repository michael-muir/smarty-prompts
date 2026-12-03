// Every source of connected apps (#171-#173), built once from the stores and the secret store.
import type { ConnectorHub } from "../connectors/hub.ts";
import type { ConnectorStore } from "../connectors/store.ts";
import type { SecretStore } from "../secrets.ts";
import { ApiSourceIntegrations, type ApiSourceStore } from "./api-sources.ts";
import type { CatalogConnectionStore } from "./catalog-store.ts";
import { ComposioIntegrations } from "./composio.ts";
import { ConnectorIntegrations } from "./connectors.ts";
import { graphqlDriver } from "./graphql.ts";
import { openApiDriver } from "./openapi.ts";
import type { OwnAppIntegrations } from "./own-app/provider.ts";
import { PipedreamIntegrations } from "./pipedream.ts";
import type { IntegrationProvider, IntegrationProviderId } from "./types.ts";

/** Where the optional catalogs' credentials live in the secret store. */
export const COMPOSIO_SECRET = "integrations:composio";
export const PIPEDREAM_SECRET = "integrations:pipedream";

export interface IntegrationDeps {
  connectorStore: ConnectorStore;
  hub: ConnectorHub;
  apiSources: ApiSourceStore;
  catalogConnections: CatalogConnectionStore;
  secrets: SecretStore;
  composioUrl?: string;
  pipedreamUrl?: string;
  /** Google and Microsoft with the person's own app (#289, #290); left out where there's no callback. */
  ownApps?: readonly OwnAppIntegrations[];
}

/** A secret, or undefined when there is none or the store can't be read (logged, so the source stays off). */
function readSecret(secrets: SecretStore, account: string): string | undefined {
  try {
    return secrets.get(account);
  } catch (err) {
    console.warn(`couldn't read ${account} from the secret store`, err instanceof Error ? err.message : err);
    return undefined;
  }
}

export function integrationProviders(d: IntegrationDeps): Map<IntegrationProviderId, IntegrationProvider> {
  const providers: IntegrationProvider[] = [
    new ConnectorIntegrations("builtin", { store: d.connectorStore, hub: d.hub }),
    new ConnectorIntegrations("mcp", { store: d.connectorStore, hub: d.hub }),
    new ApiSourceIntegrations("openapi", { store: d.apiSources, driver: openApiDriver }),
    new ApiSourceIntegrations("graphql", { store: d.apiSources, driver: graphqlDriver }),
    new ComposioIntegrations({
      store: d.catalogConnections,
      key: () => readSecret(d.secrets, COMPOSIO_SECRET),
      ...(d.composioUrl ? { baseUrl: d.composioUrl } : {}),
    }),
    new PipedreamIntegrations({
      store: d.catalogConnections,
      credentials: () => readSecret(d.secrets, PIPEDREAM_SECRET),
      ...(d.pipedreamUrl ? { baseUrl: d.pipedreamUrl } : {}),
    }),
  ];
  providers.push(...(d.ownApps ?? []));
  return new Map(providers.map((p) => [p.id, p]));
}
