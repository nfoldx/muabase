import type {
  AnchoredMerkleProof,
  MuabaseConfig,
  MuabaseTransportMode,
  StateProofRequest,
  TerminologyLocale,
} from "./types.js";
import {
  BPS_DENOMINATOR,
  DEFAULT_RISK_POOL_FEE_BPS,
  DEFAULT_SAAS_FEE_BPS,
  MAX_GOVERNED_SAAS_FEE_BPS,
  assertCompartmentKind,
  assertCustodyMode,
  assertDistinctCandidateDigests,
  assertNamespace,
  assertNoSilentDefaults,
  assertNonEmptyEvidenceDigests,
  assertPositiveInteger,
  assertRecoveryKind,
  assertSettlementTrack,
  assertTangibleRatioBps,
  assertValidCorridorJurisdiction,
  assertValidSha256Commitment,
  assertWitnessQuorum,
  assertZakatTamlikSplitInvariant,
  centsToQuantity,
  computeCommercialSplitCents,
  computeGovernedCommercialSplitCents,
  computeYieldSmoothingBand,
  computeZakatTamlikSplit,
  evaluateSolvencyStatus,
} from "./guards.js";
import { translateTerm } from "./i18n.js";
import {
  assertValidEndpointUrl,
  resolveServiceActionUrl,
  resolveServiceGraphqlUrl,
  resolveServiceSqlUrl,
  resolveServiceViewUrl,
  type MuabaseRpcTransport,
} from "./transport.js";
import {
  type MuabaseStreamOptions,
  type MuabaseStreamTransport,
  extractTableRows,
  parseTableUpdateEvent,
} from "./stream.js";
import {
  LIVE_SQL_VERSION,
  LiveSqlSubscriptionCache,
  assertSqlVisibility,
  buildLiveSqlGraphqlFallback,
  buildSqlSseUrl,
  buildSqlWsUrl,
  evaluateLiveSql,
  normalizeSqlInput,
  resolveSqlLiteralValue,
  type LiveSqlAbiLike,
  type LiveSqlDelta,
  type ParameterizedLiveSql,
  type SqlParamValue,
} from "./sql.js";
import {
  MUABASE_SERVICES,
  createAuthDelgNamespace,
  createClaimsNamespace,
  createCredsNamespace,
  createCustodyNamespace,
  createEscrowNamespace,
  createEvalsNamespace,
  createGroupsNamespace,
  createLeaseNamespace,
  createNettingNamespace,
  createPayrailsNamespace,
  createRiskPoolNamespace,
  createStagedTxNamespace,
  createTokensNamespace,
  createWaqfNamespace,
  createYieldsNamespace,
} from "./services/index.js";

export {
  MUABASE_SERVICES,
  BPS_DENOMINATOR,
  DEFAULT_RISK_POOL_FEE_BPS,
  DEFAULT_SAAS_FEE_BPS,
  MAX_GOVERNED_SAAS_FEE_BPS,
  assertCompartmentKind,
  assertCustodyMode,
  assertDistinctCandidateDigests,
  assertNamespace,
  assertNoSilentDefaults,
  assertNonEmptyEvidenceDigests,
  assertPositiveInteger,
  assertRecoveryKind,
  assertSettlementTrack,
  assertTangibleRatioBps,
  assertValidCorridorJurisdiction,
  assertValidSha256Commitment,
  assertWitnessQuorum,
  assertZakatTamlikSplitInvariant,
  centsToQuantity,
  computeCommercialSplitCents,
  computeGovernedCommercialSplitCents,
  computeYieldSmoothingBand,
  computeZakatTamlikSplit,
  evaluateSolvencyStatus,
};

export type { MuabaseRpcTransport };

export interface QuerySqlOptions {
  abi?: LiveSqlAbiLike;
  tableData?: Record<string, ReadonlyArray<Record<string, any>>>;
}

export interface SubscribeSqlOptions extends QuerySqlOptions, MuabaseStreamOptions {
  params?: ReadonlyArray<SqlParamValue>;
  keyField?: string;
  pollIntervalMs?: number;
  transport?: MuabaseStreamTransport;
  onError?: (err: Error) => void;
}

export interface SqlSubscriptionHandle<T = Record<string, any>> {
  close(): void;
  refresh(): Promise<void>;
  cache: LiveSqlSubscriptionCache<T>;
}

function toJsonSafeSqlArg(val: SqlParamValue): string | number | boolean | null {
  if (typeof val === "bigint") {
    if (val >= BigInt(Number.MIN_SAFE_INTEGER) && val <= BigInt(Number.MAX_SAFE_INTEGER)) {
      return Number(val);
    }
    return val.toString();
  }
  return val;
}

/**
 * Zero-middleware Muabase client aligned 1:1 with Muabase's canonical Wasm services.
 * Replaces on-chain `branding` terminology with client-side 30-key `i18n` + segregated `custody`.
 */
export class MuabaseClient implements MuabaseRpcTransport {
  public endpoint: string;
  public locale: TerminologyLocale;
  public account: string;
  public transport: MuabaseTransportMode;

  public tokens = createTokensNamespace(this);
  public lease = createLeaseNamespace(this);
  public stagedTx = createStagedTxNamespace(this);
  public evals = createEvalsNamespace(this);
  public claims = createClaimsNamespace(this);
  public riskpool = createRiskPoolNamespace(this);
  public payrails = createPayrailsNamespace(this);
  public netting = createNettingNamespace(this);
  public yields = createYieldsNamespace(this);
  public authDelg = createAuthDelgNamespace(this);
  public creds = createCredsNamespace(this);
  public waqf = createWaqfNamespace(this);
  public escrow = createEscrowNamespace(this);
  public custody = createCustodyNamespace(this);
  public groups = createGroupsNamespace(this);

  constructor(config: MuabaseConfig) {
    this.endpoint = assertValidEndpointUrl(config.endpoint);
    this.locale = config.locale || "institutional";
    this.account = config.account || "anonymous";
    this.transport = config.transport || "gateway";
  }

  /**
   * Resolves a canonical protocol concept across `"institutional"` and `"muamalat"` locales client-side.
   */
  public translateTerm(query: string, locale: TerminologyLocale = this.locale): string {
    return translateTerm(query, locale);
  }

  /**
   * Resolves a service GraphQL URL using either native psinode virtual-hosted subdomains
   * (`https://<service>.<host>/graphql`) or gateway path routing (`<endpoint>/api/<service>/graphql`).
   */
  public resolveGraphqlUrl(service: string): string {
    return resolveServiceGraphqlUrl(this.endpoint, this.transport, service);
  }

  public resolveActionUrl(service: string, method: string): string {
    return resolveServiceActionUrl(this.endpoint, this.transport, service, method);
  }

  public resolveSqlUrl(service: string): string {
    return resolveServiceSqlUrl(this.endpoint, this.transport, service);
  }

  public resolveViewUrl(service: string, viewName: string): string {
    return resolveServiceViewUrl(this.endpoint, this.transport, service, viewName);
  }

  /**
   * Raw GraphQL query runner directly against psinode
   */
  public async query<T = any>(
    service: string,
    queryStr: string,
    variables?: Record<string, any>,
  ): Promise<T> {
    const url = this.resolveGraphqlUrl(service);
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query: queryStr, variables }),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(
        `Muabase Query Failed [${res.status} ${res.statusText}] (${url}): ${body || "empty response"}`,
      );
    }

    const json = await res.json();
    if (json.errors && json.errors.length > 0) {
      const messages = json.errors.map((e: any) => e.message).join("; ");
      throw new Error(`GraphQL Error: ${messages}`);
    }
    return json.data;
  }

  /**
   * Runs a bounded read-only `muabase.live_sql.v1` query against public tables
   * or caller-scoped `#[view]` functions (zero SQL RLS spaghetti).
   */
  public async querySql<T = Record<string, any>>(
    service: string,
    sqlInput: string | ParameterizedLiveSql,
    paramsOrOptions?: ReadonlyArray<SqlParamValue> | QuerySqlOptions,
    maybeOptions?: QuerySqlOptions,
  ): Promise<T[]> {
    const isParamsArray = Array.isArray(paramsOrOptions);
    const params = isParamsArray ? (paramsOrOptions as ReadonlyArray<SqlParamValue>) : undefined;
    const options: QuerySqlOptions | undefined = isParamsArray
      ? maybeOptions
      : (paramsOrOptions as QuerySqlOptions | undefined);

    const { boundSql, ast } = normalizeSqlInput(sqlInput, params);
    if (options?.abi) {
      assertSqlVisibility(ast, options.abi);
    }

    if (ast.source.kind === "view") {
      const viewName = ast.source.name;
      const viewArgs = ast.source.args.map((lit) => resolveSqlLiteralValue(lit, []));
      const viewSchema = options?.abi?.views?.find((v) => v.name === viewName);

      let bodyPayload: Record<string, any> = {};
      if (viewArgs.length > 0) {
        if (viewSchema?.params && viewSchema.params.length === viewArgs.length) {
          bodyPayload = Object.fromEntries(
            viewSchema.params.map((p, idx) => [p.name, toJsonSafeSqlArg(viewArgs[idx])]),
          );
        } else {
          bodyPayload = { args: viewArgs.map(toJsonSafeSqlArg) };
        }
      }

      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (this.account && this.account !== "anonymous") {
        headers["X-Psibase-Account"] = this.account;
      }
      const viewUrl = this.resolveViewUrl(service, viewName);
      const res = await fetch(viewUrl, {
        method: "POST",
        headers,
        body: JSON.stringify(bodyPayload),
      });
      if (!res.ok) {
        const errBody = await res.text().catch(() => "");
        throw new Error(
          `View ${service}::${viewName} failed [${res.status}]: ${errBody || res.statusText}`,
        );
      }
      const raw = await res.json();
      const rows = Array.isArray(raw)
        ? raw
        : Array.isArray(raw?.rows)
          ? raw.rows
          : extractTableRows<Record<string, any>>(raw, viewName);
      return evaluateLiveSql<T>(ast, { [viewName]: rows });
    }

    if (options?.tableData) {
      return evaluateLiveSql<T>(ast, options.tableData);
    }

    const sqlUrl = this.resolveSqlUrl(service);
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.account && this.account !== "anonymous") {
      headers["X-Psibase-Account"] = this.account;
    }
    const res = await fetch(sqlUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({ version: LIVE_SQL_VERSION, sql: boundSql }),
    });

    if (res.ok) {
      const raw = await res.json();
      if (Array.isArray(raw)) {
        return raw as T[];
      }
      if (raw && Array.isArray(raw.rows)) {
        return raw.rows as T[];
      }
      return extractTableRows<T>(raw, ast.source.name);
    }

    if (res.status === 404 || res.status === 405 || res.status === 501) {
      const fallbacks = buildLiveSqlGraphqlFallback(ast, options?.abi);
      if (!fallbacks) {
        throw new Error(
          `Muabase live SQL endpoint returned [${res.status}] (${sqlUrl}); GraphQL fallback requires explicit SELECT columns or options.abi`,
        );
      }
      const sources: Record<string, ReadonlyArray<Record<string, any>>> = {};
      for (const fb of fallbacks) {
        const gqlData = await this.query<Record<string, any>>(service, fb.graphql);
        sources[fb.table] = extractTableRows<Record<string, any>>(gqlData, fb.gqlField);
      }
      return evaluateLiveSql<T>(ast, sources);
    }

    const errBody = await res.text().catch(() => "");
    throw new Error(
      `Muabase SQL Query Failed [${res.status} ${res.statusText}] (${sqlUrl}): ${errBody || "empty response"}`,
    );
  }

  /**
   * Subscribes to live table/view deltas via SSE/WS + LiveSqlSubscriptionCache.
   */
  public subscribeSql<T = Record<string, any>>(
    service: string,
    sqlInput: string | ParameterizedLiveSql,
    onDelta: (delta: LiveSqlDelta<T>) => void,
    options: SubscribeSqlOptions = {},
  ): SqlSubscriptionHandle<T> {
    const cache = new LiveSqlSubscriptionCache<T>({ keyField: options.keyField });
    const params = options.params;
    // Validate SQL & visibility eagerly
    const { boundSql, ast } = normalizeSqlInput(sqlInput, params);
    if (options.abi) {
      assertSqlVisibility(ast, options.abi);
    }

    let closed = false;
    let pushLive = false;
    let sse: EventSource | null = null;
    let ws: WebSocket | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;

    const refresh = async (meta?: {
      seqId?: number;
      blockNum?: number;
      stateRootHex?: string;
    }) => {
      if (closed) {
        return;
      }
      const rows = await this.querySql<T>(service, boundSql, {
        abi: options.abi,
        tableData: options.tableData,
      });
      if (!closed) {
        onDelta(cache.applySnapshot(rows, meta));
      }
    };

    const reportErr = (err: unknown) => {
      if (!closed && options.onError) {
        options.onError(err instanceof Error ? err : new Error(String(err)));
      }
    };

    void refresh().catch(reportErr);

    const transport = options.transport ?? "auto";
    const pollIntervalMs = options.pollIntervalMs ?? 2000;

    const connectWs = () => {
      try {
        if (typeof WebSocket === "undefined") {
          return;
        }
        const socket = new WebSocket(
          buildSqlWsUrl(this.endpoint, service, boundSql, {
            prefix: options.prefix,
            lastEventId: options.lastEventId,
            includeProof: options.includeProof,
          }),
        );
        ws = socket;
        socket.onopen = () => {
          if (!closed) {
            pushLive = true;
          }
        };
        socket.onmessage = (ev) => {
          if (closed) {
            return;
          }
          const parsed = typeof ev.data === "string" ? parseTableUpdateEvent(ev.data) : null;
          void refresh(
            parsed
              ? {
                  seqId: parsed.seqId,
                  blockNum: parsed.blockNum,
                  stateRootHex: parsed.stateRootHex,
                }
              : undefined,
          ).catch(reportErr);
        };
        socket.onerror = () => {
          pushLive = false;
          socket.onerror = null;
          if (ws === socket) {
            ws = null;
          }
          try {
            if (socket.readyState === WebSocket.OPEN) {
              socket.close();
            }
          } catch {
            // ignore close error on failed handshake
          }
        };
        socket.onclose = () => {
          pushLive = false;
          if (ws === socket) {
            ws = null;
          }
        };
      } catch {
        pushLive = false;
      }
    };

    if ((transport === "sse" || transport === "auto") && typeof EventSource !== "undefined") {
      try {
        const es = new EventSource(
          buildSqlSseUrl(this.endpoint, service, boundSql, {
            prefix: options.prefix,
            lastEventId: options.lastEventId,
            includeProof: options.includeProof,
          }),
        );
        sse = es;
        es.onopen = () => {
          if (!closed) {
            pushLive = true;
          }
        };
        const handleMessage = (ev: MessageEvent) => {
          if (closed) {
            return;
          }
          const parsed = typeof ev.data === "string" ? parseTableUpdateEvent(ev.data) : null;
          void refresh(
            parsed
              ? {
                  seqId: parsed.seqId,
                  blockNum: parsed.blockNum,
                  stateRootHex: parsed.stateRootHex,
                }
              : undefined,
          ).catch(reportErr);
        };
        es.onmessage = handleMessage;
        es.addEventListener("tableUpdate", handleMessage as EventListener);
        es.onerror = () => {
          pushLive = false;
          es.onerror = null;
          es.close();
          if (sse === es) {
            sse = null;
          }
          if (transport === "auto" && !ws && !closed) {
            connectWs();
          }
        };
      } catch {
        if (transport === "auto") {
          connectWs();
        }
      }
    } else if (transport === "ws" || transport === "auto") {
      connectWs();
    }

    if (pollIntervalMs > 0) {
      timer = setInterval(() => {
        if (!closed && !pushLive) {
          void refresh().catch(reportErr);
        }
      }, pollIntervalMs);
    }

    return {
      close: () => {
        closed = true;
        pushLive = false;
        if (timer !== null) {
          clearInterval(timer);
          timer = null;
        }
        if (sse) {
          sse.onerror = null;
          sse.close();
          sse = null;
        }
        if (ws) {
          ws.onerror = null;
          ws.onclose = null;
          try {
            if (ws.readyState === WebSocket.OPEN) {
              ws.close();
            }
          } catch {
            // ignore close error on connecting socket
          }
          ws = null;
        }
      },
      refresh: () => refresh(),
      cache,
    };
  }

  /**
   * Fetches an anchored `veritrie.state_proof.v1` JSON inclusion/non-inclusion proof
   * directly from psinode's native `POST /native/proof/state` endpoint.
   */
  public async fetchStateProof(request: StateProofRequest): Promise<AnchoredMerkleProof> {
    if (!request.keyHex && request.keyUtf8 === undefined) {
      throw new Error("StateProofRequest requires either keyHex or keyUtf8");
    }
    const res = await fetch(`${this.endpoint}/native/proof/state`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ db: "service", ...request }),
    });
    if (!res.ok) {
      throw new Error(`Muabase State Proof Failed [${res.status}]: ${await res.text()}`);
    }
    return (await res.json()) as AnchoredMerkleProof;
  }

  /**
   * Action submission via configured gateway proxy or native psinode subdomain routing
   */
  public async transact<T = any>(
    service: string,
    method: string,
    args: Record<string, any>,
  ): Promise<T> {
    const url = this.resolveActionUrl(service, method);
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (this.account && this.account !== "anonymous") {
      headers["X-Psibase-Account"] = this.account;
    }
    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(args),
    });

    if (!res.ok) {
      const raw = await res.text().catch(() => "");
      let detail = raw || res.statusText;
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.error === "string") {
          detail = parsed.code ? `${parsed.code}: ${parsed.error}` : parsed.error;
        }
      } catch {
        // non-JSON revert response
      }
      throw new Error(
        `Transaction Execution Reverted [${res.status}] (${service}::${method}): ${detail}`,
      );
    }

    return (await res.json()) as T;
  }

  /**
   * Executes a multi-action checkout or workflow under a single verified `bundleIntentHash`
   * (`muabase.intent_bundle.v1`). Each step may optionally resolve dynamic args (such as
   * `leaseId` returned by step 0) from prior step results so consumers do not hardcode IDs
   * or prompt users for multiple sequential signatures.
   */
  public async transactBatch<TResults extends unknown[] = any[]>(
    steps: ReadonlyArray<BatchActionStep>,
    options: BatchTransactOptions,
  ): Promise<BatchTransactResult<TResults>> {
    if (!Array.isArray(steps) || steps.length === 0) {
      throw new Error("transactBatch requires at least one action step");
    }
    const bundleIntentHash = assertValidSha256Commitment(
      options?.bundleIntentHash,
      "bundleIntentHash",
    );
    if (options.expectedBundleHash) {
      const expectedNorm = assertValidSha256Commitment(
        options.expectedBundleHash,
        "expectedBundleHash",
      );
      if (expectedNorm !== bundleIntentHash) {
        throw new Error(
          `Intent Bundle Mismatch: expected ${expectedNorm}, got ${bundleIntentHash} — inspect IntentBundlePreview before signing`,
        );
      }
    }

    const results: unknown[] = [];
    for (let i = 0; i < steps.length; i += 1) {
      const step = steps[i];
      const resolvedArgs =
        typeof step.args === "function" ? step.args(results) : step.args;
      const url = this.resolveActionUrl(step.service, step.method);
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "X-Muabase-Bundle-Intent-Hash": bundleIntentHash,
        "X-Muabase-Bundle-Step": `${i + 1}/${steps.length}`,
      };
      if (this.account && this.account !== "anonymous") {
        headers["X-Psibase-Account"] = this.account;
      }
      const res = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(resolvedArgs),
      });
      if (!res.ok) {
        const raw = await res.text().catch(() => "");
        let detail = raw || res.statusText;
        try {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed.error === "string") {
            detail = parsed.code ? `${parsed.code}: ${parsed.error}` : parsed.error;
          }
        } catch {
          // non-JSON revert response
        }
        throw new Error(
          `Batch Step ${i + 1}/${steps.length} Reverted [${res.status}] (${step.service}::${step.method}): ${detail}`,
        );
      }
      results.push(await res.json());
    }

    return {
      bundleIntentHash,
      stepCount: steps.length,
      results: results as TResults,
    };
  }
}

export interface BatchActionStep {
  service: string;
  method: string;
  args: Record<string, any> | ((previousResults: ReadonlyArray<any>) => Record<string, any>);
}

export interface BatchTransactOptions {
  bundleIntentHash: string;
  expectedBundleHash?: string;
}

export interface BatchTransactResult<TResults extends unknown[] = any[]> {
  bundleIntentHash: string;
  stepCount: number;
  results: TResults;
}

export function createMuabaseClient(config: MuabaseConfig): MuabaseClient {
  return new MuabaseClient(config);
}
