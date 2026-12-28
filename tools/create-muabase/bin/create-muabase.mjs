#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const cliPkgPath = require.resolve("@muabase/cli/package.json");
const cliBin = join(dirname(cliPkgPath), "dist", "bin", "muabase.mjs");

const args = process.argv.slice(2);
const result = spawnSync(process.execPath, [cliBin, "init", ...args], {
  stdio: "inherit",
});
process.exit(result.status ?? 1);
