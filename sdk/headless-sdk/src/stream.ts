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
 * Strictly isolated from durable `veritrie.diff_proof.v1` / `TableUpdateEvent` streams so UIs
 * never confuse ephemeral multiplayer/typing events with settled consensus state.
 */
export interface EphemeralOpaqueTag {
  readonly ephemeral: true;
  readonly verifiable: false;
  readonly trustTier: "OPAQUE";
}

export interface EphemeralPresenceMember {
  memberId: string;
  state: Record<string, unknown>;
  updatedAtSec: number;
}

export interface EphemeralBroadcastEnvelope extends EphemeralOpaqueTag {
  room: string;
  event: string;
  sender: string;
  payload: unknown;
}

export type EphemeralWsFrameType =
  | "presence_join"
  | "presence_update"
  | "presence_leave"
  | "broadcast"
  | "error";

export interface EphemeralWsFrame extends EphemeralOpaqueTag {
  readonly type: EphemeralWsFrameType;
  readonly room: string;
  readonly memberId?: string;
  readonly sender?: string;
  readonly event?: string;
  readonly state?: Record<string, unknown>;
  readonly payload?: unknown;
  readonly error?: string;
}

export interface EphemeralReconnectOptions {
  /** Automatically reconnect after unexpected disconnects. Default: true. */
  enabled?: boolean;
  /** Maximum reconnect attempts before stopping. Default: 8. */
  maxAttempts?: number;
  /** Initial backoff delay in milliseconds. Default: 250. */
  baseDelayMs?: number;
  /** Upper bound on exponential backoff delay in milliseconds. Default: 10_000. */
  maxDelayMs?: number;
}

export interface EphemeralChannelOptions {
  edgeEndpoint: string;
  room: string;
  fetchImpl?: typeof fetch;
  webSocketImpl?: typeof WebSocket;
  reconnect?: EphemeralReconnectOptions;
}

export interface EphemeralRealtimeChannel extends EphemeralOpaqueTag {
  readonly room: string;
  broadcast(event: string, sender: string, payload: unknown): Promise<EphemeralBroadcastEnvelope>;
  listPresence(nowSec?: number): Promise<
    EphemeralOpaqueTag & {
      room: string;
      members: EphemeralPresenceMember[];
    }
  >;
  connect(memberId: string, initialState?: Record<string, unknown>): Promise<void>;
  sendBroadcast(event: string, payload: unknown): void;
  updatePresence(state: Record<string, unknown>): void;
  onMessage(cb: (frame: EphemeralWsFrame) => void): () => void;
  close(code?: number, reason?: string): void;
}

/**
 * Builds the `mua-edge` WebSocket URL (`http` -> `ws`, `https` -> `wss`) for an isolated `OPAQUE` room.
 */
export function buildEphemeralWsUrl(
  edgeEndpoint: string,
  room: string,
  memberId: string,
): string {
  const base = edgeEndpoint.replace(/\/+$/, "").replace(/^http(s?):\/\//i, "ws$1://");
  const qs = new URLSearchParams({ room: room.trim(), memberId: memberId.trim() });
  return `${base}/edge/realtime/ws?${qs.toString()}`;
}

function parseEphemeralWsFrame(raw: unknown): EphemeralWsFrame | null {
  if (typeof raw !== "string") {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      parsed.ephemeral !== true ||
      parsed.verifiable !== false ||
      parsed.trustTier !== "OPAQUE" ||
      typeof parsed.type !== "string" ||
      typeof parsed.room !== "string"
    ) {
      return null;
    }
    const validType =
      parsed.type === "presence_join" ||
      parsed.type === "presence_update" ||
      parsed.type === "presence_leave" ||
      parsed.type === "broadcast" ||
      parsed.type === "error";
    if (!validType) {
      return null;
    }
    return {
      type: parsed.type as EphemeralWsFrameType,
      room: parsed.room,
      ...(typeof parsed.memberId === "string" ? { memberId: parsed.memberId } : {}),
      ...(typeof parsed.sender === "string" ? { sender: parsed.sender } : {}),
      ...(typeof parsed.event === "string" ? { event: parsed.event } : {}),
      ...(parsed.state && typeof parsed.state === "object"
        ? { state: parsed.state as Record<string, unknown> }
        : {}),
      ...(parsed.payload !== undefined ? { payload: parsed.payload } : {}),
      ...(typeof parsed.error === "string" ? { error: parsed.error } : {}),
      ephemeral: true,
      verifiable: false,
      trustTier: "OPAQUE",
    };
  } catch {
    return null;
  }
}

export function createEphemeralChannel(
  params: EphemeralChannelOptions,
): EphemeralRealtimeChannel {
  const base = params.edgeEndpoint.replace(/\/+$/, "");
  const room = params.room.trim();
  if (!room) {
    throw new Error("Ephemeral channel room must be non-empty");
  }
  const doFetch = params.fetchImpl ?? globalThis.fetch;
  const reconnectEnabled = params.reconnect?.enabled ?? true;
  const maxReconnectAttempts = Math.max(0, params.reconnect?.maxAttempts ?? 8);
  const baseDelayMs = Math.max(10, params.reconnect?.baseDelayMs ?? 250);
  const maxDelayMs = Math.max(baseDelayMs, params.reconnect?.maxDelayMs ?? 10_000);

  const listeners = new Set<(frame: EphemeralWsFrame) => void>();
  let socket: WebSocket | null = null;
  let activeMemberId: string | null = null;
  let lastState: Record<string, unknown> | undefined;
  let closedByUser = false;
  let reconnectAttempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  function clearReconnectTimer(): void {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function detachAndCloseSocket(code?: number, reason?: string): void {
    const current = socket;
    socket = null;
    if (!current) {
      return;
    }
    current.onopen = null;
    current.onmessage = null;
    current.onerror = null;
    current.onclose = null;
    if (current.readyState === 0 || current.readyState === 1) {
      if (code !== undefined) {
        current.close(code, reason);
      } else {
        current.close();
      }
    }
  }

  function openSocket(isInitial: boolean): Promise<void> {
    const WsCtor = params.webSocketImpl ?? globalThis.WebSocket;
    if (typeof WsCtor !== "function") {
      return Promise.reject(
        new Error("WebSocket implementation is unavailable in this runtime"),
      );
    }
    if (!activeMemberId) {
      return Promise.reject(new Error("Ephemeral channel memberId must be non-empty"));
    }

    const url = buildEphemeralWsUrl(base, room, activeMemberId);
    const ws = new WsCtor(url);
    socket = ws;

    return new Promise<void>((resolve, reject) => {
      let settled = !isInitial;

      ws.onopen = () => {
        if (socket !== ws) {
          return;
        }
        reconnectAttempt = 0;
        if (lastState !== undefined) {
          ws.send(JSON.stringify({ type: "presence_update", state: lastState }));
        }
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      ws.onmessage = (ev: MessageEvent) => {
        const frame = parseEphemeralWsFrame(ev.data);
        if (!frame) {
          return;
        }
        for (const cb of listeners) {
          cb(frame);
        }
      };

      ws.onerror = () => {
        if (!settled) {
          settled = true;
          reject(new Error(`Ephemeral WebSocket connection failed for room '${room}'`));
        }
      };

      ws.onclose = () => {
        if (socket === ws) {
          socket = null;
        }
        if (!settled) {
          settled = true;
          reject(new Error(`Ephemeral WebSocket closed before opening for room '${room}'`));
          return;
        }
        if (closedByUser || !reconnectEnabled || reconnectAttempt >= maxReconnectAttempts) {
          return;
        }
        const delayMs = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, reconnectAttempt));
        reconnectAttempt += 1;
        clearReconnectTimer();
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          if (!closedByUser) {
            void openSocket(false).catch(() => {
              // Subsequent onclose handles bounded retry until maxReconnectAttempts.
            });
          }
        }, delayMs);
      };
    });
  }

  return {
    room,
    ephemeral: true,
    verifiable: false,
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
    async connect(memberId, initialState) {
      const cleanMember = memberId.trim();
      if (!cleanMember) {
        throw new Error("Ephemeral channel memberId must be non-empty");
      }
      clearReconnectTimer();
      detachAndCloseSocket();
      closedByUser = false;
      reconnectAttempt = 0;
      activeMemberId = cleanMember;
      lastState = initialState;
      await openSocket(true);
    },
    sendBroadcast(event, payload) {
      const cleanEvent = event.trim();
      if (!cleanEvent) {
        throw new Error("Ephemeral broadcast event must be non-empty");
      }
      if (!socket || socket.readyState !== 1) {
        throw new Error("Ephemeral WebSocket is not connected");
      }
      socket.send(JSON.stringify({ type: "broadcast", event: cleanEvent, payload }));
    },
    updatePresence(state) {
      lastState = state;
      if (!socket || socket.readyState !== 1) {
        throw new Error("Ephemeral WebSocket is not connected");
      }
      socket.send(JSON.stringify({ type: "presence_update", state }));
    },
    onMessage(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    close(code, reason) {
      closedByUser = true;
      clearReconnectTimer();
      detachAndCloseSocket(code, reason);
    },
  };
}
