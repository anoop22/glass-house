#!/usr/bin/env bash
# (Stage 23: a copy of the local-music skill's server.sh for the keeper on the Mac Studio.)
# Start, stop or check the local ACE-Step 1.5 server (OpenAI-style API on 127.0.0.1:8002, MLX).
#   server.sh start | stop | status
set -uo pipefail
DIR="${ACESTEP_DIR:-$HOME/Desktop/claude-code/ace-step-1.5}"
PORT="${ACESTEP_PORT:-8002}"
URL="http://127.0.0.1:$PORT"

up() { curl -s -o /dev/null -w "%{http_code}" "$URL/health" 2>/dev/null | grep -q 200; }

case "${1:-status}" in
  start)
    if up; then echo "running at $URL"; exit 0; fi
    [ -d "$DIR" ] || { echo "ACE-Step not installed at $DIR (git clone https://github.com/ace-step/ACE-Step-1.5.git && uv sync)"; exit 1; }
    cd "$DIR"
    ACESTEP_LM_BACKEND=mlx ACESTEP_LM_MODEL_PATH=acestep-5Hz-lm-1.7B ACESTEP_CONFIG_PATH=acestep-v15-turbo \
      TOKENIZERS_PARALLELISM=false nohup uv run python -m openrouter.openrouter_api_server \
      --host 127.0.0.1 --port "$PORT" > server.log 2>&1 &
    echo "starting (log: $DIR/server.log)..."
    for _ in $(seq 1 180); do
      up && { echo "running at $URL"; exit 0; }
      grep -q "Traceback" server.log 2>/dev/null && { tail -20 server.log; exit 1; }
      sleep 2
    done
    echo "not up after 6 minutes (first start downloads ~10 GB); see $DIR/server.log"; exit 1 ;;
  stop)
    pkill -f "openrouter.openrouter_api_server.*--port $PORT" && echo "stopped" || echo "not running" ;;
  status)
    up && echo "running at $URL" || echo "not running" ;;
  *) echo "usage: server.sh start | stop | status"; exit 2 ;;
esac
