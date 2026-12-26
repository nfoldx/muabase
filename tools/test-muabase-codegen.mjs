import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const CLI = "tools/muabase-cli/bin/muabase.mjs";
const TSC_BIN = resolve("sdk/headless-sdk/node_modules/.bin/tsc");

test("GIVEN a muabase.service_abi.v1 schema with private and public tables WHEN running muabase gen THEN emits strict TypeScript excluding private table reads and enforcing integer units", () => {
  const dir = mkdtempSync(join(tmpdir(), "muabase-codegen-"));
  try {
    const abiPath = join(dir, "shop.abi.json");
    const outDir = join(dir, "generated");
    const abi = {
      version: "muabase.service_abi.v1",
      service: "cold-flower",
      tables: [
        {
          name: "FlavorTable",
          visibility: "public",
          primaryKey: "slug",
          fields: [
            { name: "slug", type: "string", optional: false },
            { name: "price_cents", type: "cents", optional: false },
            { name: "stock", type: "u64", optional: false },
          ],
        },
        {
          name: "OrderTable",
          visibility: "private",
          primaryKey: "id",
          fields: [
            { name: "id", type: "u64", optional: false },
            { name: "buyer", type: "account", optional: false },
            { name: "total_cents", type: "cents", optional: false },
            { name: "receipt_hash", type: "hex32", optional: false },
          ],
        },
      ],
      actions: [
        {
          name: "reservePint",
          params: [
            { name: "slug", type: "string", optional: false },
            { name: "qty", type: "u64", optional: false },
            { name: "max_price_cents", type: "cents", optional: false },
          ],
          returns: "u64",
        },
      ],
      views: [
        {
          name: "myOrders",
          params: [],
          returnsRow: "OrderTable",
          returnsList: true,
        },
      ],
    };
    writeFileSync(abiPath, JSON.stringify(abi, null, 2), "utf8");

    const out = JSON.parse(
      execFileSync(process.execPath, [CLI, "gen", abiPath, "--out", outDir, "--json"], {
        encoding: "utf8",
      }),
    );

    assert.equal(out.ok, true);
    assert.equal(out.service, "cold-flower");
    assert.deepEqual(out.publicTables, ["FlavorTable"]);
    assert.deepEqual(out.privateTables, ["OrderTable"]);
    assert.deepEqual(out.views, ["myOrders"]);
    assert.deepEqual(out.actions, ["reservePint"]);
    assert.ok(existsSync(out.outputFile));

    const code = readFileSync(out.outputFile, "utf8");
    // Public table gets direct client query/SQL accessors; private table does NOT
    assert.match(code, /tables:\s*\{\s*FlavorTable:/s);
    assert.match(code, /async select\(whereAndTail\?: string\): Promise<FlavorTableRow\[\]>/);
    assert.match(code, /sqlSseUrl\(whereAndTail\?: string, lastEventId\?: number\): string/);
    assert.doesNotMatch(code, /tables:\s*\{[^}]*OrderTable:/s);
    // Private row interface is still emitted for the typed view return
    assert.match(code, /export interface OrderTableRow/);
    assert.match(code, /async myOrders\(\): Promise<OrderTableRow\[\]>/);
    assert.match(code, /max_price_cents: Cents;/);

    // Verify generated code compiles cleanly under `tsc --strict` when TypeScript is available
    if (existsSync(TSC_BIN)) {
      const checkFile = join(outDir, "usage.ts");
      writeFileSync(
        checkFile,
        `import { createColdFlowerClient, cents, type GeneratedTransport } from "./cold-flower.client.js";\n` +
          `const t: GeneratedTransport = { endpoint: "http://localhost:8080", account: "alice", query: async () => ({} as never), transact: async () => 1 };\n` +
          `const c = createColdFlowerClient(t);\n` +
          `void c.tables.FlavorTable.list();\n` +
          `void c.tables.FlavorTable.select("WHERE price_cents >= 1000 ORDER BY price_cents DESC");\n` +
          `void c.tables.FlavorTable.sqlSseUrl("WHERE price_cents >= 1000", 5);\n` +
          `void c.views.myOrders();\n` +
          `void c.actions.reservePint({ slug: "bastani", qty: 2, max_price_cents: cents(3000) });\n`,
        "utf8",
      );
      execFileSync(
        TSC_BIN,
        ["--noEmit", "--strict", "--target", "ES2022", "--module", "NodeNext", "--moduleResolution", "NodeNext", checkFile],
        { encoding: "utf8" },
      );
    }

    // Verify generated runtime guard rejects floats
    const jsPath = join(outDir, "guards-check.mjs");
    const runtimeBody = code
      .replace(/export type [^\n]+\n/g, "")
      .replace(/export interface [\s\S]*?\n\}\n/g, "")
      .replace(/export function create[\s\S]*$/m, "")
      .replace(/export const [^\n]+\n/g, "")
      .replace(/\(([^)]*)\): [A-Za-z0-9_]+ \{/g, "($1) {")
      .replace(/:\s*(number|string)/g, "")
      .replace(/ as [A-Za-z0-9_]+/g, "");
    writeFileSync(jsPath, runtimeBody, "utf8");
    execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { cents, bps, hex32 } from ${JSON.stringify(pathToFileURL(jsPath).href)};` +
          `import assert from "node:assert/strict";` +
          `assert.equal(cents(1500), 1500);` +
          `assert.throws(() => cents(15.5), RangeError);` +
          `assert.throws(() => bps(10001), RangeError);` +
          `assert.throws(() => hex32("0x" + "0".repeat(64)), RangeError);` +
          `assert.equal(hex32("a".repeat(64)), "0x" + "a".repeat(64));`,
      ],
      { encoding: "utf8" },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
