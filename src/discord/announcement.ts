import type { DiscordMessage } from "./webhook.ts";

// Builds the go-live message. Edit this file to change how the post looks.

export interface LiveInfo {
  channelName: string;
  title: string | null;
  gameName: string | null;
  twitchUrl: string | null;
  youtubeUrl: string | null;
  ended: boolean;
}

const TERMINAL_GREEN = 0x3fb950;
const ENDED_GRAY = 0x4f545c;

const ANSI_GREEN = "\u001b[1;32m";
const ANSI_RED = "\u001b[1;31m";
const ANSI_RESET = "\u001b[0m";

// DISCORD_PING: blank = no ping, "everyone", "here", or a role ID (numbers only).
function ping(): { text: string; allowed: DiscordMessage["allowed_mentions"] } {
  const value = process.env.DISCORD_PING?.trim().toLowerCase() ?? "";
  if (value === "everyone")
    return { text: "@everyone ", allowed: { parse: ["everyone"] } };
  if (value === "here")
    return { text: "@here ", allowed: { parse: ["everyone"] } };
  if (/^\d{5,25}$/.test(value))
    return { text: `<@&${value}> `, allowed: { roles: [value] } };
  return { text: "", allowed: { parse: [] } };
}

function previewUrl(twitchUrl: string | null): string | undefined {
  const login = twitchUrl
    ?.match(/twitch\.tv\/([A-Za-z0-9_]+)/)?.[1]
    ?.toLowerCase();
  if (!login) return undefined;
  return `https://static-cdn.jtvnw.net/previews-ttv/live_user_${login}-1280x720.jpg?t=${Date.now()}`;
}

// The video's own thumbnail. The large size doesn't exist for every video, so check before using it.
async function youtubeThumbnail(youtubeUrl: string | null): Promise<string | undefined> {
  const id = youtubeUrl?.match(/youtu\.be\/([A-Za-z0-9_-]{11})/)?.[1];
  if (!id) return undefined;
  const base = `https://i.ytimg.com/vi/${id}`;
  const large = await fetch(`${base}/maxresdefault.jpg`, {
    method: "HEAD",
    signal: AbortSignal.timeout(5_000),
  }).then((response) => response.ok, () => false);
  return `${base}/${large ? "maxresdefault" : "hqdefault"}.jpg`;
}

// Keeps user-provided text from closing the code block early.
const safe = (s: string) => s.replace(/`/g, "'");

function terminalBlock(info: LiveInfo, live: boolean): string {
  const status = live
    ? `${ANSI_GREEN}LIVE${ANSI_RESET}`
    : `${ANSI_RED}OFFLINE${ANSI_RESET}`;
  const lines = [
    "$ stream --status",
    `status   : ${status}`,
    `channel  : ${safe(info.channelName)}`,
    live && info.gameName ? `category : ${safe(info.gameName)}` : null,
  ].filter(Boolean);
  return "```ansi\n" + lines.join("\n") + "\n```";
}

export async function buildAnnouncement(
  info: LiveInfo,
): Promise<DiscordMessage> {
  if (info.ended) {
    return {
      // Editing never re-sends the ping, so it's safe to drop it here.
      content: `${info.channelName} was live. Thanks for watching!`,
      embeds: [
        {
          title: info.title || "Stream ended",
          description:
            terminalBlock(info, false) +
            "\nThanks for watching. See you next stream.",
          color: ENDED_GRAY,
          footer: { text: "ended" },
          timestamp: new Date().toISOString(),
        },
      ],
      allowed_mentions: { parse: [] },
    };
  }

  const { text, allowed } = ping();
  const image =
    (await youtubeThumbnail(info.youtubeUrl)) ?? previewUrl(info.twitchUrl);
  const links = [
    info.twitchUrl ? `[Twitch](${info.twitchUrl})` : null,
    info.youtubeUrl ? `[YouTube](${info.youtubeUrl})` : null,
  ]
    .filter(Boolean)
    .join("  |  ");

  return {
    content: `${text}${info.channelName} is live!`,
    embeds: [
      {
        title: info.title || `${info.channelName} is live`,
        url: info.twitchUrl ?? info.youtubeUrl ?? undefined,
        description: terminalBlock(info, true) + (links ? `\n${links}` : ""),
        color: TERMINAL_GREEN,
        image: image ? { url: image } : undefined,
        footer: { text: "now streaming" },
        timestamp: new Date().toISOString(),
      },
    ],
    allowed_mentions: allowed,
  };
}
