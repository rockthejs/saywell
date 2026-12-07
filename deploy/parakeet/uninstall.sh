#!/bin/bash
# Stops the Parakeet server and removes its login item and the 'transcribe' link.
DIR="$(cd "$(dirname "$0")" && pwd)"
PLIST="$HOME/Library/LaunchAgents/co.saywell.parakeet.plist"
launchctl bootout "gui/$(id -u)" "$PLIST" 2>/dev/null || true
rm -f "$PLIST"
[ -L "$HOME/bin/transcribe" ] && rm -f "$HOME/bin/transcribe"
echo "Stopped and removed the login item."
echo "To free the disk space as well, delete:"
echo "  $DIR"
echo "  $HOME/.cache/huggingface/hub/models--mlx-community--parakeet-tdt-0.6b-v3"
