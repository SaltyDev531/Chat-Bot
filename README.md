# Chat Bot

A self-hosted chat bot for saved commands, aliases, link permits, stream recaps, and optional Regular link permissions. You run it with your own Twitch bot account, Twitch app, and PostgreSQL database.

Optional extras, all sharing the same database:

- **YouTube chat:** saved commands and command management in YouTube live chat.
- **Dashboard:** a web page for stream stats, commands, and Regulars that works on a phone, a desktop browser, or a Raspberry Pi touchscreen.
- **Discord go-live posts:** one message in a Discord channel with the current Twitch and YouTube links when the stream starts.

## Screenshots

The dashboard works on a phone, a desktop browser, or a Raspberry Pi touchscreen. These images use sample data.

![The main dashboard: stream status, uptime, command uses, regulars, top commands, and the command list](docs/screenshots/dashboard.png)

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/mod-actions.png" alt="Mod actions window listing removed links and word-rule actions"><br><sub><b>Mod actions:</b> every link and word-rule action in the current stream.</sub></td>
    <td width="50%"><img src="docs/screenshots/bookmarks.png" alt="Bookmarks window grouped by stream with VOD links"><br><sub><b>Bookmarks:</b> notes and stream times, with VOD open and download buttons.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/command-stats.png" alt="Command usage bars split by Twitch and YouTube"><br><sub><b>Command stats:</b> uses per command, split by Twitch and YouTube.</sub></td>
    <td width="50%"><img src="docs/screenshots/regulars.png" alt="Regulars window with active and removed tabs"><br><sub><b>Regulars:</b> add or remove viewers who may post links.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/command-editor.png" alt="New command editor"><br><sub><b>Commands:</b> add and edit commands without touching chat.</sub></td>
    <td width="50%"><img src="docs/screenshots/dashboard-mobile.png" alt="The dashboard on a phone" width="260"><br><sub><b>Mobile:</b> the same dashboard on a phone over Tailscale.</sub></td>
  </tr>
</table>

## What you need

- Node.js 22 or newer and pnpm 10. The repo pins pnpm in `package.json`.
- A PostgreSQL server and a **new, empty database** for this bot. Use a dedicated database login that can create tables in that database's default schema.
- Your Twitch channel, a separate Twitch bot account, and a Twitch Developer Console application. Give the bot account moderator access in your channel before testing link moderation.

## First-time setup

### Install and configure

Open the folder you cloned or the folder where you extracted the setup archive:

```bash
pnpm install --frozen-lockfile
test -e .env || cp .env-example .env
```

In the [Twitch Developer Console](https://dev.twitch.tv/console/apps), register an application, add `https://localhost` as its OAuth redirect URL, and create a client secret. Fill in `.env` with your app's client ID and secret, your channel login (`TWITCH_CHANNEL_LOGIN`), your bot account login (`TWITCH_BOT_USERNAME`), and your database's `PG*` settings. If you use a different local redirect URL, register that exact URL and set `TWITCH_REDIRECT_URI` to match.

Keep `.env`, `.private/`, OAuth callback URLs, and database backups private. You do not need to manually generate or paste access or refresh tokens into `.env`. If a value contains a `#` or leading or trailing spaces, quote it in `.env` so it is read as part of the value.

### Create the PostgreSQL database

If you were already given an empty database and a login that owns it, use those settings and skip this step. Otherwise, open `psql` as your PostgreSQL administrator, connected to the `postgres` database. For a local Linux installation, that is often `sudo -u postgres psql -d postgres`. Run these lines at the `psql` prompt:

```sql
CREATE ROLE Your_Bot_Name LOGIN;
\password Your_Bot_Name
CREATE DATABASE Your_Bot_Name OWNER Your_Bot_Name;
```

`\password` prompts for the new login's password without putting it in the SQL command. Use that password in `PGPASSWORD` in `.env`. The other `PG*` placeholders match a local PostgreSQL server on port `5432`; adjust them if your database is hosted elsewhere.

### Initialize the database and authorize Twitch

```bash
pnpm db:setup
pnpm twitch:authorize
```

`db:setup` creates all the tables needed on a fresh install. It refuses a schema with existing tables, views, or sequences and does not import commands or credentials. **Do not use it as an upgrade command.**

For authorization, sign into Twitch as the **bot account**, open the URL printed by the script, and approve the prompt. The localhost page may not load; copy the complete redirect URL from the address bar and paste it back into the terminal when asked. Type `SAVE` to store the verified bot credentials in PostgreSQL.

### Get your first reply

Preview the neutral sample commands, then import them if you want them:

```bash
pnpm commands:import command-storage/commands.example.md
pnpm commands:import command-storage/commands.example.md --apply
pnpm start
```

`pnpm start` runs the Twitch bot plus any optional parts you've configured (see [Running everything](#running-everything)). Look for `Connected to Twitch chat`, then type `!hello` in your Twitch chat as yourself, not as the bot. If you skipped the sample import, the broadcaster or a mod can type `!addcommand hello Hello from the bot!` first. If your copy includes `command-storage/commands.md`, that's the repo owner's command catalog, not part of the starter setup.

## Optional settings and commands

| Setting | How it works |
| --- | --- |
| `TWITCH_AUTO_COMMANDS` | Blank disables automatic posts. For rotation, enter comma-separated primary saved command names, such as `hello,links`. Save the commands before enabling them. |
| `TWITCH_AUTO_MIN_LINES` | Minimum number of eligible chat messages. Defaults to `5`. |
| `TWITCH_AUTO_WINDOW_SECONDS` | Rolling window for chat messages. Defaults to `600` seconds. |
| `TWITCH_AUTO_COOLDOWN_SECONDS` | Shared cooldown between auto-posts. Defaults to `1200` seconds. |
| `TWITCH_FIRST_CHAT_WELCOME` | Set `false` to disable first-chat welcomes. |
| `TWITCH_WORD_MODERATION_MODE` | Keep `preview` until you have reviewed the rules in `src/moderation/wordModeration.ts`. |
| `TWITCH_LINK_TIMEOUT_MODE` | `preview` (default) only logs the timeouts the bot would give. `enforce` applies them: first link is a deletion only, then 30 seconds, 2 minutes, 10 minutes, and 30 minutes for each repeat in the same stream. Needs the `moderator:manage:banned_users` scope, which `pnpm twitch:authorize` already grants. |
| `TWITCH_REGULARS_ENABLED` | Defaults to `false`. Set `true` and rerun `pnpm twitch:authorize` to grant the bot the follower-read scope used for automatic Regular qualification. |

YouTube, dashboard, and Discord settings are covered in their own sections below.

The timer checks on incoming chat and can run while offline. It sends at most one saved command per trigger. Mods and the broadcaster can use `!permit @username` for a temporary link permit. With Regular enabled, they can also use `!regular @username` and `!unregular @username` to grant or revoke permanent link access. Bot-only link permissions do not override Twitch's own hyperlink blocking.

## Running everything

```bash
pnpm start                # Twitch, plus YouTube and Discord if they're configured
pnpm start --no-youtube   # skip YouTube
pnpm start --no-discord   # skip Discord
pnpm start:twitch         # Twitch bot only, without the launcher
pnpm dashboard            # the dashboard runs separately
```

The launcher runs each part as its own process with a `[twitch]`, `[youtube]`, or `[discord]` prefix on its log lines. If one crashes, only that one restarts, with a growing delay, so a YouTube or Discord problem can't take the Twitch bot down. Ctrl+C stops all of them.

## YouTube chat (optional)

Saved commands, aliases, and the command-management commands work in YouTube live chat. Link moderation, permits, and Regulars stay Twitch-only. Command uses from YouTube are counted separately and shown next to Twitch on the dashboard.

### Set up Google Cloud

1. In the [Google Cloud Console](https://console.cloud.google.com/), create a project and enable **YouTube Data API v3** under **APIs & Services → Library**.
2. Under **Google Auth Platform**, set the audience to **External**, fill in the branding (an app homepage and privacy policy link are required to publish), and click **Publish app** so the status reads **In production**. In Testing mode, Google's refresh tokens expire after 7 days.
3. Under **Clients**, create a **Desktop app** client and copy its ID and secret. If you created a client before publishing, create a new one.

You'll see a "Google hasn't verified this app" warning when authorizing. For a personal app, choose **Advanced → Go to (app name)**.

### Set up the channels

Use a separate Google account with its own YouTube channel for the bot. In the streamer's **YouTube Studio → Settings → Community → Moderators**, add the bot's channel. Get the streamer's channel ID (starts with `UC`) from [youtube.com/account_advanced](https://www.youtube.com/account_advanced) while signed in as the streamer.

### Configure and authorize

| Setting | How it works |
| --- | --- |
| `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET` | The Desktop app client from Google Cloud. |
| `YOUTUBE_REDIRECT_URI` | Defaults to `http://127.0.0.1:8080`. Nothing needs to listen there. |
| `YOUTUBE_CHANNEL_ID` | The streamer's channel ID. The bot watches this channel for live streams. |
| `YOUTUBE_VIDEO_ID` | Optional. Use one specific stream's chat instead of auto-detecting, for example an unlisted test stream. Clear it afterward. |
| `YOUTUBE_MIN_POLL_SECONDS` | Fastest chat check. Defaults to `10`. |
| `YOUTUBE_OFFLINE_CHECK_SECONDS` | How often to look for a new stream while offline. Defaults to `300`. |
| `YOUTUBE_DAILY_QUOTA` | API units the bot allows itself per day, out of Google's default 10,000. Defaults to `9000`. |

```bash
pnpm youtube:authorize
```

Sign in as the **bot's** Google account and pick the bot's channel. The `127.0.0.1:8080` page won't load; copy the full URL from the address bar, paste it into the terminal, check the channel name it prints, and type `SAVE`. This works over SSH too.

Once `YOUTUBE_CLIENT_ID` and `YOUTUBE_CHANNEL_ID` are set, `pnpm start` includes YouTube. It prints `[YT] Waiting for the stream to go live...`, then `[YT] Connected to YouTube chat` after the stream starts. Replies can take about 10 seconds; that's the trade-off for staying inside the daily quota. `pnpm youtube` runs YouTube on its own.

## Dashboard (optional)

```bash
pnpm dashboard
```

Open `http://127.0.0.1:3000`. It shows live status for Twitch and YouTube, uptime, command uses split by platform, links removed, Regulars, and the top commands for the current or last stream. It refreshes every 10 seconds.

- **Commands:** add, edit, delete, turn on or off, and manage aliases. Changes go through the same code as the chat commands, so the same rules apply, and they take effect in chat right away.
- **Regulars:** tap the Regulars card to see who has link access. You can add someone by Twitch username or remove them. Removing works like `!unregular` and stops automatic re-granting; **Unblock** lets them qualify automatically again.
- **Bookmarks:** `!bookmark note` (mods and the broadcaster, while live) saves your note and its time in the stream to the database and asks Twitch for a VOD marker. Tap **Bookmarks** in the top bar to browse them by stream, search, edit, delete, or copy a stream's times. They stay after Twitch deletes the VOD, and the VOD link is hidden once the VOD is gone.
- **Mod actions:** the bar under the summary cards counts what the bot did to chat this stream (links removed, word-rule deletions, timeouts, bans, and failures). Open it and tap **View actions** to see each one: who, which rule or domain, and the removed message's text. The list starts fresh with each stream, and records are deleted after 30 days.
- **Delete and Remove** take two taps, so a stray touch can't undo anything.

| Setting | How it works |
| --- | --- |
| `DASHBOARD_USERS` | Who can sign in from other devices, as `name:key,name:key`. Keys must be at least 24 characters; make one with `openssl rand -base64 32`. |
| `DASHBOARD_TAILSCALE_USERS` | Signs people in automatically through their Tailscale account, as `email:name,email:name`, for example `you@gmail.com:name`. Use the email each person signs in to Tailscale with. No key needed. |
| `DASHBOARD_HOST` | Defaults to `127.0.0.1` (this machine only). Use `0.0.0.0` to allow Tailscale devices. |
| `DASHBOARD_PORT` | Defaults to `3000`. |
| `DASHBOARD_TRUST_LOCAL` | Defaults to `true`, so a browser on the same machine (like a Pi touchscreen) doesn't need a key. Set `false` to require one. |
| `DASHBOARD_ALLOW_ANY_NETWORK` | Defaults to `false`. Only this machine and Tailscale addresses (`100.64.0.0/10`, `fd7a:115c:a1e0::/48`) are accepted; everything else gets a 403. Leave it off unless you know you need it. |
| `LOG_UNIT_BOT`, `LOG_UNIT_DASHBOARD`, `LOG_UNIT_UPDATE`, `LOG_UNIT_BACKUP` | systemd service names the Logs window reads with `journalctl`. They default to `chat-bot`, `chat-bot-dashboard`, `chat-bot-update`, and `chat-bot-backup`. Set them if your services are named differently. |

With `DASHBOARD_TAILSCALE_USERS`, the dashboard asks the machine's Tailscale (`tailscale whois`) who owns the device that's connecting. If that account is on the list, they're signed in with no sign-in screen, and the top bar shows `name · Tailscale`. Anyone else still sees the key sign-in, and the log names the Tailscale account so you can add it. Keys keep working as a backup.

Each person gets their own key or Tailscale entry, and every change is logged with the name of whoever made it. Sessions last 30 days, and repeated wrong keys block that address for 15 minutes. To share the dashboard with someone, install [Tailscale](https://tailscale.com/) on the bot machine and share that machine with them, rather than opening the port to the internet. Send keys privately.

The dashboard reads from the database, so stream stats appear once the Twitch bot has run during a stream. Its live indicator checks Twitch directly with your app's client ID and secret.

### Download VODs from the dashboard (optional)

The **Download** button in Bookmarks saves a stream's VOD to the computer you're browsing from, not to the bot machine. That computer needs a one-time install. The files are in `tools/vod-handler/`; copy that folder to the computer if you browse from somewhere other than the bot machine.

| Your computer | Install |
| --- | --- |
| Fedora or another Linux with `dnf` | `./install.sh` |
| macOS (needs [Homebrew](https://brew.sh)) | `./install-macos.sh` |
| Windows 10 or 11 | `powershell -ExecutionPolicy Bypass -File .\install-windows.ps1` |

Each installer adds `yt-dlp` and `ffmpeg` if they're missing, then registers a `chatbot-vod://` link handler so your browser can hand the VOD to your computer. On other Linux distributions, install `yt-dlp`, `ffmpeg`, and `libnotify` yourself, then run the last three lines of `install.sh`.

- Files are saved to `~/Videos/vods` (`%USERPROFILE%\Videos\vods` on Windows). Set `CHATBOT_VOD_DIR` to use a different folder.
- The first click may ask your browser to allow opening `chatbot-vod`. Allow it and tick the option to remember the choice. On macOS, you may also need to choose **Open** for the ChatBotVod helper. On Windows, close and reopen your browser after installing.
- The button only appears while Twitch still has the VOD. A VOD you've already downloaded is skipped.
- If a download fails, read `.last.log` in the download folder.
- The Linux installer is tested. The macOS and Windows installers are newer and less tested, so report any problems you find.

## Discord go-live posts (optional)

When the stream goes live on Twitch or YouTube, the bot posts one message to a Discord channel through a webhook, so no Discord bot account is needed.

- If the second platform starts later, the same message is edited to add that link.
- After the stream has been offline for the grace period, the message is edited to say the stream ended.
- Restarts and brief disconnects don't cause duplicate posts.
- YouTube status comes from the YouTube bot through the database, so this uses no extra YouTube quota. The YouTube link only appears while the YouTube bot is running.

To set it up, open the Discord channel's settings → **Integrations → Webhooks → New Webhook**, then copy the webhook URL into `.env`. Treat the URL like a password; anyone who has it can post in that channel.

| Setting | How it works |
| --- | --- |
| `DISCORD_WEBHOOK_URL` | The webhook URL. When it's set, `pnpm start` includes the notifier. |
| `DISCORD_PING` | Blank for no ping, `everyone`, `here`, or a role ID. To get a role ID, turn on **User Settings → Advanced → Developer Mode**, then right-click the role under **Server Settings → Roles** and choose **Copy Role ID**. |
| `DISCORD_CHECK_SECONDS` | How often to check for a live stream. Defaults to `60`. |
| `DISCORD_WAIT_SECONDS` | After one platform goes live, how long to wait for the other so one post can include both links. Defaults to `90`. |
| `DISCORD_END_GRACE_SECONDS` | How long the stream must be offline before the post is marked ended. Defaults to `600`. |

```bash
pnpm discord:test           # posts a sample message without a ping
pnpm discord:test --ping    # same, with DISCORD_PING
```
To change how the post looks, edit `src/discord/announcement.ts`.

## Development and troubleshooting

- **`pnpm dev`:** Run the bot in watch mode. This connects to Twitch, so use a test channel during development.
- **`pnpm test` and `pnpm typecheck`:** Run offline config tests and TypeScript checking.
- **Bot can't connect to PostgreSQL:** Verify the `PG*` values. The bot, setup script, and command importer all use the same settings.
- **Bot authorizes but can't moderate:** Make sure the account authorized in the script is the bot and that it has moderator access in your configured channel.
- **YouTube says "Waiting for the stream to go live" during a stream:** Auto-detection only finds public streams. For unlisted tests, set `YOUTUBE_VIDEO_ID`. Also check that `YOUTUBE_CHANNEL_ID` is the streamer's channel, not the bot's.
- **YouTube authorization stops working after a week:** The Google app is still in Testing mode. Publish it, create a new client, and run `pnpm youtube:authorize` again.
- **Dashboard shows a warning on one card:** That section's database query failed, often because of an older table layout. See [Existing installations](#existing-installations).
- **Tailscale sign-in doesn't happen:** Check the dashboard log. `isn't in DASHBOARD_TAILSCALE_USERS` shows the exact account name to add. `Could not ask Tailscale` means the `tailscale` command isn't installed or isn't allowed to run as your user; try `tailscale whois <your-phone's-100.x-IP>` yourself, and if it's refused, run `sudo tailscale set --operator=$USER`.
- **Dashboard returns 403 from another device:** Connect over Tailscale and set `DASHBOARD_HOST=0.0.0.0`.
- **Discord role isn't pinged:** Check that `DISCORD_PING` is the role's numeric ID. If it still doesn't ping, turn on **Allow anyone to @mention this role** in the role's settings.
- **OAuth redirect error:** Check that the redirect URL in `.env` exactly matches the one registered on the Twitch app, then restart the authorization script to get a fresh URL.
