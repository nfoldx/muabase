import { existsSync, readFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const MARKER = Symbol.for("muabase.sdk.test.tsLoaderRegistered");

if (!(globalThis)[MARKER]) {
  (globalThis)[MARKER] = true;

  const __dirname = dirname(fileURLToPath(import.meta.url));
  const sdkRoot = resolve(__dirname, "..");
  const distPrefix = pathToFileURL(resolve(sdkRoot, "dist")).href + "/";
  const srcPrefix = pathToFileURL(resolve(sdkRoot, "src")).href + "/";

  registerHooks({
    resolve(specifier, context, nextResolve) {
      const parentUrl = context.parentURL ?? "";

      // Map ../dist/*.js (or full file URL under sdk/headless-sdk/dist/) to src/*.ts when dist is not built
      if (specifier.endsWith(".js")) {
        let candidateUrl = null;
        if (specifier.startsWith(".") && parentUrl) {
          const resolvedUrl = new URL(specifier, parentUrl).href;
          if (resolvedUrl.startsWith(distPrefix)) {
            const distPath = fileURLToPath(resolvedUrl);
            if (!existsSync(distPath)) {
              candidateUrl = srcPrefix + resolvedUrl.slice(distPrefix.length).replace(/\.js$/, ".ts");
            }
          } else if (resolvedUrl.startsWith(srcPrefix)) {
            const jsPath = fileURLToPath(resolvedUrl);
            if (!existsSync(jsPath)) {
              candidateUrl = resolvedUrl.replace(/\.js$/, ".ts");
            }
          }
        } else if (specifier.startsWith(distPrefix)) {
          const distPath = fileURLToPath(specifier);
          if (!existsSync(distPath)) {
            candidateUrl = srcPrefix + specifier.slice(distPrefix.length).replace(/\.js$/, ".ts");
          }
        }

        if (candidateUrl && existsSync(fileURLToPath(candidateUrl))) {
          return {
            shortCircuit: true,
            url: candidateUrl,
            format: "module-typescript",
          };
        }
      }

      return nextResolve(specifier, context);
    },

    load(url, context, nextLoad) {
      if (url.startsWith(srcPrefix) && url.endsWith(".ts")) {
        const source = readFileSync(fileURLToPath(url), "utf8");
        const stripped = stripTypeScriptTypes(source, { mode: "strip" });
        return {
          shortCircuit: true,
          format: "module",
          source: stripped,
        };
      }
      return nextLoad(url, context);
    },
  });
}
