#!/usr/bin/env node
import { parseArgs as nodeParseArgs } from "node:util";
import { startStdioServer } from "../src/server.mjs";

function printHelp() {
  process.stdout.write(`Muabase MCP Server (v1.0.0)

Usage:
  muabase-mcp [options]

Options:
  --endpoint <url>        psinode RPC endpoint (default: $MUABASE_ENDPOINT or http://localhost:8080)
  --transport <mode>      gateway | subdomain (default: $MUABASE_TRANSPORT or gateway)
  --account <name>        Active Muabase account (default: $MUABASE_ACCOUNT or alice)
  --locale <locale>       institutional | muamalat (default: $MUABASE_LOCALE or institutional)
  -v, --version           Print version and exit
  -h, --help              Show this help message and exit

Examples:
  node tools/muabase-mcp/bin/muabase-mcp.mjs --endpoint http://localhost:8080
  MUABASE_ENDPOINT=http://muabase.localhost:8080 MUABASE_TRANSPORT=subdomain node tools/muabase-mcp/bin/muabase-mcp.mjs
`);
}

function parseCliArgs(argv) {
  let values;
  let positionals;
  try {
    ({ values, positionals } = nodeParseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
        endpoint: { type: "string" },
        transport: { type: "string" },
        account: { type: "string" },
        locale: { type: "string" },
      },
    }));
  } catch (err) {
    process.stderr.write(`${err.message}\nRun with --help for usage.\n`);
    process.exit(1);
  }
  if (positionals.length > 0) {
    process.stderr.write(`Unknown argument: ${positionals[0]}\nRun with --help for usage.\n`);
    process.exit(1);
  }
  if (values.help) {
    printHelp();
    process.exit(0);
  }
  if (values.version) {
    process.stdout.write("1.0.0\n");
    process.exit(0);
  }
  if (values.transport && values.transport !== "gateway" && values.transport !== "subdomain") {
    process.stderr.write(`Invalid --transport '${values.transport}'. Expected 'gateway' or 'subdomain'.\n`);
    process.exit(1);
  }
  if (values.locale && values.locale !== "institutional" && values.locale !== "muamalat") {
    process.stderr.write(`Invalid --locale '${values.locale}'. Expected 'institutional' or 'muamalat'.\n`);
    process.exit(1);
  }
  const opts = {};
  if (values.endpoint) opts.endpoint = values.endpoint;
  if (values.transport) opts.transport = values.transport;
  if (values.account) opts.account = values.account;
  if (values.locale) opts.locale = values.locale;
  return opts;
}

const config = parseCliArgs(process.argv.slice(2));
startStdioServer(config);
