import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildCloudIntentPreview,
  buildCloudManifest,
  buildDefaultHybridValidators,
  verifyPortableExitBundle,
} from "./lib/cloud.mjs";
import {
  STUDIO_ENVIRONMENT_PROFILES,
  buildCloudPanelParitySpecs,
  buildStudioCloudIntentPreview,
  buildStudioPortableExitBundle,
  buildStudioRouteParitySpec,
  createDefaultCloudManifest,
  createDefaultStudioHybridValidators,
  evaluateStudioHybridBftTopology,
  verifyStudioAnchorBundle,
} from "../packages/user/Studio/ui/src/lib/studio-cloud.ts";

test("GIVEN Studio studio-cloud.ts and tools/lib/cloud.mjs WHEN evaluating Hybrid BFT, IntentPreview hashes, and Exit Bundles THEN Studio matches CLI/MCP 1:1", async () => {
  assert.deepEqual(
    STUDIO_ENVIRONMENT_PROFILES.map((p) => p.label),
    ["Local muanode (dev)", "Muabase Cloud (anchored)", "Hybrid Federated", "Sandbox"],
  );

  const cliManifest = buildCloudManifest({
    projectSlug: "studio-parity",
    mode: "federated",
    hosting: "hybrid",
    region: "eu-central",
    custodyMode: "SHURA_CO_CUSTODY",
    targetChain: "evm_l2_calldata",
    anchorIntervalCommits: 32,
  });
  const studioManifest = createDefaultCloudManifest({
    projectSlug: "studio-parity",
    mode: "federated",
    hosting: "hybrid",
    region: "eu-central",
    custodyMode: "SHURA_CO_CUSTODY",
    targetChain: "evm_l2_calldata",
    anchorIntervalCommits: 32,
  });

  // 1:1 muabase.intent.v1 IntentPreview hash parity across provision, peers, sponsor, and exit
  for (const action of [
    "provisionInstance",
    "configureHybridPeers",
    "configureSponsorQuota",
    "exportExitSnapshot",
  ]) {
    const cliPreview = buildCloudIntentPreview({
      action,
      manifest: cliManifest,
      custodyMode: cliManifest.custodyMode,
    });
    const studioPreview = await buildStudioCloudIntentPreview({
      action,
      manifest: studioManifest,
      custodyMode: studioManifest.custodyMode,
    });
    assert.equal(studioPreview.canonicalPayload, cliPreview.canonicalPayload);
    assert.equal(studioPreview.intentHash, cliPreview.intentHash);
  }

  // Hybrid 3f + 1 BFT anti-theater parity (valid vs single-vendor trap)
  const goodStudio = evaluateStudioHybridBftTopology(
    createDefaultStudioHybridValidators("studio-parity", "eu-central"),
  );
  assert.equal(goodStudio.valid, true);
  assert.equal(goodStudio.quorumThreshold, 3);

  const singleVendor = buildDefaultHybridValidators("studio-parity").map((v) => ({
    ...v,
    operatorId: "muabase-cloud",
    role: "managed",
  }));
  const badStudio = evaluateStudioHybridBftTopology(singleVendor);
  assert.equal(badStudio.valid, false);
  assert.match(badStudio.errors.join(" "), /single-vendor BFT theater/i);

  // Studio-generated exit snapshot passes both browser WebCrypto verifier and tools/lib/cloud.mjs verifier
  const studioExit = await buildStudioPortableExitBundle(studioManifest, 256);
  const studioVerify = await verifyStudioAnchorBundle(studioExit);
  assert.equal(studioVerify.valid, true);
  const nodeVerify = verifyPortableExitBundle(studioExit);
  assert.equal(nodeVerify.valid, true);
  assert.equal(nodeVerify.stateProofValid, true);
  assert.equal(nodeVerify.diffProofValid, true);
  assert.equal(nodeVerify.checkpointValid, true);

  // 1:1 CLI & MCP parity specs exist for every /cloud panel and every Studio route
  const panelSpecs = buildCloudPanelParitySpecs(
    studioManifest,
    "https://api.cloud.muabase.dev",
  );
  for (const key of ["provision", "peers", "anchor", "sponsor", "exit"]) {
    assert.match(panelSpecs[key].cli, /--dry-run --json/);
    assert.ok(panelSpecs[key].mcpTool.startsWith("muabase_"));
  }
  for (const pathname of ["/", "/tables", "/sql", "/actions", "/edge", "/invariants", "/sdk", "/cloud", "/agents"]) {
    const routeSpec = buildStudioRouteParitySpec({
      pathname,
      endpoint: "http://localhost:8080",
      transport: "gateway",
      account: "alice",
      locale: "institutional",
      manifest: studioManifest,
    });
    assert.ok(routeSpec.cli.startsWith("mua "), `Expected pithy mua CLI for ${pathname}, got: ${routeSpec.cli}`);
    assert.ok(routeSpec.mcpTool.startsWith("muabase_"));
  }
});

test("GIVEN Muabase Studio UI files WHEN audited THEN /cloud, /sql, /edge routes, environment switcher, ExplicitIntentDrawer, and 1:1 CLI/MCP parity are wired without dark patterns", () => {
  const router = readFileSync("packages/user/Studio/ui/src/router.tsx", "utf8");
  const layout = readFileSync("packages/user/Studio/ui/src/components/studio-layout.tsx", "utf8");
  const palette = readFileSync("packages/user/Studio/ui/src/components/command-palette.tsx", "utf8");
  const cloudPage = readFileSync("packages/user/Studio/ui/src/pages/cloud-console-page.tsx", "utf8");
  const parityBar = readFileSync("packages/user/Studio/ui/src/components/agent-parity-bar.tsx", "utf8");
  const intentDrawer = readFileSync("packages/user/Studio/ui/src/components/explicit-intent-drawer.tsx", "utf8");
  const agentsHub = readFileSync("packages/user/Studio/ui/src/pages/agents-hub-page.tsx", "utf8");

  assert.ok(router.includes('path: "/cloud"'), "router.tsx must register /cloud route");
  assert.ok(router.includes("CloudConsolePage"), "router.tsx must mount CloudConsolePage");
  assert.ok(router.includes('path: "/sql"'), "router.tsx must register /sql route");
  assert.ok(router.includes("SqlWorkbenchPage"), "router.tsx must mount SqlWorkbenchPage");
  assert.ok(router.includes('path: "/edge"'), "router.tsx must register /edge route");
  assert.ok(router.includes("EdgeConsolePage"), "router.tsx must mount EdgeConsolePage");

  assert.ok(layout.includes('to: "/cloud"'), "studio-layout.tsx must link to /cloud");
  assert.ok(layout.includes('to: "/sql"'), "studio-layout.tsx must link to /sql");
  assert.ok(layout.includes('to: "/edge"'), "studio-layout.tsx must link to /edge");
  assert.ok(layout.includes("STUDIO_ENVIRONMENT_PROFILES"), "studio-layout.tsx must render environment switcher");
  assert.ok(layout.includes("AgentParityDrawer"), "studio-layout.tsx must include AgentParityDrawer");

  assert.ok(palette.includes('navigate("/cloud")'), "command-palette.tsx must jump to /cloud");
  assert.ok(palette.includes('navigate("/sql")'), "command-palette.tsx must jump to /sql");
  assert.ok(palette.includes('navigate("/edge")'), "command-palette.tsx must jump to /edge");
  assert.ok(palette.includes("STUDIO_ENVIRONMENT_PROFILES"), "command-palette.tsx must switch environments");

  assert.ok(cloudPage.includes("ExplicitIntentDrawer"), "cloud-console-page.tsx must gate actions with ExplicitIntentDrawer");
  assert.ok(cloudPage.includes("AgentParityPanel"), "cloud-console-page.tsx must include 1:1 AgentParityPanel on panels");
  assert.ok(cloudPage.includes("evaluateStudioHybridBftTopology"), "cloud-console-page.tsx must enforce Hybrid BFT check");

  assert.ok(parityBar.includes("@muabase/cli"), "agent-parity-bar.tsx must expose @muabase/cli parity");
  assert.ok(parityBar.includes("@muabase/mcp"), "agent-parity-bar.tsx must expose @muabase/mcp parity");

  assert.ok(
    intentDrawer.includes("const [confirmed, setConfirmed] = useState(false);"),
    "ExplicitIntentDrawer must keep consent unchecked by default",
  );

  assert.ok(agentsHub.includes("muabase_cloud_manage"), "agents-hub-page.tsx must expose muabase_cloud_manage");
  assert.ok(agentsHub.includes("muabase_cloud_verify_anchor"), "agents-hub-page.tsx must expose muabase_cloud_verify_anchor");
  assert.ok(agentsHub.includes("17 MCP Tools"), "agents-hub-page.tsx must reflect 17 MCP tools");

  // Data-plane vs Control-plane architectural boundary checks
  const cloudContext = readFileSync("packages/user/Studio/ui/src/context/cloud-context.tsx", "utf8");
  const studioContext = readFileSync("packages/user/Studio/ui/src/context/studio-context.tsx", "utf8");
  const mainEntry = readFileSync("packages/user/Studio/ui/src/main.tsx", "utf8");

  assert.ok(cloudContext.includes("export const CloudProvider"), "cloud-context.tsx must export CloudProvider");
  assert.ok(cloudContext.includes("export function useCloud"), "cloud-context.tsx must export useCloud");
  assert.ok(
    !studioContext.includes("provisionCloudEnvironment"),
    "studio-context.tsx must keep cloud control-plane mutations isolated in cloud-context.tsx",
  );
  assert.ok(mainEntry.includes("<CloudProvider>"), "main.tsx must mount CloudProvider inside StudioProvider");
  assert.ok(router.includes("lazy("), "router.tsx must lazy-load /cloud so self-hosted bundles stay lean");
  assert.ok(
    layout.includes("Data & Runtime") &&
      layout.includes("Verify & Build") &&
      layout.includes("Deployment & Cloud"),
    "studio-layout.tsx must group navigation into Data & Runtime, Verify & Build, and Deployment & Cloud",
  );
  assert.ok(cloudPage.includes("useCloud()"), "cloud-console-page.tsx must read control-plane state via useCloud()");
  assert.ok(
    !cloudPage.includes("cloudManifest.topology"),
    "cloud-console-page.tsx must use mode/hosting rather than removed cloudManifest.topology",
  );
});
