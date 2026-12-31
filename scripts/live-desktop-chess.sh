#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
DESKTOP_DIR="${MEZON_DESKTOP_DIR:-/mnt/mezonai/mezon-desktop}"
PORT="${PORT:-4320}"
PLAYERS="${PLAYERS:-2}"
BUNDLE_PATH="$REPO_ROOT/examples/chess-match/dist/ai.mezon.chess-match.signed.mza"

if [ ! -d "$DESKTOP_DIR" ]; then
  echo "Mezon Desktop repo not found at $DESKTOP_DIR (override with MEZON_DESKTOP_DIR)" >&2
  exit 1
fi

cd "$REPO_ROOT"
npm run build:ts
npm run build:mza --workspace=@mezon/example-chess-match

DEV_PLAY_LOG="$(mktemp -t mezon-chess-dev-play.XXXXXX.log)"
DEV_PLAY_PID=""
cleanup() {
  if [ -n "$DEV_PLAY_PID" ] && kill -0 "$DEV_PLAY_PID" 2>/dev/null; then
    kill "$DEV_PLAY_PID" 2>/dev/null || true
    wait "$DEV_PLAY_PID" 2>/dev/null || true
  fi
  rm -f "$DEV_PLAY_LOG"
}
trap cleanup EXIT INT TERM

node "$REPO_ROOT/examples/chess-match/dist/server/dev-play.js" --port "$PORT" >"$DEV_PLAY_LOG" 2>&1 &
DEV_PLAY_PID=$!

HEALTH_URL="http://127.0.0.1:$PORT/health"
READY=0
for _ in $(seq 1 50); do
  if ! kill -0 "$DEV_PLAY_PID" 2>/dev/null; then
    echo "Chess dev-play server exited unexpectedly:" >&2
    cat "$DEV_PLAY_LOG" >&2
    exit 1
  fi
  if curl -fsS "$HEALTH_URL" >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 0.2
done

if [ "$READY" -ne 1 ]; then
  echo "Timed out waiting for $HEALTH_URL" >&2
  cat "$DEV_PLAY_LOG" >&2
  exit 1
fi

if [ -z "${MEZON_CUSTOM_WEBRTC:-}" ] && [ -d "$DESKTOP_DIR/target/mezon-webrtc/linux-x64-release" ]; then
  export MEZON_CUSTOM_WEBRTC="$DESKTOP_DIR/target/mezon-webrtc/linux-x64-release"
fi

cd "$DESKTOP_DIR"
cargo run -p mezon-app --bin capp-preview -- \
  --bundle "$BUNDLE_PATH" \
  --dev-server "http://127.0.0.1:$PORT" \
  --players "$PLAYERS" \
  "$@"
