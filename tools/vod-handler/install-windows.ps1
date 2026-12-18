# Run on the Windows PC you browse the dashboard from, in PowerShell:
#   powershell -ExecutionPolicy Bypass -File .\install-windows.ps1
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path

if (-not (Get-Command yt-dlp -ErrorAction SilentlyContinue)) { winget install -e --id yt-dlp.yt-dlp }
if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) { winget install -e --id Gyan.FFmpeg }

$dir = Join-Path $env:LOCALAPPDATA 'ChatBotVod'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
Copy-Item (Join-Path $here 'chatbot-vod.ps1') $dir -Force
$script = Join-Path $dir 'chatbot-vod.ps1'

# Registers chatbot-vod:// for the current user only. No admin rights needed.
$key = 'HKCU:\Software\Classes\chatbot-vod'
New-Item -Path "$key\shell\open\command" -Force | Out-Null
Set-ItemProperty -Path $key -Name '(Default)' -Value 'URL:Chat Bot VOD'
New-ItemProperty -Path $key -Name 'URL Protocol' -Value '' -Force | Out-Null
$cmd = "powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$script`" `"%1`""
Set-ItemProperty -Path "$key\shell\open\command" -Name '(Default)' -Value $cmd

Write-Host 'Installed. Close and reopen your browser, then click Download.'
Write-Host 'Downloads go to %USERPROFILE%\Videos\vods unless CHATBOT_VOD_DIR is set.'
