import type {
  AnchoredMerkleProof,
  MuabaseTransportMode,
  StateProofRequest,
  TerminologyLocale,
} from "./types.js";

export interface MuabaseRpcTransport {
  readonly endpoint: string;
  readonly locale: TerminologyLocale;
  readonly account: string;
  readonly transport: MuabaseTransportMode;
  resolveGraphqlUrl(service: string): string;
  resolveActionUrl(service: string, method: string): string;
  query<T = any>(service: string, queryStr: string, variables?: Record<string, any>): Promise<T>;
  transact<T = any>(service: string, method: string, args: Record<string, any>): Promise<T>;
  fetchStateProof(request: StateProofRequest): Promise<AnchoredMerkleProof>;
}

export function assertValidEndpointUrl(endpoint: string): string {
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    throw new Error(`Invalid Muabase endpoint URL: '${endpoint}'`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Muabase endpoint URL must use http:// or https://, got '${parsed.protocol}'`);
  }
  return endpoint.replace(/\/$/, "");
}

function resolveSubdomainUrl(endpoint: string, service: string, pathname: string): string {
  const parsed = new URL(endpoint);
  const isRawIp =
    /^(\d{1,3}\.){3}\d{1,3}$/.test(parsed.hostname) ||
    parsed.hostname.startsWith("[") ||
    parsed.hostname.includes(":");
  if (isRawIp) {
    throw new Error(
      `Subdomain transport cannot prepend "${service}." to IP endpoint "${parsed.hostname}". ` +
        `Use a hostname like "http://muabase.localhost:${parsed.port || 8080}" or transport: "gateway".`,
    );
  }
  parsed.hostname = `${service}.${parsed.hostname}`;
  parsed.pathname = pathname;
  parsed.search = "";
  return parsed.toString();
}

export function resolveServiceGraphqlUrl(
  endpoint: string,
  transport: MuabaseTransportMode,
  service: string,
): string {
  if (transport === "subdomain") {
    return resolveSubdomainUrl(endpoint, service, "/graphql");
  }
  return `${endpoint}/api/${service}/graphql`;
}

export function resolveServiceActionUrl(
  endpoint: string,
  transport: MuabaseTransportMode,
  service: string,
  method: string,
): string {
  if (transport === "subdomain") {
    return resolveSubdomainUrl(endpoint, service, `/action/${method}`);
  }
  return `${endpoint}/api/${service}/action/${method}`;
}

export function resolveServiceSqlUrl(
  endpoint: string,
  transport: MuabaseTransportMode,
  service: string,
): string {
  if (transport === "subdomain") {
    return resolveSubdomainUrl(endpoint, service, "/sql");
  }
  return `${endpoint}/api/${service}/sql`;
}

export function resolveServiceViewUrl(
  endpoint: string,
  transport: MuabaseTransportMode,
  service: string,
  viewName: string,
): string {
  if (transport === "subdomain") {
    return resolveSubdomainUrl(endpoint, service, `/view/${encodeURIComponent(viewName)}`);
  }
  return `${endpoint}/api/${service}/view/${encodeURIComponent(viewName)}`;
}
