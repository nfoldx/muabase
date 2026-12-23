/**
 * Starts an MCP server over stdio, supporting both newline-delimited JSON-RPC
 * (standard MCP stdio transport) and Content-Length framed messages.
 */
export function runStdioTransport(server) {
  let buffer = Buffer.alloc(0);
  let useContentLength = false;

  function send(response) {
    if (!response) return;
    const payload = JSON.stringify(response);
    if (useContentLength) {
      const len = Buffer.byteLength(payload, "utf8");
      process.stdout.write(`Content-Length: ${len}\r\n\r\n${payload}`);
    } else {
      process.stdout.write(`${payload}\n`);
    }
  }

  async function processMessage(raw) {
    const trimmed = raw.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      send({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      });
      return;
    }
    const response = await server.handleMessage(parsed);
    send(response);
  }

  function drain() {
    while (buffer.length > 0) {
      const str = buffer.toString("utf8");
      if (str.startsWith("Content-Length:")) {
        useContentLength = true;
        const headerEnd = buffer.indexOf("\r\n\r\n");
        if (headerEnd === -1) return;
        const header = buffer.slice(0, headerEnd).toString("utf8");
        const match = /Content-Length:\s*(\d+)/i.exec(header);
        if (!match) {
          buffer = buffer.slice(headerEnd + 4);
          continue;
        }
        const len = Number(match[1]);
        const bodyStart = headerEnd + 4;
        if (buffer.length < bodyStart + len) return;
        const body = buffer.slice(bodyStart, bodyStart + len).toString("utf8");
        buffer = buffer.slice(bodyStart + len);
        void processMessage(body);
      } else {
        const nl = buffer.indexOf("\n");
        if (nl === -1) return;
        const line = buffer.slice(0, nl).toString("utf8");
        buffer = buffer.slice(nl + 1);
        void processMessage(line);
      }
    }
  }

  process.stdin.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
    drain();
  });

  process.stdin.resume();
  return server;
}
