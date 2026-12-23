import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { REPO_ROOT } from "./agent-targets.mjs";

/**
 * Canonical Muabase service catalog, 30-key dual-locale terminology dictionary,
 * and hardcoded protocol invariants loaded from the single-source `spec/protocol-manifest.json`.
 * Zero runtime dependencies; resolves cleanly both in-repo and inside staged npm tarballs.
 */
export const PROTOCOL_MANIFEST = JSON.parse(
  readFileSync(resolve(REPO_ROOT, "spec/protocol-manifest.json"), "utf8"),
);

export const MUABASE_SERVICES = PROTOCOL_MANIFEST.services;
export const CANONICAL_TERMINOLOGY = PROTOCOL_MANIFEST.terminology;
export const MUABASE_INVARIANTS = PROTOCOL_MANIFEST.invariants;

export const CANONICAL_SERVICE_SLUGS = new Set(MUABASE_SERVICES.map((s) => s.slug));

export function translateTerminology(query = "") {
  const q = String(query || "").toLowerCase().trim();
  if (!q) return CANONICAL_TERMINOLOGY;
  return CANONICAL_TERMINOLOGY.filter(
    (t) =>
      t.key.toLowerCase().includes(q) ||
      t.institutional.toLowerCase().includes(q) ||
      t.muamalat.toLowerCase().includes(q) ||
      t.service.toLowerCase().includes(q),
  );
}
