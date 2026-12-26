export type MuabaseStreamTransport = "auto" | "sse" | "ws" | "poll";

export interface MuabaseStreamOptions {
  prefix?: string;
  lastEventId?: number | string;
  includeProof?: boolean;
}

export interface TableUpdateEvent {
  event: "tableUpdate";
  seqId: number;
  blockNum: number;
  service: string;
  table: string;
  writtenRanges: number;
  stateRootHex?: string;
  merkleProof?: Record<string, any>;
}

/**
 * Normalizes direct GraphQL table arrays (`remittanceAttestationTable`, `remittanceIntentTable`)
 * as well as Relay-style paginated connections (`{ edges: [{ node }] }`) into a typed row array.
 */
export function extractTableRows<T = any>(res: any, table: string): T[] {
  if (!res) {
    return [];
  }
  if (Array.isArray(res)) {
    return res;
  }
  const candidate = res[table] ?? Object.values(res)[0];
  if (Array.isArray(candidate)) {
    return candidate;
  }
  if (candidate && Array.isArray(candidate.edges)) {
    return candidate.edges.map((edge: { node: T }) => edge.node);
  }
  if (candidate && Array.isArray(candidate.nodes)) {
    return candidate.nodes;
  }
  if (candidate && typeof candidate === "object") {
    return [candidate as T];
  }
  return [];
}

function appendStreamParams(
  service: string,
  table: string,
  options?: MuabaseStreamOptions,
): string {
  const params = new URLSearchParams({ service, table });
  if (options?.prefix) {
    params.set("prefix", options.prefix);
  }
  if (options?.lastEventId !== undefined && options.lastEventId !== null) {
    params.set("lastEventId", String(options.lastEventId));
  }
  if (options?.includeProof) {
    params.set("includeProof", "true");
  }
  return params.toString();
}

/**
 * Builds the canonical `psinode` Server-Sent Events (SSE) subscription URL for a Wasm service table.
 */
export function buildTableSseUrl(
  endpoint: string,
  service: string,
  table: string,
  options?: MuabaseStreamOptions,
): string {
  const base = endpoint.replace(/\/+$/, "");
  return `${base}/events/sse?${appendStreamParams(service, table, options)}`;
}

/**
 * Builds the canonical `psinode` WebSocket subscription URL (`http` -> `ws`, `https` -> `wss`)
 * for a Wasm service table.
 */
export function buildTableWsUrl(
  endpoint: string,
  service: string,
  table: string,
  options?: MuabaseStreamOptions,
): string {
  const base = endpoint.replace(/\/+$/, "").replace(/^http(s?):\/\//i, "ws$1://");
  return `${base}/events?${appendStreamParams(service, table, options)}`;
}

/**
 * Parses a canonical `tableUpdate` JSON payload emitted by `RealtimeEventBus` over SSE or WebSocket.
 */
export function parseTableUpdateEvent(rawData: string): TableUpdateEvent | null {
  try {
    const parsed = JSON.parse(rawData);
    if (
      !parsed ||
      parsed.event !== "tableUpdate" ||
      typeof parsed.seqId !== "number" ||
      typeof parsed.service !== "string" ||
      typeof parsed.table !== "string"
    ) {
      return null;
    }
    return parsed as TableUpdateEvent;
  } catch {
    return null;
  }
}

/**
 * Ephemeral Realtime Presence & Broadcast (TrustTier::Opaque).
 * Strictly isolated from durable `veritrie.diff_proof.v1` state transitions so UIs
 * never confuse ephemeral multiplayer/typing events with settled consensus state.
 */
export interface EphemeralPresenceMember {
  memberId: string;
  state: Record<string, unknown>;
  updatedAtSec: number;
}

export interface EphemeralBroadcastEnvelope {
  room: string;
  event: string;
  sender: string;
  payload: unknown;
  readonly ephemeral: true;
  readonly verifiable: false;
  readonly trustTier: "OPAQUE";
}

export interface EphemeralRealtimeChannel {
  readonly room: string;
  readonly trustTier: "OPAQUE";
  broadcast(event: string, sender: string, payload: unknown): Promise<EphemeralBroadcastEnvelope>;
  listPresence(nowSec?: number): Promise<{
    room: string;
    members: EphemeralPresenceMember[];
    ephemeral: true;
    verifiable: false;
    trustTier: "OPAQUE";
  }>;
}

export function createEphemeralChannel(params: {
  edgeEndpoint: string;
  room: string;
  fetchImpl?: typeof fetch;
}): EphemeralRealtimeChannel {
  const base = params.edgeEndpoint.replace(/\/+$/, "");
  const room = params.room.trim();
  if (!room) {
    throw new Error("Ephemeral channel room must be non-empty");
  }
  const doFetch = params.fetchImpl ?? globalThis.fetch;

  return {
    room,
    trustTier: "OPAQUE",
    async broadcast(event, sender, payload) {
      const res = await doFetch(`${base}/edge/realtime/broadcast`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ room, event, sender, payload }),
      });
      if (!res.ok) {
        throw new Error(`Ephemeral broadcast failed with HTTP ${res.status}`);
      }
      const data = (await res.json()) as Record<string, unknown>;
      return {
        room: String(data.room ?? room),
        event: String(data.event ?? event),
        sender: String(data.sender ?? sender),
        payload: data.payload ?? payload,
        ephemeral: true,
        verifiable: false,
        trustTier: "OPAQUE",
      };
    },
    async listPresence(nowSec) {
      const qs = new URLSearchParams({ room });
      if (nowSec !== undefined) qs.set("now_sec", String(nowSec));
      const res = await doFetch(`${base}/edge/realtime/presence?${qs.toString()}`, {
        method: "GET",
      });
      if (!res.ok) {
        throw new Error(`Ephemeral presence query failed with HTTP ${res.status}`);
      }
      const data = (await res.json()) as { members?: EphemeralPresenceMember[] };
      return {
        room,
        members: Array.isArray(data.members) ? data.members : [],
        ephemeral: true,
        verifiable: false,
        trustTier: "OPAQUE",
      };
    },
  };
}
