# Security Policy

## Reporting a Vulnerability

Muabase implements deterministic financial, escrow, arbitration, and storage primitives (`veritrie`, `muabase_core`, Wasm system/user services, and `@muabase/headless-sdk`). Please **do not** report security vulnerabilities through public GitHub issues or pull requests.

Instead, report vulnerabilities privately via **GitHub Security Advisories** ("Report a vulnerability" under the repository's **Security** tab).

### What to Include
- Affected component(s), file path(s), and commit hash or release tag
- Clear reproduction steps or a minimal proof-of-concept
- Potential impact (e.g., conservation invariant bypass, authorization bypass, state-root forgery, consensus divergence, or memory safety issue)
- Any suggested remediation or mitigation, if known

### Response Expectations
- We aim to acknowledge private reports within **72 hours**.
- We will coordinate a fix and disclosure timeline with the reporter before publishing details.

## Scope & Hygiene Reminders
- Never commit private keys (`.pem`), seed phrases, RPC credentials, or production `.env` files.
- Keep cryptographic domain separation, integer overflow checks, and conservation invariants covered by deterministic tests.
