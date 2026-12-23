/**
 * Opinionated "Public Square" frontend generator for `muabase init --template waqf`.
 *
 * Emits BOTH:
 * 1. Typed React 19 + TypeScript source (`src/App.tsx`, `src/views/*.tsx`, `vite.config.ts`)
 *    wired directly to `@muabase/headless-sdk` and `useMuabaseTable`.
 * 2. Zero-dependency, strict-CSP (`script-src 'self'`, no external CDNs) static assets
 *    (`public/*`, `sites-deploy.json`, `scripts/preview.mjs`) ready for immediate `sites`
 *    deployment or `--mode standalone` preview without `npm install`.
 */

import { readFileSync } from "node:fs";
import { CANONICAL_TERMINOLOGY } from "./catalog.mjs";

const MERKLE_RECEIPT_MODULE_SOURCE = readFileSync(
  new URL("./merkle-receipt.mjs", import.meta.url),
  "utf8",
);

export const WAQF_STRICT_CSP =
  "default-src 'self'; " +
  "script-src 'self'; " +
  "style-src 'self'; " +
  "img-src 'self' data:; " +
  "font-src 'self'; " +
  "connect-src 'self' waqf.{{root}} evals.{{root}} payrails.{{root}} staged-tx.{{root}} custody.{{root}}; " +
  "frame-ancestors 'self'; " +
  "base-uri 'none'; " +
  "form-action 'self'; " +
  "object-src 'none';";

function buildTerminologyFallbackJson() {
  const keys = new Set([
    "waqf",
    "principal_lock",
    "evals",
    "evidence_gate",
    "zakat_tamlik",
    "payrails",
    "sadaqah_tip",
    "domain_badge",
    "amanah_custody",
    "intent_preview",
  ]);
  const map = {};
  for (const entry of CANONICAL_TERMINOLOGY) {
    if (keys.has(entry.key)) {
      map[entry.key] = {
        institutional: entry.institutional,
        muamalat: entry.muamalat,
        service: entry.service,
      };
    }
  }
  return JSON.stringify(map, null, 2);
}

export function buildWaqfPublicSquareFiles({
  appName = "waqf-public-square",
  endpoint = "http://localhost:8080",
  transport = "gateway",
  locale = "institutional",
  account = "alice",
} = {}) {
  const terminologyFallback = buildTerminologyFallbackJson();

  const indexHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta
      http-equiv="Content-Security-Policy"
      content="default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self' http://127.0.0.1:8080 http://localhost:8080; base-uri 'none'; form-action 'self'; object-src 'none';"
    />
    <title>${appName} — Muabase Public Square</title>
    <link rel="stylesheet" href="./styles.css" />
  </head>
  <body>
    <header class="topbar">
      <div class="brand">
        <span class="brand-mark" aria-hidden="true">M</span>
        <div>
          <h1 id="app-title">${appName}</h1>
          <p id="app-subtitle" class="subtitle"></p>
        </div>
      </div>
      <div class="toolbar">
        <span id="connection-pill" class="pill pill-sandbox">OFFLINE SANDBOX — UNANCHORED</span>
        <button id="locale-toggle" type="button" class="btn btn-secondary">Locale: ${locale}</button>
        <button id="passkey-btn" type="button" class="btn btn-primary">Sign in with Passkey</button>
      </div>
    </header>

    <nav class="tabs" role="tablist" aria-label="Public Square Views">
      <button type="button" class="tab is-active" data-view="endow" role="tab" aria-selected="true">Endow / Donate</button>
      <button type="button" class="tab" data-view="bounties" role="tab" aria-selected="false">Open Bounties</button>
      <button type="button" class="tab" data-view="ledger" role="tab" aria-selected="false">Public Ledger</button>
    </nav>

    <main class="container">
      <section id="view-endow" class="panel" data-panel="endow">
        <h2 id="endow-heading">Endow / Donate</h2>
        <p id="endow-explainer" class="muted"></p>
        <form id="endow-form" class="form-grid">
          <label>
            Contribution Mode
            <select id="contrib-mode">
              <option value="WAQF_CORPUS">Waqf Endowment Corpus (principal_lock)</option>
              <option value="ZAKAT_TAMLIK_100">Zakat Direct Delivery (ZAKAT_TAMLIK_100 — 0% fee)</option>
            </select>
          </label>
          <label>
            Non-Custodial Settlement Rail
            <select id="contrib-rail">
              <option value="stripe_connect">Stripe Connect (Hosted Non-Custodial Split)</option>
              <option value="evm_safe">EVM Safe Multisig (USDC / PAXG)</option>
            </select>
          </label>
          <label>
            Principal Amount (USD, exact integer dollars)
            <input id="contrib-usd" type="number" min="1" step="1" value="250" required />
          </label>
          <label>
            Optional Separate Infrastructure Tip (USD)
            <input id="contrib-tip-usd" type="number" min="0" step="1" value="0" required />
          </label>
          <label class="full-width">
            Destination Safe / Stripe Connect Account (zero platform custody)
            <input id="contrib-vault" type="text" value="0x71c9a2e4b8f013579bdf02468ace13579bdf0246" required />
          </label>
          <div class="full-width actions-row">
            <button type="submit" class="btn btn-primary">Generate Non-Custodial Intent &amp; Receipt Proof</button>
            <button id="download-receipt-btn" type="button" class="btn btn-secondary" disabled>Download veritrie.state_proof.v1 Proof</button>
          </div>
        </form>
        <pre id="endow-output" class="code-box" aria-live="polite">Submit a contribution intent to generate an offline-verifiable veritrie.state_proof.v1 receipt.</pre>
      </section>

      <section id="view-bounties" class="panel is-hidden" data-panel="bounties">
        <h2 id="bounties-heading">Open Bounties</h2>
        <p id="bounties-explainer" class="muted"></p>
        <div id="bounty-list" class="card-grid"></div>
        <hr class="divider" />
        <h3>Submit Deliverable Digest (Zero-PII 32-Byte SHA-256)</h3>
        <form id="bounty-form" class="form-grid">
          <label>
            Bounty ID
            <input id="bounty-id" type="number" min="1" step="1" value="1" required />
          </label>
          <label>
            Required Verifier Badge
            <input id="bounty-domain" type="text" value="bounty-verifier" required />
          </label>
          <label class="full-width">
            PR / Artifact SHA-256 Digest (from tools/github-attest.mjs)
            <input id="bounty-digest" type="text" placeholder="0x... (64 hex characters)" required />
          </label>
          <div class="full-width">
            <button type="submit" class="btn btn-primary">Propose to staged-tx (witnessQuorum &gt;= 2)</button>
          </div>
        </form>
        <pre id="bounty-output" class="code-box" aria-live="polite">No deliverable submitted yet.</pre>
      </section>

      <section id="view-ledger" class="panel is-hidden" data-panel="ledger">
        <h2 id="ledger-heading">Public Ledger &amp; Conservation</h2>
        <p id="ledger-explainer" class="muted"></p>
        <div class="kpi-grid" id="ledger-kpis"></div>
        <div class="tranche-card">
          <div class="tranche-header">
            <span>Quarterly Shurut Bounty Tranche Cap</span>
            <strong id="tranche-ratio"></strong>
          </div>
          <div class="progress-track">
            <div id="tranche-bar" class="progress-fill"></div>
          </div>
        </div>
        <h3>Recent Paid Deliverables &amp; Yield Attestations</h3>
        <div id="ledger-rows" class="table-wrap"></div>
        <hr class="divider" />
        <h3>Offline Receipt Proof Verifier (veritrie.state_proof.v1)</h3>
        <textarea id="proof-input" class="textarea" rows="5" placeholder="Paste any downloaded veritrie.state_proof.v1 JSON receipt proof..."></textarea>
        <div class="actions-row">
          <button id="verify-proof-btn" type="button" class="btn btn-primary">Verify Proof Offline (WebCrypto SHA-256)</button>
        </div>
        <pre id="proof-output" class="code-box" aria-live="polite">Awaiting proof JSON.</pre>
      </section>
    </main>

    <script type="module" src="./app.js"></script>
  </body>
</html>
`;

  const stylesCss = `:root {
  --bg: #f8fafc;
  --surface: #ffffff;
  --border: #e2e8f0;
  --text: #0f172a;
  --muted: #475569;
  --accent: #065f46;
  --accent-soft: #ecfdf5;
  --warn-bg: #fffbeb;
  --warn-text: #92400e;
  --ok-bg: #ecfdf5;
  --ok-text: #065f46;
}

* { box-sizing: border-box; }
body {
  margin: 0;
  font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  background: var(--bg);
  color: var(--text);
  line-height: 1.5;
}
.topbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  padding: 1rem 1.5rem;
  background: var(--surface);
  border-bottom: 1px solid var(--border);
}
.brand { display: flex; align-items: center; gap: 0.75rem; }
.brand-mark {
  display: grid;
  place-items: center;
  width: 2.25rem;
  height: 2.25rem;
  border-radius: 0.5rem;
  background: var(--accent);
  color: #fff;
  font-weight: 700;
}
.topbar h1 { margin: 0; font-size: 1.15rem; }
.subtitle { margin: 0; font-size: 0.85rem; color: var(--muted); }
.toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; }
.pill {
  padding: 0.25rem 0.65rem;
  border-radius: 999px;
  font-size: 0.75rem;
  font-weight: 600;
}
.pill-sandbox { background: var(--warn-bg); color: var(--warn-text); border: 1px solid #fde68a; }
.pill-live { background: var(--ok-bg); color: var(--ok-text); border: 1px solid #a7f3d0; }
.tabs {
  display: flex;
  gap: 0.5rem;
  padding: 0.75rem 1.5rem;
  background: var(--surface);
  border-bottom: 1px solid var(--border);
}
.tab {
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text);
  padding: 0.5rem 1rem;
  border-radius: 0.5rem;
  cursor: pointer;
  font-weight: 600;
}
.tab.is-active { background: var(--accent); color: #fff; border-color: var(--accent); }
.container { max-width: 960px; margin: 1.5rem auto; padding: 0 1rem 3rem; }
.panel {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 0.75rem;
  padding: 1.5rem;
}
.is-hidden { display: none; }
.muted { color: var(--muted); margin-top: 0; }
.form-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 1rem; }
.form-grid label { display: flex; flex-direction: column; gap: 0.35rem; font-size: 0.9rem; font-weight: 600; }
.form-grid input, .form-grid select, .textarea {
  font: inherit;
  padding: 0.55rem 0.75rem;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: #fff;
}
.full-width { grid-column: 1 / -1; }
.actions-row { display: flex; flex-wrap: wrap; gap: 0.75rem; margin-top: 0.5rem; }
.btn {
  font: inherit;
  font-weight: 600;
  padding: 0.55rem 1rem;
  border-radius: 0.5rem;
  cursor: pointer;
  border: 1px solid transparent;
}
.btn-primary { background: var(--accent); color: #fff; }
.btn-secondary { background: var(--bg); color: var(--text); border-color: var(--border); }
.btn:disabled { opacity: 0.5; cursor: not-allowed; }
.code-box {
  margin-top: 1rem;
  padding: 0.9rem;
  background: #0f172a;
  color: #e2e8f0;
  border-radius: 0.5rem;
  overflow-x: auto;
  font-size: 0.82rem;
}
.card-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 1rem; }
.bounty-card {
  border: 1px solid var(--border);
  border-radius: 0.65rem;
  padding: 1rem;
  background: var(--bg);
}
.bounty-meta { display: flex; justify-content: space-between; font-size: 0.8rem; color: var(--muted); }
.kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 0.75rem; margin-bottom: 1rem; }
.kpi {
  border: 1px solid var(--border);
  border-radius: 0.65rem;
  padding: 0.9rem;
  background: var(--accent-soft);
}
.kpi-label { font-size: 0.78rem; color: var(--muted); display: block; }
.kpi-value { font-size: 1.35rem; font-weight: 700; color: var(--accent); }
.tranche-card { border: 1px solid var(--border); border-radius: 0.65rem; padding: 1rem; margin-bottom: 1.25rem; }
.tranche-header { display: flex; justify-content: space-between; margin-bottom: 0.5rem; font-size: 0.9rem; }
.progress-track { height: 0.65rem; background: var(--border); border-radius: 999px; overflow: hidden; }
.progress-fill { height: 100%; background: var(--accent); width: 0%; }
.divider { border: 0; border-top: 1px solid var(--border); margin: 1.5rem 0; }
.table-wrap table { width: 100%; border-collapse: collapse; font-size: 0.88rem; }
.table-wrap th, .table-wrap td { text-align: left; padding: 0.55rem; border-bottom: 1px solid var(--border); }
.textarea { width: 100%; font-family: ui-monospace, SFMono-Regular, monospace; font-size: 0.82rem; }
`;

  const merkleJs = MERKLE_RECEIPT_MODULE_SOURCE;

  const appJs = `import { buildReceiptProof, verifyReceiptProof } from "./merkle.js";

const CONFIG = {
  endpoint: ${JSON.stringify(endpoint)},
  transport: ${JSON.stringify(transport)},
  account: ${JSON.stringify(account)},
};

const TERMINOLOGY = ${terminologyFallback};

const SANDBOX_STATE = {
  corpusLockedCents: 25_000_000,
  yieldAvailableCents: 320_000,
  totalDisbursedCents: 180_000,
  quarterlyCapCents: 500_000,
  quarterlyUnlockedCents: 180_000,
  bounties: [
    { id: 1, rank: 1, title: "Deterministic GitHub Attestation Bridge", category: "bounties", payoutCents: 80_000, roundId: 101 },
    { id: 2, rank: 2, title: "CPA Sukuk Statement Canonical Parser", category: "bounties", payoutCents: 60_000, roundId: 101 },
    { id: 3, rank: 3, title: "Arabic / English Accessibility Audit", category: "scholarship", payoutCents: 40_000, roundId: 101 },
  ],
  ledger: [
    { period: "2026-Q4", kind: "Yield Attestation (2-of-3 Board)", amountCents: 500_000, status: "Finalized" },
    { period: "2026-Q4", kind: "Bounty Tranche Unlock -> evals", amountCents: 180_000, status: "Paid" },
  ],
};

let activeLocale = ${JSON.stringify(locale)};
let liveConnected = false;
let latestReceiptBundle = null;

function formatUsd(cents) {
  return "$" + (Number(cents) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function t(key) {
  const entry = TERMINOLOGY[key];
  if (!entry) return key;
  return activeLocale === "muamalat" ? entry.muamalat : entry.institutional;
}

function resolveGraphql(service) {
  if (CONFIG.transport === "subdomain") {
    const u = new URL(CONFIG.endpoint);
    u.hostname = service + "." + u.hostname;
    u.pathname = "/graphql";
    return u.toString();
  }
  return CONFIG.endpoint.replace(/\\/$/, "") + "/api/" + service + "/graphql";
}

function resolveAction(service, method) {
  if (CONFIG.transport === "subdomain") {
    const u = new URL(CONFIG.endpoint);
    u.hostname = service + "." + u.hostname;
    u.pathname = "/action/" + method;
    return u.toString();
  }
  return CONFIG.endpoint.replace(/\\/$/, "") + "/api/" + service + "/action/" + method;
}

async function queryService(service, query) {
  const res = await fetch(resolveGraphql(service), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query }),
  });
  if (!res.ok) throw new Error("HTTP " + res.status);
  const json = await res.json();
  if (json.errors?.length) throw new Error(json.errors[0].message);
  return json.data;
}

function renderLabels() {
  document.getElementById("app-subtitle").textContent = t("waqf") + " · " + t("principal_lock");
  document.getElementById("locale-toggle").textContent = "Locale: " + activeLocale;
  document.getElementById("endow-heading").textContent = "Endow / Donate (" + t("payrails") + ")";
  document.getElementById("endow-explainer").textContent =
    t("zakat_tamlik") + " enforces protocolFeeDeduction === 0; optional tips route via " + t("sadaqah_tip") + ".";
  document.getElementById("bounties-heading").textContent = "Open Bounties (" + t("evals") + ")";
  document.getElementById("bounties-explainer").textContent =
    "Tasks ranked objectively by Schulze Condorcet tournaments (people are never ranked) and gated by " + t("evidence_gate") + ".";
  document.getElementById("ledger-heading").textContent = "Public Ledger (" + t("principal_lock") + ")";
  document.getElementById("ledger-explainer").textContent =
    "Corpus principal is immutably locked; only attested productive yield funds quarterly shurut-capped deliverables.";
}

function renderBounties() {
  const root = document.getElementById("bounty-list");
  root.replaceChildren();
  for (const b of SANDBOX_STATE.bounties) {
    const card = document.createElement("article");
    card.className = "bounty-card";
    const meta = document.createElement("div");
    meta.className = "bounty-meta";
    meta.textContent = "Condorcet Rank #" + b.rank + " · " + b.category;
    const title = document.createElement("h4");
    title.textContent = "#" + b.id + " — " + b.title;
    const payout = document.createElement("strong");
    payout.textContent = formatUsd(b.payoutCents) + " (0% fee)";
    card.append(meta, title, payout);
    root.appendChild(card);
  }
}

function renderLedger(agg) {
  const kpis = document.getElementById("ledger-kpis");
  kpis.replaceChildren();
  const items = [
    [t("principal_lock"), formatUsd(agg.corpusLockedCents)],
    ["Attested Yield Available", formatUsd(agg.yieldAvailableCents)],
    ["Paid Deliverables", formatUsd(agg.totalDisbursedCents)],
  ];
  for (const [label, value] of items) {
    const box = document.createElement("div");
    box.className = "kpi";
    const l = document.createElement("span");
    l.className = "kpi-label";
    l.textContent = label;
    const v = document.createElement("span");
    v.className = "kpi-value";
    v.textContent = value;
    box.append(l, v);
    kpis.appendChild(box);
  }
  const pct = agg.quarterlyCapCents > 0 ? Math.min(100, Math.round((agg.quarterlyUnlockedCents / agg.quarterlyCapCents) * 100)) : 0;
  document.getElementById("tranche-ratio").textContent =
    formatUsd(agg.quarterlyUnlockedCents) + " / " + formatUsd(agg.quarterlyCapCents) + " (" + pct + "%)";
  document.getElementById("tranche-bar").style.width = pct + "%";

  const rowsWrap = document.getElementById("ledger-rows");
  const table = document.createElement("table");
  const thead = document.createElement("thead");
  const hr = document.createElement("tr");
  for (const h of ["Period", "Entry", "Amount", "Status"]) {
    const th = document.createElement("th");
    th.textContent = h;
    hr.appendChild(th);
  }
  thead.appendChild(hr);
  const tbody = document.createElement("tbody");
  for (const row of SANDBOX_STATE.ledger) {
    const tr = document.createElement("tr");
    for (const cell of [row.period, row.kind, formatUsd(row.amountCents), row.status]) {
      const td = document.createElement("td");
      td.textContent = cell;
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  table.append(thead, tbody);
  rowsWrap.replaceChildren(table);
}

async function hydrateLiveState() {
  const pill = document.getElementById("connection-pill");
  try {
    const waqfData = await queryService(
      "waqf",
      "{ aggregateTreasury { endowmentCount totalCorpusLocked totalYieldAvailable totalDisbursed } }",
    );
    liveConnected = true;
    pill.textContent = "LIVE PSINODE — " + CONFIG.endpoint;
    pill.className = "pill pill-live";
    if (waqfData?.aggregateTreasury) {
      renderLedger({
        corpusLockedCents: Number(waqfData.aggregateTreasury.totalCorpusLocked) || SANDBOX_STATE.corpusLockedCents,
        yieldAvailableCents: Number(waqfData.aggregateTreasury.totalYieldAvailable) || SANDBOX_STATE.yieldAvailableCents,
        totalDisbursedCents: Number(waqfData.aggregateTreasury.totalDisbursed) || SANDBOX_STATE.totalDisbursedCents,
        quarterlyCapCents: SANDBOX_STATE.quarterlyCapCents,
        quarterlyUnlockedCents: SANDBOX_STATE.quarterlyUnlockedCents,
      });
    }
  } catch {
    liveConnected = false;
    pill.textContent = "OFFLINE SANDBOX — UNANCHORED";
    pill.className = "pill pill-sandbox";
    renderLedger(SANDBOX_STATE);
  }
  renderLabels();
}

function wireEvents() {
  for (const tab of document.querySelectorAll(".tab")) {
    tab.addEventListener("click", () => {
      const view = tab.dataset.view;
      for (const tBtn of document.querySelectorAll(".tab")) {
        const active = tBtn.dataset.view === view;
        tBtn.classList.toggle("is-active", active);
        tBtn.setAttribute("aria-selected", String(active));
      }
      for (const panel of document.querySelectorAll("[data-panel]")) {
        panel.classList.toggle("is-hidden", panel.dataset.panel !== view);
      }
    });
  }

  document.getElementById("locale-toggle").addEventListener("click", () => {
    activeLocale = activeLocale === "institutional" ? "muamalat" : "institutional";
    renderLabels();
    renderLedger(SANDBOX_STATE);
  });

  document.getElementById("passkey-btn").addEventListener("click", async () => {
    const btn = document.getElementById("passkey-btn");
    if (!window.PublicKeyCredential || !navigator.credentials?.get) {
      btn.textContent = "Passkey unavailable (non-HTTPS)";
      return;
    }
    try {
      const challenge = crypto.getRandomValues(new Uint8Array(32));
      await navigator.credentials.get({ publicKey: { challenge, userVerification: "preferred", timeout: 30000 } });
      btn.textContent = "Passkey Ready (" + CONFIG.account + ")";
    } catch {
      btn.textContent = "Passkey Cancelled";
    }
  });

  document.getElementById("endow-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const mode = document.getElementById("contrib-mode").value;
    const railType = document.getElementById("contrib-rail").value;
    const usd = Number.parseInt(document.getElementById("contrib-usd").value, 10);
    const tipUsd = Number.parseInt(document.getElementById("contrib-tip-usd").value, 10);
    const vault = document.getElementById("contrib-vault").value.trim();
    if (!Number.isSafeInteger(usd) || usd <= 0 || !Number.isSafeInteger(tipUsd) || tipUsd < 0) {
      document.getElementById("endow-output").textContent = "Amounts must be exact integer USD values.";
      return;
    }
    const principalCents = usd * 100;
    const sadaqahTipCents = tipUsd * 100;
    const receiptPayload = {
      mode,
      railType,
      recipientVault: vault,
      principalCents,
      sadaqahTipCents,
      protocolFeeDeduction: 0,
      custody: "segregated_explicit_intent_v2",
    };
    const keyUtf8 = "receipt/waqf/contribution/" + Date.now();
    latestReceiptBundle = await buildReceiptProof({ keyUtf8, receiptPayload, anchored: liveConnected });
    document.getElementById("download-receipt-btn").disabled = false;
    document.getElementById("endow-output").textContent = JSON.stringify(
      { intent: receiptPayload, receiptProof: latestReceiptBundle },
      null,
      2,
    );
  });

  document.getElementById("download-receipt-btn").addEventListener("click", () => {
    if (!latestReceiptBundle) return;
    const blob = new Blob([JSON.stringify(latestReceiptBundle, null, 2) + "\\n"], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "waqf-receipt.state_proof.v1.json";
    a.click();
    URL.revokeObjectURL(url);
  });

  document.getElementById("bounty-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const out = document.getElementById("bounty-output");
    const bountyId = Number.parseInt(document.getElementById("bounty-id").value, 10);
    const requiredDomain = document.getElementById("bounty-domain").value.trim();
    const digest = document.getElementById("bounty-digest").value.trim();
    if (!/^(?:0x)?[0-9a-fA-F]{64}$/.test(digest) || digest.replace(/^0x/i, "") === "0".repeat(64)) {
      out.textContent = "Zero-PII Violation: enter a non-zero 64-hex-char SHA-256 digest (0x...).";
      return;
    }
    const actionPayload = {
      namespace: "waqf",
      subject_digest: digest.startsWith("0x") ? digest.toLowerCase() : "0x" + digest.toLowerCase(),
      required_domain: requiredDomain,
      witness_quorum: 2,
      conflict_set: [CONFIG.account],
    };
    if (liveConnected) {
      try {
        const res = await fetch(resolveAction("staged-tx", "proposeEvidenceAttestation"), {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Psibase-Account": CONFIG.account },
          body: JSON.stringify(actionPayload),
        });
        out.textContent = JSON.stringify({ bountyId, status: res.status, payload: actionPayload }, null, 2);
        return;
      } catch (err) {
        out.textContent = "Dispatch failed: " + String(err);
        return;
      }
    }
    out.textContent = JSON.stringify(
      { mode: "offline-sandbox-preview", service: "staged-tx", method: "proposeEvidenceAttestation", bountyId, data: actionPayload },
      null,
      2,
    );
  });

  document.getElementById("verify-proof-btn").addEventListener("click", async () => {
    const raw = document.getElementById("proof-input").value.trim();
    const out = document.getElementById("proof-output");
    try {
      const parsed = JSON.parse(raw);
      const res = await verifyReceiptProof(parsed);
      out.textContent = JSON.stringify(res, null, 2);
    } catch (err) {
      out.textContent = JSON.stringify({ valid: false, reason: err instanceof Error ? err.message : String(err) }, null, 2);
    }
  });
}

renderLabels();
renderBounties();
renderLedger(SANDBOX_STATE);
wireEvents();
hydrateLiveState();
`;

  // Typed React 19 + TypeScript source wired directly to @muabase/headless-sdk & useMuabaseTable
  const reactAppTsx = `import React, { useState } from "react";
import { useMuabaseTable, buildSingleEntryReceiptProof, verifySingleEntryReceiptProof } from "@muabase/headless-sdk";
import { muabase } from "./client.ts";

type ViewTab = "endow" | "bounties" | "ledger";

export function App() {
  const [view, setView] = useState<ViewTab>("endow");
  const [locale, setLocale] = useState<"institutional" | "muamalat">(${JSON.stringify(locale)});
  const [usdAmount, setUsdAmount] = useState<number>(250);
  const [tipUsd, setTipUsd] = useState<number>(0);
  const [receiptJson, setReceiptJson] = useState<string>("");
  const [digestInput, setDigestInput] = useState<string>("");

  const { data: treasuryData, loading } = useMuabaseTable<{
    aggregateTreasury?: {
      endowmentCount: number;
      totalCorpusLocked: number;
      totalYieldAvailable: number;
      totalDisbursed: number;
    };
  }>({
    client: muabase,
    service: "waqf",
    table: "EndowmentTable",
    query: "{ aggregateTreasury { endowmentCount totalCorpusLocked totalYieldAvailable totalDisbursed } }",
  });

  const handleGenerateReceipt = async () => {
    const bundle = await buildSingleEntryReceiptProof({
      keyUtf8: \`receipt/waqf/contribution/\${Date.now()}\`,
      receiptPayload: {
        mode: "ZAKAT_TAMLIK_100",
        principalCents: Math.trunc(usdAmount) * 100,
        sadaqahTipCents: Math.trunc(tipUsd) * 100,
        protocolFeeDeduction: 0,
      },
    });
    const verified = await verifySingleEntryReceiptProof(bundle);
    setReceiptJson(JSON.stringify({ verified, bundle }, null, 2));
  };

  const handleSubmitBountyDigest = async () => {
    await muabase.stagedTx.proposeEvidenceAttestation({
      namespace: "waqf",
      subjectDigest: digestInput,
      requiredDomain: "bounty-verifier",
      witnessQuorum: 2,
    });
  };

  return (
    <div className="container">
      <header className="topbar">
        <h1>${appName}</h1>
        <button type="button" onClick={() => setLocale(locale === "institutional" ? "muamalat" : "institutional")}>
          Locale: {locale}
        </button>
      </header>
      <nav className="tabs">
        <button type="button" onClick={() => setView("endow")}>Endow / Donate</button>
        <button type="button" onClick={() => setView("bounties")}>Open Bounties</button>
        <button type="button" onClick={() => setView("ledger")}>Public Ledger</button>
      </nav>
      {view === "endow" && (
        <section className="panel">
          <h2>Endow / Donate (Zero-Fee ZAKAT_TAMLIK_100 / Waqf Corpus)</h2>
          <input type="number" min={1} step={1} value={usdAmount} onChange={(e) => setUsdAmount(Number(e.target.value))} />
          <input type="number" min={0} step={1} value={tipUsd} onChange={(e) => setTipUsd(Number(e.target.value))} />
          <button type="button" onClick={handleGenerateReceipt}>Generate Offline Merkle Receipt</button>
          {receiptJson && <pre>{receiptJson}</pre>}
        </section>
      )}
      {view === "bounties" && (
        <section className="panel">
          <h2>Open Bounties (evals Condorcet + staged-tx Bayyinah)</h2>
          <input
            type="text"
            placeholder="0x... (64-hex SHA-256 deliverable digest)"
            value={digestInput}
            onChange={(e) => setDigestInput(e.target.value)}
          />
          <button type="button" onClick={handleSubmitBountyDigest}>Submit to staged-tx</button>
        </section>
      )}
      {view === "ledger" && (
        <section className="panel">
          <h2>Public Ledger (principal_lock Conservation)</h2>
          <pre>{loading ? "Loading live VeriTrie state..." : JSON.stringify(treasuryData ?? { mode: "OFFLINE SANDBOX — UNANCHORED" }, null, 2)}</pre>
        </section>
      )}
    </div>
  );
}
`;

  const viteConfigTs = `import { defineConfig } from "vite";

export default defineConfig({
  build: {
    outDir: "public",
    minify: true,
    sourcemap: false,
  },
});
`;

  const sitesDeployJson = JSON.stringify(
    [
      {
        sender: account,
        service: "sites",
        method: "enableSpa",
        data: { enable: true },
      },
      {
        sender: account,
        service: "sites",
        method: "setCsp",
        data: {
          path: "*",
          csp: WAQF_STRICT_CSP,
        },
      },
      {
        sender: account,
        service: "sites",
        method: "storeSys",
        data: {
          path: "/index.html",
          contentType: "text/html",
          contentEncoding: null,
          contentFile: "public/index.html",
        },
      },
      {
        sender: account,
        service: "sites",
        method: "storeSys",
        data: {
          path: "/styles.css",
          contentType: "text/css",
          contentEncoding: null,
          contentFile: "public/styles.css",
        },
      },
      {
        sender: account,
        service: "sites",
        method: "storeSys",
        data: {
          path: "/app.js",
          contentType: "text/javascript",
          contentEncoding: null,
          contentFile: "public/app.js",
        },
      },
      {
        sender: account,
        service: "sites",
        method: "storeSys",
        data: {
          path: "/merkle.js",
          contentType: "text/javascript",
          contentEncoding: null,
          contentFile: "public/merkle.js",
        },
      },
    ],
    null,
    2,
  ) + "\n";

  const previewServerMjs = `#!/usr/bin/env node
// Zero-dependency strict-CSP local preview server for the Waqf Public Square static bundle.
import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { extname, resolve } from "node:path";

const PUBLIC_DIR = resolve(new URL("../public", import.meta.url).pathname);
const PORT = Number(process.env.PORT || 4173);
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};
const STRICT_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self' http://127.0.0.1:8080 http://localhost:8080; frame-ancestors 'self'; base-uri 'none'; form-action 'self'; object-src 'none';";

const server = createServer((req, res) => {
  const rawPath = (req.url || "/").split("?")[0];
  const rel = rawPath === "/" ? "index.html" : rawPath.replace(/^\\/+/, "");
  const full = resolve(PUBLIC_DIR, rel);
  if (!full.startsWith(PUBLIC_DIR) || !existsSync(full)) {
    res.writeHead(404, { "Content-Type": "text/plain", "Content-Security-Policy": STRICT_CSP });
    res.end("Not found");
    return;
  }
  const body = readFileSync(full);
  res.writeHead(200, {
    "Content-Type": MIME[extname(full)] || "application/octet-stream",
    "Content-Security-Policy": STRICT_CSP,
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
});

server.listen(PORT, "127.0.0.1", () => {
  process.stdout.write(\`Waqf Public Square preview listening on http://127.0.0.1:\${PORT}\\n\`);
});
`;

  return {
    "public/index.html": indexHtml,
    "public/styles.css": stylesCss,
    "public/merkle.js": merkleJs,
    "public/app.js": appJs,
    "src/App.tsx": reactAppTsx,
    "vite.config.ts": viteConfigTs,
    "sites-deploy.json": sitesDeployJson,
    "scripts/preview.mjs": previewServerMjs,
  };
}
