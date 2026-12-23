/**
 * Shared zero-dependency HTTP helpers for Muabase CLI, MCP server, and anchor tools.
 */

const IPV4_RE = /^(\d{1,3}\.){3}\d{1,3}$/;

/**
 * Resolve a per-service HTTP endpoint. `gateway` transport routes through
 * `<endpoint>/api/<service><pathname>`; `subdomain` transport prepends the
 * service as a hostname label (`<service>.<host><pathname>`).
 */
export function resolveServiceUrl(endpoint, service, pathname, transport = "gateway") {
  const base = endpoint.replace(/\/$/, "");
  if (transport !== "subdomain") {
    return `${base}/api/${service}${pathname}`;
  }
  const parsed = new URL(base);
  if (IPV4_RE.test(parsed.hostname) || parsed.hostname.startsWith("[") || parsed.hostname.includes(":")) {
    throw new Error(
      `Subdomain transport cannot prepend '${service}.' to raw IP '${parsed.hostname}'. Use gateway transport or a hostname like http://muabase.localhost:8080.`,
    );
  }
  parsed.hostname = `${service}.${parsed.hostname}`;
  parsed.pathname = pathname;
  parsed.search = "";
  return parsed.toString();
}

export async function fetchJsonWithTiming(url, options = {}, fetchImpl = globalThis.fetch) {
  const t0 = performance.now();
  const res = await fetchImpl(url, options);
  const elapsedMs = Number((performance.now() - t0).toFixed(2));
  const text = await res.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = { raw: text };
  }
  return { ok: res.ok, status: res.status, elapsedMs, text, parsed };
}

export async function fetchStateProof(endpoint, { db = "service", keyHex, keyUtf8 } = {}, fetchImpl = globalThis.fetch) {
  const base = endpoint.replace(/\/$/, "");
  const url = `${base}/native/proof/state`;
  const payload = {
    db,
    ...(keyHex ? { keyHex } : { keyUtf8 }),
  };
  const res = await fetchJsonWithTiming(
    url,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    fetchImpl,
  );
  if (!res.ok) {
    const err = new Error(`State proof HTTP ${res.status} from ${url}`);
    err.status = res.status;
    err.url = url;
    err.body = res.text;
    throw err;
  }
  return { url, elapsedMs: res.elapsedMs, data: res.parsed };
}

export async function checkNodeHealth(endpoint, { timeoutMs = 0, fetchImpl = globalThis.fetch } = {}) {
  const ep = endpoint.replace(/\/$/, "");
  const url = `${ep}/common/thisservice`;
  const t0 = performance.now();
  let timer;
  try {
    const init = { method: "GET" };
    if (timeoutMs > 0) {
      const controller = new AbortController();
      timer = setTimeout(() => controller.abort(), timeoutMs);
      init.signal = controller.signal;
    }
    const res = await fetchImpl(url, init);
    return {
      connected: res.ok,
      status: res.status,
      endpoint: ep,
      latencyMs: Number((performance.now() - t0).toFixed(2)),
    };
  } catch (err) {
    return {
      connected: false,
      endpoint: ep,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
