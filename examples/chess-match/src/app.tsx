import { For, Show, batch, createMemo, createSignal, defineApp } from "@mezon/capp-sdk";

export type ChessColor = "white" | "black";

export interface ChessGameState {
  seq: number;
  turn: ChessColor;
  yourColor: ChessColor;
  lastMove: string | null;
  status: string;
  board: string[]; // 64 squares: a8..h8 (0..7) down to a1..h1 (56..63)
}

const CHESS_API_ORIGIN = "https://chess.example.com";
const FILES = ["a", "b", "c", "d", "e", "f", "g", "h"] as const;
const RANKS = [8, 7, 6, 5, 4, 3, 2, 1] as const;

export function createInitialBoard(): string[] {
  const b = new Array<string>(64).fill("");
  const backWhite = ["wR", "wN", "wB", "wQ", "wK", "wB", "wN", "wR"];
  const backBlack = ["bR", "bN", "bB", "bQ", "bK", "bB", "bN", "bR"];
  for (let c = 0; c < 8; c++) {
    b[c] = backBlack[c]!;
    b[8 + c] = "bP";
    b[48 + c] = "wP";
    b[56 + c] = backWhite[c]!;
  }
  return b;
}

export function squareName(idx: number): string {
  const rank = 8 - Math.floor(idx / 8);
  const file = FILES[idx % 8] ?? "a";
  return `${file}${rank}`;
}

export function squareIndex(name: string): number {
  const file = FILES.indexOf(name[0] as (typeof FILES)[number]);
  const rank = Number(name[1]);
  if (file < 0 || !Number.isInteger(rank) || rank < 1 || rank > 8) return -1;
  return (8 - rank) * 8 + file;
}

export default defineApp({
  setup(ctx) {
    const [game, setGame] = createSignal<ChessGameState>({
      seq: 0,
      turn: "white",
      yourColor: "white",
      lastMove: null,
      status: "Connecting...",
      board: createInitialBoard(),
    });
    const [selectedSq, setSelectedSq] = createSignal<string | null>(null);
    const [busy, setBusy] = createSignal(false);
    const [opponentTrackId, setOpponentTrackId] = createSignal<string | null>(null);

    let syncInFlight = false;
    let suspended = false;
    let cachedToken: string | null = null;
    let cachedTokenExpMs = 0;
    let pollTimer: ReturnType<typeof setInterval> | undefined;
    let stopVideoSub: (() => void) | undefined;

    const getAuthToken = async (): Promise<string> => {
      const now = Date.now();
      if (cachedToken && now < cachedTokenExpMs) {
        return cachedToken;
      }
      const token = await ctx.caps.auth.getToken({ audience: CHESS_API_ORIGIN });
      cachedToken = token;
      cachedTokenExpMs = now + 240_000;
      return token;
    };

    const stopPoll = () => {
      if (pollTimer !== undefined) {
        clearInterval(pollTimer);
        pollTimer = undefined;
      }
    };

    const startPoll = () => {
      stopPoll();
      pollTimer = setInterval(() => {
        if (suspended) return;
        const st = game();
        if (st.seq === 0 || st.turn !== st.yourColor) {
          void syncGameState(st.seq);
        }
      }, 1500);
    };

    const gameUrl = (suffix = "") =>
      `${CHESS_API_ORIGIN}/v1/games/${encodeURIComponent(ctx.channel.scopedId)}${suffix}`;

    const applyServerState = (next: ChessGameState) => {
      batch(() => {
        setGame(next);
        setSelectedSq(null);
      });
    };

    const syncGameState = async (sinceSeq?: number) => {
      if (syncInFlight) return;
      syncInFlight = true;
      try {
        const token = await getAuthToken();
        const qs = sinceSeq !== undefined ? `?sinceSeq=${sinceSeq}` : "";
        const res = await ctx.caps.net.fetch(gameUrl(qs), {
          method: "GET",
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.status >= 200 && res.status < 300 && res.body) {
          const next = JSON.parse(res.body) as ChessGameState;
          if (next.seq > game().seq || game().seq === 0) {
            applyServerState(next);
          }
        }
      } catch (err) {
        ctx.log.warn("chess sync failed", { message: String(err) });
      } finally {
        syncInFlight = false;
      }
    };

    const submitMove = async (from: string, to: string) => {
      if (busy()) return;
      setBusy(true);
      try {
        const st = game();
        const token = await getAuthToken();
        const res = await ctx.caps.net.fetch(gameUrl("/move"), {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ from, to, expectedSeq: st.seq }),
        });
        if (res.status >= 200 && res.status < 300 && res.body) {
          const next = JSON.parse(res.body) as ChessGameState;
          applyServerState(next);
        } else {
          setGame({
            ...st,
            status: `Move rejected (${res.status})`,
          });
          setSelectedSq(null);
        }
      } catch (err) {
        ctx.log.warn("chess move error", { message: String(err) });
      } finally {
        setBusy(false);
      }
    };

    const handleSquarePress = (sq: string) => {
      const st = game();
      if (busy() || st.seq === 0 || st.turn !== st.yourColor) {
        setGame({ ...st, status: `Waiting for ${st.turn}` });
        return;
      }
      const curSel = selectedSq();
      const idx = squareIndex(sq);
      const piece = idx >= 0 ? st.board[idx] ?? "" : "";

      if (!curSel) {
        const prefix = st.yourColor === "white" ? "w" : "b";
        if (piece.startsWith(prefix)) {
          setSelectedSq(sq);
        }
        return;
      }
      if (curSel === sq) {
        setSelectedSq(null);
        return;
      }
      void submitMove(curSel, sq);
    };

    const shareLastMove = async (gestureToken: string) => {
      if (!ctx.caps.chat.canPostCard()) return;
      const st = game();
      await ctx.caps.chat.postCard(
        {
          title: `Chess Match (#${st.seq})`,
          subtitle: `Turn: ${st.turn} · ${ctx.user.displayName} (${st.yourColor})`,
          body: st.lastMove ? `Last move: ${st.lastMove}` : "Game started",
        },
        { gestureToken }
      );
    };

    ctx.onMount(() => {
      if (ctx.caps.media.isRemoteVideoEnabled()) {
        stopVideoSub = ctx.caps.media.subscribeRemoteVideoTracks((snap) => {
          const track = snap.callActive
            ? snap.tracks.find((t) => t.enabled && !t.muted)
            : undefined;
          setOpponentTrackId(track ? track.trackId : null);
        });
      }
      startPoll();
      void syncGameState();
    });

    ctx.onSuspend(() => {
      suspended = true;
      stopPoll();
    });

    ctx.onResume(() => {
      suspended = false;
      startPoll();
      const st = game();
      if (st.seq === 0 || st.turn !== st.yourColor) {
        void syncGameState(st.seq);
      }
    });

    ctx.onUnmount(() => {
      stopPoll();
      stopVideoSub?.();
      stopVideoSub = undefined;
    });

    const rankRows = createMemo(() =>
      RANKS.map((rank, rIdx) => ({
        key: `rank-${rank}`,
        cells: FILES.map((file, fIdx) => {
          const idx = rIdx * 8 + fIdx;
          const sq = `${file}${rank}`;
          const piece = game().board[idx] ?? "";
          const isSel = selectedSq() === sq;
          const label = isSel
            ? `[${sq}${piece ? `:${piece}` : ""}]`
            : piece
              ? `${sq}:${piece}`
              : sq;
          return { key: `sq_${sq}`, sq, label };
        }),
      }))
    );

    return () => {
      const st = game();
      const sel = selectedSq();
      const trackId = opponentTrackId();
      const rows = rankRows();
      const turnText =
        st.seq === 0
          ? st.status
          : `Seq ${st.seq} | Turn: ${st.turn} | You: ${st.yourColor} | Last: ${st.lastMove ?? "none"}`;

      return (
        <column gap="sm" padding="md" surface="card" radius="lg" width="fill">
          <row justify="space-between" align="center" width="fill">
            <text key="chess_title" value="Mezon Chess" variant="title" tone="primary" />
            <text key="chess_turn" value={turnText} variant="caption" tone="secondary" />
          </row>

          <Show when={trackId}>
            {(tid) => (
              <videoTile
                key="opponent_cam"
                trackId={tid}
                fit="contain"
                mirror={false}
                quality="medium"
                height={140}
              />
            )}
          </Show>

          <column key="board" gap="xs" surface="subtle" padding="xs" radius="md" width="fill">
            <For each={rows}>
              {(row) => (
                <row key={row.key} gap="xs" width="fill">
                  <For each={row.cells}>
                    {(cell) => (
                      <button
                        key={cell.key}
                        label={cell.label}
                        accessibilityLabel={`square-${cell.sq}`}
                        variant={sel === cell.sq ? "primary" : "secondary"}
                        weight={1}
                        onPress={() => handleSquarePress(cell.sq)}
                      />
                    )}
                  </For>
                </row>
              )}
            </For>
          </column>

          <row gap="sm" justify="space-between" width="fill">
            <button
              key="btn_refresh"
              label="Sync Turn"
              variant="secondary"
              onPress={() => void syncGameState(st.seq)}
            />
            <button
              key="btn_share_move"
              label="Share Move"
              variant="primary"
              onPress={(ev) => void shareLastMove(ev.gestureToken)}
            />
          </row>
        </column>
      );
    };
  },
});
