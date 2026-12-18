#!/usr/bin/env bash
# Run on the Fedora machine you browse the dashboard from.
set -euo pipefail
cd "$(dirname "$0")"
command -v yt-dlp >/dev/null || sudo dnf install -y yt-dlp ffmpeg libnotify
install -Dm755 chatbot-vod "$HOME/.local/bin/chatbot-vod"
install -Dm644 chatbot-vod.desktop "$HOME/.local/share/applications/chatbot-vod.desktop"
update-desktop-database "$HOME/.local/share/applications"
xdg-mime default chatbot-vod.desktop x-scheme-handler/chatbot-vod
echo "Installed. Downloads go to \${CHATBOT_VOD_DIR:-~/Videos/vods}."
