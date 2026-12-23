import { useState, useEffect, useRef, useCallback } from "react";
import { MuabaseClient } from "../client.js";
import {
  type MuabaseStreamTransport,
  parseTableUpdateEvent,
} from "../stream.js";
import {
  LiveSqlSubscriptionCache,
  buildSqlSseUrl,
  buildSqlWsUrl,
  normalizeSqlInput,
  assertSqlVisibility,
  type LiveSqlAbiLike,
  type LiveSqlDelta,
  type ParameterizedLiveSql,
  type SqlParamValue,
} from "../sql.js";

export interface UseMuabaseSqlOptions {
  client: MuabaseClient;
  service: string;
  sql: string | ParameterizedLiveSql;
  params?: ReadonlyArray<SqlParamValue>;
  keyField?: string;
  abi?: LiveSqlAbiLike;
  prefix?: string;
  includeProof?: boolean;
  pollIntervalMs?: number;
  transport?: MuabaseStreamTransport;
}

/**
 * SpacetimeDB-style reactive live SQL subscription hook for Muabase.
 * Evaluates read-only `SELECT` queries over public tables or caller-scoped `#[view]`s
 * (zero SQL RLS spaghetti) and refreshes live over SSE / WebSocket / polling.
 */
export function useMuabaseSql<T = Record<string, any>>({
  client,
  service,
  sql,
  params,
  keyField,
  abi,
  prefix,
  includeProof,
  pollIntervalMs = 2000,
  transport = "auto",
}: UseMuabaseSqlOptions) {
  const [data, setData] = useState<T[]>([]);
  const [delta, setDelta] = useState<LiveSqlDelta<T> | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<Error | null>(null);
  const [activeTransport, setActiveTransport] = useState<"sse" | "ws" | "poll">("poll");

  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);
  const pushLiveRef = useRef(false);
  const cacheRef = useRef<LiveSqlSubscriptionCache<T> | null>(null);
  const abiRef = useRef(abi);
  abiRef.current = abi;

  let boundSql = "";
  let parseError: Error | null = null;
  try {
    const normalized = normalizeSqlInput(sql, params);
    if (abi) {
      assertSqlVisibility(normalized.ast, abi);
    }
    boundSql = normalized.boundSql;
  } catch (err: any) {
    parseError = err instanceof Error ? err : new Error(String(err));
  }

  useEffect(() => {
    cacheRef.current = new LiveSqlSubscriptionCache<T>({ keyField });
  }, [service, boundSql, keyField]);

  const fetchSqlData = useCallback(
    async (meta?: { seqId?: number; blockNum?: number; stateRootHex?: string }) => {
      if (parseError) {
        if (mountedRef.current) {
          setError(parseError);
          setLoading(false);
        }
        return;
      }
      const seq = ++requestSeqRef.current;
      try {
        const rows = await client.querySql<T>(service, boundSql, { abi: abiRef.current });
        if (!mountedRef.current || seq !== requestSeqRef.current) {
          return;
        }
        if (!cacheRef.current) {
          cacheRef.current = new LiveSqlSubscriptionCache<T>({ keyField });
        }
        const nextDelta = cacheRef.current.applySnapshot(rows, meta);
        setData(nextDelta.rows);
        setDelta(nextDelta);
        setError(null);
      } catch (err: any) {
        if (!mountedRef.current || seq !== requestSeqRef.current) {
          return;
        }
        setError(err instanceof Error ? err : new Error(String(err)));
      } finally {
        if (mountedRef.current && seq === requestSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [client, service, boundSql, keyField, parseError?.message],
  );

  useEffect(() => {
    mountedRef.current = true;
    pushLiveRef.current = false;
    let sse: EventSource | null = null;
    let ws: WebSocket | null = null;

    void fetchSqlData();

    if (parseError) {
      return () => {
        mountedRef.current = false;
      };
    }

    const connectWebSocket = () => {
      try {
        if (typeof WebSocket === "undefined") {
          return;
        }
        const socket = new WebSocket(
          buildSqlWsUrl(client.endpoint, service, boundSql, { prefix, includeProof }),
        );
        ws = socket;
        socket.onopen = () => {
          if (mountedRef.current) {
            pushLiveRef.current = true;
            setActiveTransport("ws");
          }
        };
        socket.onmessage = (ev) => {
          if (!mountedRef.current) {
            return;
          }
          const parsed = typeof ev.data === "string" ? parseTableUpdateEvent(ev.data) : null;
          void fetchSqlData(
            parsed
              ? {
                  seqId: parsed.seqId,
                  blockNum: parsed.blockNum,
                  stateRootHex: parsed.stateRootHex,
                }
              : undefined,
          );
        };
        socket.onerror = () => {
          pushLiveRef.current = false;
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
          if (mountedRef.current) {
            setActiveTransport("poll");
          }
        };
        socket.onclose = () => {
          pushLiveRef.current = false;
          if (ws === socket) {
            ws = null;
          }
          if (mountedRef.current) {
            setActiveTransport("poll");
          }
        };
      } catch {
        pushLiveRef.current = false;
      }
    };

    if ((transport === "sse" || transport === "auto") && typeof EventSource !== "undefined") {
      try {
        const es = new EventSource(
          buildSqlSseUrl(client.endpoint, service, boundSql, { prefix, includeProof }),
        );
        sse = es;
        es.onopen = () => {
          if (mountedRef.current) {
            pushLiveRef.current = true;
            setActiveTransport("sse");
          }
        };
        const handleMessage = (ev: MessageEvent) => {
          if (!mountedRef.current) {
            return;
          }
          const parsed = typeof ev.data === "string" ? parseTableUpdateEvent(ev.data) : null;
          void fetchSqlData(
            parsed
              ? {
                  seqId: parsed.seqId,
                  blockNum: parsed.blockNum,
                  stateRootHex: parsed.stateRootHex,
                }
              : undefined,
          );
        };
        es.onmessage = handleMessage;
        es.addEventListener("tableUpdate", handleMessage as EventListener);
        es.onerror = () => {
          pushLiveRef.current = false;
          es.onerror = null;
          es.close();
          if (sse === es) {
            sse = null;
          }
          if (transport === "auto" && !ws && mountedRef.current) {
            connectWebSocket();
          } else if (mountedRef.current) {
            setActiveTransport("poll");
          }
        };
      } catch {
        if (transport === "auto") {
          connectWebSocket();
        }
      }
    } else if (transport === "ws" || transport === "auto") {
      connectWebSocket();
    }

    const timer =
      pollIntervalMs > 0
        ? setInterval(() => {
            if (mountedRef.current && !pushLiveRef.current) {
              void fetchSqlData();
            }
          }, pollIntervalMs)
        : null;

    return () => {
      mountedRef.current = false;
      pushLiveRef.current = false;
      requestSeqRef.current++;
      if (timer !== null) {
        clearInterval(timer);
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
    };
  }, [client, service, boundSql, prefix, includeProof, fetchSqlData, pollIntervalMs, transport]);

  return {
    data,
    delta,
    loading,
    error,
    activeTransport,
    refresh: () => fetchSqlData(),
  };
}
