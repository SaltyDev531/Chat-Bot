# Called by Windows as: chatbot-vod.ps1 chatbot-vod://<vod id>
# Downloads the Twitch VOD with yt-dlp on THIS computer.
param([string]$Url = '')

$ErrorActionPreference = 'Stop'
$out = if ($env:CHATBOT_VOD_DIR) { $env:CHATBOT_VOD_DIR } else { Join-Path $env:USERPROFILE 'Videos\vods' }

function Show-Note([string]$Text) {
    try {
        Add-Type -AssemblyName System.Windows.Forms
        Add-Type -AssemblyName System.Drawing
        $icon = New-Object System.Windows.Forms.NotifyIcon
        $icon.Icon = [System.Drawing.SystemIcons]::Information
        $icon.Visible = $true
        $icon.ShowBalloonTip(5000, 'VOD download', $Text, 'Info')
        Start-Sleep -Seconds 6
        $icon.Dispose()
    } catch { }
}

# Only digits, so nothing from the link can reach the shell.
$id = ($Url -replace '^chatbot-vod://', '') -replace '[/?#].*$', ''
if ($id -notmatch '^[0-9]{1,15}$') { Show-Note 'Invalid VOD link.'; exit 1 }

New-Item -ItemType Directory -Force -Path $out | Out-Null
$log = Join-Path $out '.last.log'

& yt-dlp --no-progress --no-playlist `
    --download-archive (Join-Path $out '.archive.txt') `
    -f 'bestvideo+bestaudio/best' --merge-output-format mkv `
    -o (Join-Path $out '%(upload_date)s - %(title)s [%(id)s].%(ext)s') `
    "https://www.twitch.tv/videos/$id" *> $log

if ($LASTEXITCODE -eq 0) { Show-Note "Finished. Saved to $out" }
else { Show-Note "Failed. See $log"; exit 1 }
