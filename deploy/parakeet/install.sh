#!/bin/bash
# Installs Parakeet speech-to-text on an Apple Silicon Mac and runs it as a small
# local server (OpenAI-compatible) that Open WebUI and Saywell can use.
# Safe to run again: it updates in place.
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
PORT="${PARAKEET_PORT:-8178}"
HOST="${PARAKEET_HOST:-127.0.0.1}"
LABEL="co.saywell.parakeet"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
step() { printf "\n\033[1m%s\033[0m\n" "$*"; }

if [[ "$(uname -s)" != Darwin || "$(uname -m)" != arm64 ]]; then
  echo "This needs a Mac with Apple Silicon (M1 or later)."; exit 1
fi

step "1/5  Checking ffmpeg (decodes mp3, m4a and video files)"
if ! command -v ffmpeg >/dev/null 2>&1; then
  if command -v brew >/dev/null 2>&1; then brew install ffmpeg
  else echo "ffmpeg isn't installed and Homebrew isn't on your PATH. Install ffmpeg, then run this again."; exit 1; fi
fi
FFMPEG_DIR="$(dirname "$(command -v ffmpeg)")"
echo "   ffmpeg: $(command -v ffmpeg)"

step "2/5  Checking uv (installs its own Python, so your system Python is left alone)"
export PATH="$HOME/.local/bin:$PATH"
if ! command -v uv >/dev/null 2>&1; then
  curl -LsSf https://astral.sh/uv/install.sh | sh
  export PATH="$HOME/.local/bin:$PATH"
fi
echo "   uv: $(command -v uv)"

step "3/5  Installing Parakeet (Python 3.12 + parakeet-mlx)"
[ -x "$DIR/.venv/bin/python" ] || uv venv --python 3.12 "$DIR/.venv"
uv pip install --python "$DIR/.venv/bin/python" -U parakeet-mlx
PY="$DIR/.venv/bin/python"

step "4/5  Downloading the model (1 to 2 GB, first time only)"
PATH="$FFMPEG_DIR:$PATH" "$PY" -c "import sys; sys.path.insert(0, '$DIR'); import server; server.load_model()"

step "5/5  Starting the server now and at every login"
mkdir -p "$HOME/Library/LaunchAgents" "$DIR/logs"
cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$PY</string>
    <string>$DIR/server.py</string>
    <string>--host</string><string>$HOST</string>
    <string>--port</string><string>$PORT</string>
  </array>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>$FFMPEG_DIR:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$DIR/logs/server.log</string>
  <key>StandardErrorPath</key><string>$DIR/logs/server.log</string>
</dict>
</plist>
PLIST
launchctl bootout "gui/$(id -u)" "$PLIST" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"

printf "   waiting for it to start"
for _ in $(seq 1 90); do
  if curl -sf "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then ok=1; break; fi
  printf "."; sleep 1
done
echo
if [ "${ok:-}" != 1 ]; then
  echo "The server didn't answer yet. Check the log: $DIR/logs/server.log"; exit 1
fi

# A 'transcribe' command for files and folders.
cat > "$DIR/transcribe" <<WRAP
#!/bin/bash
PATH="$FFMPEG_DIR:\$PATH" exec "$PY" "$DIR/transcribe.py" "\$@"
WRAP
chmod +x "$DIR/transcribe"
mkdir -p "$HOME/bin" && ln -sf "$DIR/transcribe" "$HOME/bin/transcribe"
case ":$PATH:" in *":$HOME/bin:"*) on_path=1 ;; esac
if [ -z "${on_path:-}" ] && ! grep -qs 'HOME/bin' "$HOME/.zshrc"; then
  echo 'export PATH="$HOME/bin:$PATH"' >> "$HOME/.zshrc"
fi

cat <<DONE

Done. Parakeet is running at http://127.0.0.1:$PORT/v1

In Open WebUI (Admin Panel > Settings > Audio > Speech-to-Text):
  Engine:        OpenAI
  API Base URL:  http://host.docker.internal:$PORT/v1   (Open WebUI in Docker)
                 http://localhost:$PORT/v1              (Open WebUI installed with pip)
  API Key:       local   (anything; it isn't checked)
  STT Model:     parakeet-tdt-0.6b-v3
Then attach an mp3 in a chat, or press the microphone.

From Terminal (open a new window first):
  transcribe "/Volumes/Crucial X6/some folder"     every audio/video file -> .txt beside it
  transcribe --srt "talk.mp4"                      also writes subtitles

Log: $DIR/logs/server.log      Remove: bash "$DIR/uninstall.sh"
DONE
