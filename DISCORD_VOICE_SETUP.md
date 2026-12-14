# Jarvis Discord voice alerts

## Required Render environment variables

Set these on the Jarvis web service (never commit their values):

- `DISCORD_BOT_TOKEN`: bot token from the Discord Developer Portal.
- `DISCORD_GUILD_ID`: server ID containing the voice channel.
- `DISCORD_VOICE_CHANNEL_ID`: voice channel ID the bot should join.
- `JARVIS_SIGNAL_WEBHOOK_TOKEN`: long random bearer token shared with the signal-producing worker.

The bot needs permission to view the channel, connect, and speak. Enable the Guilds and Guild Voice States intents. The service joins the configured voice channel on startup; if the credentials are absent, voice alerts remain disabled without preventing the website from starting.

## Signal-engine integration

The dashboard repository does not contain the trading signal engine itself. Its worker must POST each already-adjudicated event to:

`POST https://YOUR-JARVIS-HOST/api/internal/signals`

with header `Authorization: Bearer YOUR_JARVIS_SIGNAL_WEBHOOK_TOKEN` and JSON body such as:

```json
{
  "id": "btc-5m-2026-12-13T19:00:00Z",
  "asset": "BTC",
  "timeframe": 5,
  "direction": "UP",
  "status": "confirmed",
  "confidence": 78,
  "entry": 0.61,
  "timestamp": "2026-12-13T19:00:00Z"
}
```

Only confirmed/active/locked UP or DOWN signals for 5m or 15m with confidence of at least 65 are announced. Duplicate IDs are suppressed for ten minutes. FLIP, scalp, settlement, and other event types are not announced by this initial adapter; add explicit event-specific speech only after mapping the engine's real event schema.

A `202` response means the event passed the voice-alert filter and was queued. A `200` response means it was ignored as ineligible or duplicate. A `401` means the bearer token is missing or incorrect.

## Runtime notes

- Node.js 22 is required by the existing package configuration.
- `ffmpeg-static` supplies FFmpeg for audio conversion.
- Speech audio is generated through Google Translate TTS; the service requires outbound network access.
- This is an alert-only integration. It does not place, modify, or close trades.


## Text commands

In the configured Discord server, users can issue commands in a text channel:

- `!join`: joins the voice channel the command author is currently connected to. If the author is not in a voice channel, use `!join <voice-channel-id>`; the configured `DISCORD_VOICE_CHANNEL_ID` is the final fallback.
- `!leave`: retrieves the current guild voice connection and disconnects it.

The bot requires the **Message Content Intent** enabled in the Discord Developer Portal, as well as View Channel, Send Messages, Connect, and Speak permissions. The service requests the Guilds, Guild Messages, Guild Voice States, and Message Content gateway intents. Only commands from the configured `DISCORD_GUILD_ID` are handled.
