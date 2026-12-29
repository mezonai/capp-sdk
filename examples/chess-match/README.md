# Mezon Chess Match (Turn-Based API + Live Opponent Video)

Demonstrates a stateful turn-based Channel App using:
- **`ctx.caps.auth.getToken`**: Short-lived EdDSA JWT proving player identity (`sub`, `channel_id`) to `https://chess.example.com`.
- **`ctx.caps.net.fetch`**: Fetching board state (`GET`) and submitting turn-validated moves (`POST`) with optimistic sequence checking (`expectedSeq`).
- **Host-driven `setInterval` polling**: Polls `GET .../games/:channelId?sinceSeq=...` every 1500 ms via `mza_host_tick_timers` / `mza_host_next_timer_delay_ms`.
- **`ctx.caps.media.subscribeRemoteVideoTracks` + `<videoTile>`**: Displays opponent's call camera alongside the board (muted, read-only, host-direct).
- **`ctx.caps.chat.postCard`**: Gesture-gated move summary card posted to channel chat.
