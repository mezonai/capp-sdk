# Mello Board Example (`ai.mezon.mello`)

Retained-mode Rust WebAssembly Channel App porting the **Mello Kanban Board** ([`nccasia/mello`](https://github.com/nccasia/mello), `https://mello.mezon.vn` / `https://mello.mezon.vn/api`) using [`mezon-capp-sdk`](../../sdks/rust/mezon-capp-sdk) with zero external crates.

Board-first read-only viewer: on mount only a compact 1-line header and top-aligned Kanban columns are shown (4 columns side-by-side at regular width, stacking vertically in compact viewports). Workspace/board switching and search/column/label filtering live in collapsible **Boards** and **Filter** popovers.

## API & Auth Flow (Matching `nccasia/mello`)
1. **Mezon Login:** `POST https://mello.mezon.vn/api/auth/mezon-login` with `{"hashData": "<standard-base64(webAppData)>"}` → stores `access_token` and user badge in device-local KV (`mello_access_token`, `mello_user_badge`).
2. **Workspaces:** `GET https://mello.mezon.vn/api/workspaces` with `Authorization: Bearer <access_token>` → restores last selected `mello_workspace_id` or picks the first workspace.
3. **Open Boards:** `GET https://mello.mezon.vn/api/workspaces/{workspaceId}/boards` (filtering out boards with `closed_at`) → restores `mello_board_id` or picks the first open board.
4. **Board Detail:** `GET https://mello.mezon.vn/api/boards/{boardId}` → renders non-archived columns and tickets sorted using full 64-bit sparse `position` values (`1 << 32` gaps) with rich read-only ticket cards (labels or `Task`, `TICKET-CODE`, title, `is_visible_on_card` custom fields, due date with overdue indicator suppressed in Done columns, checklist `✓ done/total`, comments, attachments, GitHub link badges, and PIC/member assignees).
5. **401 Auto Re-auth & Cancellation:** Because Mello's `/auth/refresh` relies on an HttpOnly cookie and `CapId::Net` runs cookie-less (`credentials: "omit"`), any HTTP `401` clears `mello_access_token`, fetches a fresh Mezon host session, re-logs in once, and replays the exact failed API request. Superseded in-flight requests are cancelled via `caps.cancel()`.
6. **Offline Demo Board Fallback:** If live Mezon login fails or is blocked and no board is loaded yet, the app automatically renders a sample Mello Kanban board marked `Demo Mode` in the header subtitle. Click **Re-auth** (or **Refresh**) with a signed Mezon session to transition to live boards.
7. **Host Actions:**
   - **Open in Mello** (`CapId::Chat` method `4`, gesture-gated) opens `https://mello.mezon.vn/boards/{boardId}` (or `https://mello.mezon.vn` in Demo Mode).
   - **Share Board** (`CapClient::chat_post_card`, gesture-gated) posts the active board title, workspace, total ticket count, and per-column breakdown to the channel.

## Commands (from repo root)

```bash
capp build examples/mello
capp doctor examples/mello
capp verify examples/mello/dist/ai.mezon.mello.mza --allow-unsigned
capp emu examples/mello --port 4310
node --test examples/mello/test/mello.test.mjs
```

> **Live `mello.mezon.vn` Notes:**
> - Live `https://mello.mezon.vn` restricts browser CORS (`CORS_ALLOWED_ORIGINS=https://mello.mezon.vn`), so browser-based `capp emu` on `http://127.0.0.1` automatically falls back to **Demo Mode**, while native Mezon WAMR hosts and Node `CapabilityBroker` perform `CapId::Net` requests outside browser CORS.
> - Mello's `/api/auth/mezon-login` expects a numeric 64-bit Mezon Snowflake `user.id` and verifies `HMAC-SHA256(md5(MEZON_APP_TOKEN), "WebAppData")`.
