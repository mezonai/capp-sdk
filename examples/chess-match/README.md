# Mezon Chess Match (Auto-Login + Private Voice Room + Turn-Based API)

Demonstrates a stateful turn-based Channel App with a private, channel-less voice/video room:
- **`defineApp({ auth: { autoLogin: true, loginUrl } })`**: Automatically exchanges Mezon's `/mezon.api.Mezon/GenerateHashChannelApps` host session (`CapId.AUTH` method `2`) for a Chess backend session token, retries once with `forceRefresh: true` on `401`, and renders the signed-in Mezon user banner.
- **`verifyMezonWebAppData` (`@mezon/capp-sdk/auth`)**: Constant-time backend HMAC verification in [`server/chess-server.ts`](./server/chess-server.ts) plus a random per-match `voiceRoomKey`.
- **`capabilities.sfu_voice_room` (`ctx.caps.media.joinVoiceRoom`, `setMicrophoneEnabled`, `setCameraEnabled`, `setScreenShareEnabled`, `leaveVoiceRoom`)**: Lets players inside the Chess app join an isolated private SFU voice/video room (invisible to outsiders and outside clan voice lists) and share their camera or screen into host-direct `<videoTile>` elements.
- **`ctx.auth.fetch` (`CapId.NET`) & `setInterval` polling**: Fetching board state (`GET`) and submitting turn-validated moves (`POST`) with optimistic sequence checking (`expectedSeq`).
- **`ctx.caps.chat.postCard`**: Gesture-gated move summary card posted to channel chat.

## Local Web End-to-End Test

From the `capp-sdk` workspace root:

```bash
npm run build
npm run test:web-local --workspace=@mezon/example-chess-match
```
