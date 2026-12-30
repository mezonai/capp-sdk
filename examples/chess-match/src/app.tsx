import {
  EMPTY_VOICE_SESSION_SNAPSHOT,
  Show,
  batch,
  createMemo,
  createSignal,
  defineApp,
  type VoiceSessionSnapshot,
} from "@mezon/capp-sdk";
import {
  FILES,
  applyChessMove,
  computeCapturedAndMaterial,
  createInitialBoard,
  findKingIndex,
  getLegalMovesFrom,
  isInCheck,
  oppositeColor,
  pieceColor,
  pieceSymbol,
  squareIndex,
  squareName,
  type ChessColor,
  type ChessGameState,
  type ChessMoveRecord,
  type ChessPosition,
  type ChessSeat,
  type GameOutcome,
  type PromotionPiece,
} from "./chess-engine.js";

export {
  applyChessMove,
  createInitialBoard,
  pieceSymbol,
  squareIndex,
  type ChessColor,
  type ChessGameState,
  type ChessMoveRecord,
  type ChessSeat,
  type GameOutcome,
  type PromotionPiece,
};

const CHESS_API_ORIGIN = "https://chess.example.com";
const DISPLAY_INDICES = [0, 1, 2, 3, 4, 5, 6, 7] as const;

function toChessPosition(st: ChessGameState): ChessPosition {
  return {
    board: st.board,
    turn: st.turn,
    castling: st.castling ?? { wK: true, wQ: true, bK: true, bQ: true },
    enPassant: st.enPassant ?? null,
    halfMoveClock: st.halfMoveClock ?? 0,
    fullMoveNumber: st.fullMoveNumber ?? 1,
  };
}

function parseLastMoveSquares(lastMove: string | null): [string, string] | null {
  if (!lastMove) return null;
  const parts = lastMove.split("->");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  return [parts[0], parts[1]];
}

function outcomeBannerText(st: ChessGameState, checkedColor: ChessColor | null): string | null {
  const outcome = st.outcome ?? "playing";
  if (outcome === "checkmate") {
    const winLabel = st.winner === "black" ? "Black" : "White";
    return `CHECKMATE — ${winLabel} wins!`;
  }
  if (outcome === "stalemate") {
    return "STALEMATE — Draw";
  }
  if (outcome === "draw_insufficient") {
    return "DRAW — Insufficient material";
  }
  if (outcome === "draw_50move") {
    return "DRAW — 50-move rule";
  }
  if (outcome === "resigned") {
    const winLabel = st.winner === "black" ? "Black" : "White";
    const loseLabel = oppositeColor(st.winner ?? "white") === "black" ? "Black" : "White";
    return `RESIGNED — ${loseLabel} resigned, ${winLabel} wins!`;
  }
  if (checkedColor) {
    const kingSide = checkedColor === "white" ? "White" : "Black";
    return `CHECK! ${kingSide} king is under attack`;
  }
  return null;
}

function formatMoveHistoryLine(history: readonly ChessMoveRecord[]): string {
  if (history.length === 0) return "";
  const pairs: string[] = [];
  for (let i = 0; i < history.length; i += 2) {
    const w = history[i];
    const b = history[i + 1];
    const moveNum = Math.floor(i / 2) + 1;
    if (w && b) pairs.push(`${moveNum}. ${w.san} ${b.san}`);
    else if (w) pairs.push(`${moveNum}. ${w.san}`);
  }
  const visible = pairs.slice(-8);
  const prefix = pairs.length > visible.length ? "... " : "";
  return `${prefix}${visible.join("  ")}`;
}

function formatCapturedGlyphs(pieces: readonly string[]): string {
  if (pieces.length === 0) return "-";
  return pieces.map((p) => pieceSymbol(p)).join("");
}

export default defineApp({
  auth: {
    autoLogin: true,
    loginUrl: `${CHESS_API_ORIGIN}/v1/auth/mezon`,
  },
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
    const [pendingPromotion, setPendingPromotion] = createSignal<{ from: string; to: string } | null>(null);
    const [flipOverride, setFlipOverride] = createSignal<boolean | null>(null);
    const [busy, setBusy] = createSignal(false);
    const [errorMsg, setErrorMsg] = createSignal<string | null>(null);
    const [opponentTrackId, setOpponentTrackId] = createSignal<string | null>(null);
    const [opponentScreenTrackId, setOpponentScreenTrackId] = createSignal<string | null>(null);
    const [voiceSession, setVoiceSession] = createSignal<VoiceSessionSnapshot>({
      ...EMPTY_VOICE_SESSION_SNAPSHOT,
      participants: [],
    });

    let syncInFlight = false;
    let suspended = false;
    let pollTimer: ReturnType<typeof setInterval> | undefined;
    let stopVideoSub: (() => void) | undefined;
    let stopVoiceSub: (() => void) | undefined;

    const authedNet = ctx.auth!;

    const isFlipped = createMemo(() => {
      const ov = flipOverride();
      if (ov !== null) return ov;
      return game().yourColor === "black";
    });

    const isPlaying = createMemo(() => (game().outcome ?? "playing") === "playing");

    const isMyTurn = createMemo(() => {
      const st = game();
      return st.seq > 0 && isPlaying() && st.yourColor !== "spectator" && st.turn === st.yourColor;
    });

    const checkedColor = createMemo<ChessColor | null>(() => {
      const st = game();
      if (st.seq === 0) return null;
      if (st.inCheck !== undefined) return st.inCheck;
      return isInCheck(st.board, st.turn) ? st.turn : null;
    });

    const legalTargetSquares = createMemo(() => {
      const sel = selectedSq();
      const set = new Set<string>();
      if (!sel || !isMyTurn()) return set;
      const legal = getLegalMovesFrom(toChessPosition(game()), sel);
      for (const mv of legal) {
        set.add(mv.to);
      }
      return set;
    });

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
        if (st.seq === 0 || st.yourColor === "spectator" || st.turn !== st.yourColor || !isPlaying()) {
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
        setPendingPromotion(null);
        setErrorMsg(null);
      });
    };

    const syncGameState = async (sinceSeq?: number) => {
      if (syncInFlight) return;
      syncInFlight = true;
      try {
        const qs = sinceSeq !== undefined ? `?sinceSeq=${sinceSeq}` : "";
        const res = await authedNet.fetch(gameUrl(qs), { method: "GET" });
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

    const parseErrorFromBody = (body: string, fallback: string): string => {
      try {
        const parsed = JSON.parse(body) as { error?: string };
        return parsed.error ? String(parsed.error) : fallback;
      } catch {
        return fallback;
      }
    };

    const submitMove = async (from: string, to: string, promotion?: PromotionPiece) => {
      if (busy()) return;
      setBusy(true);
      try {
        const st = game();
        const res = await authedNet.fetch(gameUrl("/move"), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            from,
            to,
            expectedSeq: st.seq,
            ...(promotion ? { promotion } : {}),
          }),
        });
        if (res.status >= 200 && res.status < 300 && res.body) {
          const next = JSON.parse(res.body) as ChessGameState;
          applyServerState(next);
        } else {
          batch(() => {
            setErrorMsg(parseErrorFromBody(res.body, `Move rejected (${res.status})`));
            setSelectedSq(null);
            setPendingPromotion(null);
          });
        }
      } catch (err) {
        ctx.log.warn("chess move error", { message: String(err) });
        setErrorMsg(String(err));
      } finally {
        setBusy(false);
      }
    };

    const submitAction = async (suffix: "/resign" | "/rematch", payload: Record<string, unknown> = {}) => {
      if (busy()) return;
      setBusy(true);
      try {
        const res = await authedNet.fetch(gameUrl(suffix), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (res.status >= 200 && res.status < 300 && res.body) {
          const next = JSON.parse(res.body) as ChessGameState;
          applyServerState(next);
        } else {
          setErrorMsg(parseErrorFromBody(res.body, `Action failed (${res.status})`));
        }
      } catch (err) {
        ctx.log.warn("chess action error", { message: String(err) });
        setErrorMsg(String(err));
      } finally {
        setBusy(false);
      }
    };

    const handleSquarePress = (sq: string) => {
      const st = game();
      setErrorMsg(null);
      if (pendingPromotion()) {
        setPendingPromotion(null);
      }
      if (st.seq === 0 || busy()) return;
      if (st.yourColor === "spectator") {
        setErrorMsg("Spectating live match — moves are disabled");
        return;
      }
      if (!isPlaying()) {
        setErrorMsg("Game over — press Rematch to play again");
        return;
      }
      if (st.turn !== st.yourColor) {
        setErrorMsg(`Wait for ${st.turn} to move`);
        return;
      }

      const pos = toChessPosition(st);
      const curSel = selectedSq();
      const idx = squareIndex(sq);
      const piece = idx >= 0 ? st.board[idx] ?? "" : "";
      const clickedColor = pieceColor(piece);

      if (!curSel) {
        if (clickedColor === st.yourColor) {
          const legal = getLegalMovesFrom(pos, sq);
          if (legal.length === 0) {
            setErrorMsg(`No legal moves from ${sq}`);
          } else {
            setSelectedSq(sq);
          }
        }
        return;
      }

      if (curSel === sq) {
        setSelectedSq(null);
        return;
      }

      if (clickedColor === st.yourColor) {
        const legal = getLegalMovesFrom(pos, sq);
        if (legal.length === 0) {
          setErrorMsg(`No legal moves from ${sq}`);
          setSelectedSq(null);
        } else {
          setSelectedSq(sq);
        }
        return;
      }

      const candidates = getLegalMovesFrom(pos, curSel).filter((m) => m.to === sq);
      if (candidates.length === 0) {
        setErrorMsg(`Illegal move: ${curSel}->${sq}`);
        setSelectedSq(null);
        return;
      }

      if (candidates.some((m) => m.promotion !== undefined)) {
        batch(() => {
          setSelectedSq(null);
          setPendingPromotion({ from: curSel, to: sq });
        });
        return;
      }

      void submitMove(curSel, sq);
    };

    const shareLastMove = async (gestureToken: string) => {
      if (!ctx.caps.chat.canPostCard()) return;
      const st = game();
      const speaker = authedNet.hostSession()?.user.displayName ?? ctx.user.displayName;
      const banner =
        st.outcome && st.outcome !== "playing"
          ? outcomeBannerText(st, checkedColor())
          : null;
      const lastSummary = st.lastMove ? `Last move: ${st.lastMove}` : "Game started";
      await ctx.caps.chat.postCard(
        {
          title: `Chess Match (#${st.seq})`,
          subtitle: `Turn: ${st.turn} · ${speaker} (${st.yourColor})`,
          body: banner ? `${banner} · ${lastSummary}` : lastSummary,
        },
        { gestureToken }
      );
    };

    ctx.onMount(() => {
      if (ctx.caps.media.isRemoteVideoEnabled()) {
        stopVideoSub = ctx.caps.media.subscribeRemoteVideoTracks((snap) => {
          const camTrack = snap.callActive
            ? snap.tracks.find((t) => t.source !== "screen" && t.enabled && !t.muted)
            : undefined;
          const screenTrack = snap.callActive
            ? snap.tracks.find((t) => t.source === "screen" && t.enabled && !t.muted)
            : undefined;
          batch(() => {
            setOpponentTrackId(camTrack ? camTrack.trackId : null);
            setOpponentScreenTrackId(screenTrack ? screenTrack.trackId : null);
          });
        });
      }
      if (ctx.caps.media.isVoiceRoomEnabled()) {
        stopVoiceSub = ctx.caps.media.subscribeVoiceSession((snap) => {
          setVoiceSession(snap);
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
      if (st.seq === 0 || st.yourColor === "spectator" || st.turn !== st.yourColor || !isPlaying()) {
        void syncGameState(st.seq);
      }
    });

    ctx.onUnmount(() => {
      stopPoll();
      stopVideoSub?.();
      stopVideoSub = undefined;
      stopVoiceSub?.();
      stopVoiceSub = undefined;
    });

    return () => {
      const st = game();
      const sel = selectedSq();
      const promo = pendingPromotion();
      const flipped = isFlipped();
      const targets = legalTargetSquares();
      const checked = checkedColor();
      const kingCheckSq = checked ? squareName(findKingIndex(st.board, checked)) : "";
      const lastPair = parseLastMoveSquares(st.lastMove);
      const trackId = opponentTrackId();
      const screenTrackId = opponentScreenTrackId();
      const voice = voiceSession();
      const voiceEnabled = ctx.caps.media.isVoiceRoomEnabled();
      const authUser = authedNet.hostSession()?.user;
      const authStatus = authedNet.status();
      const authError = authedNet.error();
      const authText = authUser
        ? `Signed in: ${authUser.displayName}${authUser.username ? ` (@${authUser.username})` : ""}`
        : authStatus === "authenticating"
          ? "Signing in with Mezon session..."
          : authError
            ? `Auth error: ${authError}`
            : "Connecting...";

      const voiceStatusText =
        voice.state === "connected"
          ? `Voice: Connected (${Math.max(1, voice.participants.length)} in room)`
          : voice.state === "connecting"
            ? "Voice: Connecting..."
            : "Voice: Private room idle";

      const lastLabel = st.lastMoveSan
        ? `${st.lastMoveSan} (${st.lastMove})`
        : (st.lastMove ?? "none");
      const turnText =
        st.seq === 0
          ? st.status
          : `Seq ${st.seq} | Turn: ${st.turn} | You: ${st.yourColor} | Last: ${lastLabel}`;

      const bannerText = outcomeBannerText(st, checked);
      const err = errorMsg();
      const captured = computeCapturedAndMaterial(st.board, st.history);
      const whiteName = st.players?.white?.displayName ?? "White";
      const blackName = st.players?.black?.displayName ?? "Black";
      const whiteLead = captured.materialDiff > 0 ? ` (+${captured.materialDiff})` : "";
      const blackLead = captured.materialDiff < 0 ? ` (+${Math.abs(captured.materialDiff)})` : "";
      const capturedLine = `W ${whiteName}: [${formatCapturedGlyphs(captured.capturedByWhite)}]${whiteLead}  |  B ${blackName}: [${formatCapturedGlyphs(captured.capturedByBlack)}]${blackLead}`;
      const historyLine = formatMoveHistoryLine(st.history ?? []);

      return (
        <column key="root_col" gap="sm" padding="md" surface="card" radius="lg" width="fill">
          <row key="hdr_row" justify="space-between" align="center" width="fill">
            <text key="chess_title" value="Mezon Chess" variant="title" tone="primary" />
            <text key="chess_auth" value={authText} variant="caption" tone="secondary" />
          </row>

          <row key="status_row" justify="space-between" align="center" width="fill">
            <text key="chess_turn" value={turnText} variant="caption" tone="secondary" />
            <text key="chess_status" value={st.status} variant="caption" tone="primary" />
          </row>

          <text key="chess_captured" value={capturedLine} variant="caption" tone="muted" />

          <Show when={bannerText}>
            {(msg) => (
              <row key="outcome_banner" padding="xs" surface="elevated" border="strong" radius="sm" width="fill" justify="center">
                <text
                  key="outcome_banner_text"
                  value={msg}
                  variant="subtitle"
                  tone={!isPlaying() ? "danger" : "status.warning"}
                />
              </row>
            )}
          </Show>

          <Show when={err}>
            {(msg) => (
              <row key="error_banner" padding="xs" surface="elevated" border="subtle" radius="sm" width="fill">
                <text key="error_banner_text" value={msg} variant="caption" tone="danger" />
              </row>
            )}
          </Show>

          <Show when={voiceEnabled}>
            <column key="voice_panel" gap="xs" surface="subtle" padding="xs" radius="md" width="fill">
              <row justify="space-between" align="center" width="fill">
                <text key="voice_status" value={voiceStatusText} variant="caption" tone="secondary" />
                <Show
                  when={voice.state === "connected"}
                  fallback={
                    <button
                      key="btn_voice_join"
                      label={voice.state === "connecting" ? "Joining Voice..." : "Join Voice"}
                      variant="primary"
                      onPress={(ev) =>
                        void ctx.caps.media
                          .joinVoiceRoom(
                            { roomKey: st.voiceRoomKey || ctx.channel.scopedId, audio: true, video: false },
                            { gestureToken: ev.gestureToken }
                          )
                          .then((snap) => setVoiceSession(snap))
                          .catch(() => undefined)
                      }
                    />
                  }
                >
                  <row gap="xs">
                    <button
                      key="btn_voice_mic"
                      label={voice.localMicEnabled ? "Mic: On" : "Mic: Off"}
                      variant="secondary"
                      onPress={(ev) =>
                        void ctx.caps.media
                          .setMicrophoneEnabled(!voice.localMicEnabled, {
                            gestureToken: ev.gestureToken,
                          })
                          .then((snap) => setVoiceSession(snap))
                          .catch(() => undefined)
                      }
                    />
                    <button
                      key="btn_voice_cam"
                      label={voice.localCameraEnabled ? "Cam: On" : "Cam: Off"}
                      variant="secondary"
                      onPress={(ev) =>
                        void ctx.caps.media
                          .setCameraEnabled(!voice.localCameraEnabled, {
                            gestureToken: ev.gestureToken,
                          })
                          .then((snap) => setVoiceSession(snap))
                          .catch(() => undefined)
                      }
                    />
                    <button
                      key="btn_voice_screen"
                      label={voice.localScreenEnabled ? "Stop Screen" : "Share Screen"}
                      variant="secondary"
                      onPress={(ev) =>
                        void ctx.caps.media
                          .setScreenShareEnabled(!voice.localScreenEnabled, {
                            gestureToken: ev.gestureToken,
                          })
                          .then((snap) => setVoiceSession(snap))
                          .catch(() => undefined)
                      }
                    />
                    <button
                      key="btn_voice_leave"
                      label="Leave Voice"
                      variant="danger"
                      onPress={() =>
                        void ctx.caps.media
                          .leaveVoiceRoom()
                          .then((snap) => setVoiceSession(snap))
                          .catch(() => undefined)
                      }
                    />
                  </row>
                </Show>
              </row>
            </column>
          </Show>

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

          <Show when={screenTrackId}>
            {(tid) => (
              <videoTile
                key="opponent_screen"
                trackId={tid}
                fit="contain"
                mirror={false}
                quality="high"
                height={180}
              />
            )}
          </Show>

          <column key="board" gap="xs" surface="subtle" padding="xs" radius="md" width="fill" align="center">
            {DISPLAY_INDICES.map((dRow) => {
              const bRow = flipped ? 7 - dRow : dRow;
              const rankNum = 8 - bRow;
              return (
                <row key={`row-${dRow}`} gap="xs" align="center">
                  <text key={`rank-${dRow}`} value={String(rankNum)} width={16} variant="caption" tone="muted" />
                  {DISPLAY_INDICES.map((dCol) => {
                    const bCol = flipped ? 7 - dCol : dCol;
                    const idx = bRow * 8 + bCol;
                    const sq = squareName(idx);
                    const piece = st.board[idx] ?? "";
                    const glyph = pieceSymbol(piece);
                    const isSelected = sel === sq;
                    const isLegalTarget = targets.has(sq);
                    const isCheckKing = Boolean(kingCheckSq && kingCheckSq === sq);
                    const isLastSq = Boolean(lastPair && (lastPair[0] === sq || lastPair[1] === sq));
                    const isDark = (bRow + bCol) % 2 === 1;

                    const label = isSelected
                      ? `[${glyph}]`
                      : isLegalTarget
                        ? glyph
                          ? `×${glyph}`
                          : "•"
                        : glyph;

                    const variant = isSelected
                      ? "primary"
                      : isCheckKing
                        ? "danger"
                        : isDark
                          ? "secondary"
                          : "ghost";

                    const border = isLegalTarget
                      ? "focus"
                      : isLastSq
                        ? "strong"
                        : "subtle";

                    return (
                      <button
                        key={`cell-${dRow}-${dCol}`}
                        label={label}
                        accessibilityLabel={`square-${sq}`}
                        variant={variant}
                        border={border}
                        width={44}
                        height={44}
                        padding={0}
                        radius={4}
                        onPress={() => handleSquarePress(sq)}
                      />
                    );
                  })}
                </row>
              );
            })}
            <row key="files-row" gap="xs" align="center">
              <spacer key="file-pad" width={16} height={14} />
              {DISPLAY_INDICES.map((dCol) => {
                const bCol = flipped ? 7 - dCol : dCol;
                const fileLetter = FILES[bCol] ?? "a";
                return (
                  <text
                    key={`file-${dCol}`}
                    value={fileLetter}
                    width={44}
                    variant="caption"
                    tone="muted"
                  />
                );
              })}
            </row>
          </column>

          <Show when={promo}>
            {(p) => (
              <row key="promo_bar" gap="xs" padding="xs" surface="elevated" border="focus" radius="md" align="center" width="fill">
                <text key="promo_label" value={`Promote (${p.from}->${p.to}):`} variant="caption" tone="primary" />
                <button
                  key="promo_q"
                  label="♕ Queen"
                  accessibilityLabel="promote-Q"
                  variant="primary"
                  onPress={() => void submitMove(p.from, p.to, "Q")}
                />
                <button
                  key="promo_r"
                  label="♖ Rook"
                  accessibilityLabel="promote-R"
                  variant="secondary"
                  onPress={() => void submitMove(p.from, p.to, "R")}
                />
                <button
                  key="promo_b"
                  label="♗ Bishop"
                  accessibilityLabel="promote-B"
                  variant="secondary"
                  onPress={() => void submitMove(p.from, p.to, "B")}
                />
                <button
                  key="promo_n"
                  label="♘ Knight"
                  accessibilityLabel="promote-N"
                  variant="secondary"
                  onPress={() => void submitMove(p.from, p.to, "N")}
                />
                <button
                  key="promo_cancel"
                  label="Cancel"
                  accessibilityLabel="promote-cancel"
                  variant="ghost"
                  onPress={() => setPendingPromotion(null)}
                />
              </row>
            )}
          </Show>

          <row key="actions_row" gap="xs" justify="space-between" width="fill">
            <row key="actions_left" gap="xs">
              <button
                key="btn_refresh"
                label="Sync Turn"
                variant="secondary"
                onPress={() => void syncGameState(st.seq)}
              />
              <button
                key="btn_flip"
                label="Flip Board"
                variant="ghost"
                onPress={() => setFlipOverride(!flipped)}
              />
            </row>
            <row key="actions_right" gap="xs">
              <Show when={st.yourColor !== "spectator" && isPlaying()}>
                <button
                  key="btn_resign"
                  label="Resign"
                  variant="danger"
                  onPress={() => void submitAction("/resign")}
                />
              </Show>
              <Show when={st.yourColor !== "spectator"}>
                <button
                  key="btn_rematch"
                  label="Rematch"
                  variant={isPlaying() ? "secondary" : "primary"}
                  onPress={() => void submitAction("/rematch", { swapColors: false })}
                />
              </Show>
              <button
                key="btn_share_move"
                label="Share Move"
                variant="primary"
                onPress={(ev) => void shareLastMove(ev.gestureToken)}
              />
            </row>
          </row>

          <Show when={historyLine}>
            {(line) => (
              <row key="history_box" padding="xs" surface="subtle" radius="sm" width="fill">
                <text key="history_text" value={`Moves: ${line}`} variant="mono" tone="secondary" />
              </row>
            )}
          </Show>
        </column>
      );
    };
  },
});
