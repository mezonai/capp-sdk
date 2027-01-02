# Token Tip & Host Permissions Example (`ai.mezon.token-tip`)

Retained-mode Rust WebAssembly Channel App demonstrating:
1. **Runtime Permission Requests & Host Approval (`CapId::Permissions = 9`):**
   - Queries `camera`, `audio`, and `wallet.send_token` on mount (`permissions_query`).
   - Gesture-gated `permissions_request` opens the host's permission dialog (`Deny` / `Allow Once` / `Always Allow`).
   - `permissions_revoke` resets grants back to `"prompt"`.
2. **Host-Mediated Token Transfers (`CapId::Wallet = 10`):**
   - Gesture-gated `wallet_send_token` with positive integer string `amount`, uppercase `token`, `purpose: "tip"`, optional `memo`, and `idempotencyKey`.
   - Always triggers a **mandatory per-transfer host confirmation sheet** (even after `wallet.send_token` is granted).
   - Persists last receipt in device-local KV and supports gesture-gated `Share Receipt to Chat`.

## Commands (from repo root)

```bash
capp build examples/token-tip
capp doctor examples/token-tip
capp verify examples/token-tip/dist/ai.mezon.token-tip.mza --allow-unsigned
capp emu examples/token-tip --port 4310
```
