#!/usr/bin/env bash
# Run on the Mac you browse the dashboard from. Needs Homebrew (https://brew.sh).
set -euo pipefail
cd "$(dirname "$0")"

command -v brew >/dev/null || { echo "Install Homebrew first: https://brew.sh"; exit 1; }
command -v yt-dlp >/dev/null || brew install yt-dlp
command -v ffmpeg >/dev/null || brew install ffmpeg

install -d "$HOME/.local/bin" "$HOME/Applications"
install -m755 chatbot-vod "$HOME/.local/bin/chatbot-vod"

# A tiny app that macOS opens for chatbot-vod:// links and hands to the script.
APP="$HOME/Applications/ChatBotVod.app"
rm -rf "$APP"
osacompile -o "$APP" <<'APPLESCRIPT'
on open location theURL
    do shell script "/bin/bash \"$HOME/.local/bin/chatbot-vod\" " & quoted form of theURL & " >/dev/null 2>&1 &"
end open location
APPLESCRIPT

# Tell macOS the app handles the chatbot-vod:// scheme, and hide it from the Dock.
PLIST="$APP/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Add :LSUIElement bool true" "$PLIST"
/usr/libexec/PlistBuddy -c "Add :CFBundleIdentifier string local.chatbot.vod" "$PLIST" 2>/dev/null \
    || /usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier local.chatbot.vod" "$PLIST"
/usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes array" "$PLIST"
/usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0 dict" "$PLIST"
/usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0:CFBundleURLName string ChatBot VOD" "$PLIST"
/usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0:CFBundleURLSchemes array" "$PLIST"
/usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0:CFBundleURLSchemes:0 string chatbot-vod" "$PLIST"

codesign --force --deep --sign - "$APP" 2>/dev/null || true
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$APP"
echo "Installed. Downloads go to \${CHATBOT_VOD_DIR:-~/Videos/vods}."
echo "The first click may ask to open ChatBotVod. Choose Open."
