# Jarvis Discord Voice Setup

The Node voice service is the single owner of the Discord Gateway connection. Do not run a second copy of `server.js` with the same bot token in another Render service.

## Required environment variables on the active Node voice worker

- `DISCORD_BOT_TOKEN`
- `DISCORD_GUILD_ID`
- `DISCORD_VOICE_CHANNEL_ID`
- `JARVIS_WORKER_SHARED_TOKEN` — copy the same secret value used by the Jarvis AI web service. This dedicated variable is preferred for authenticated chat, transcription, and TTS requests.
- `GEMINI_API_KEY` on the worker is optional; if present it is a direct fallback. Keep the existing `VOICE_SERVICE_TOKEN` unchanged for any legacy voice-audio integration.

Optional:
- `JARVIS_MARKET_API_URL` — defaults to `https://jarvis-enterpris.onrender.com`; the worker polls the 5m and 15m market scan endpoints every 30 seconds.
- `JARVIS_GEMINI_CHAT_MODEL`
- `JARVIS_GEMINI_AUDIO_MODEL`
- `JARVIS_GEMINI_TTS_MODEL`
- `JARVIS_GEMINI_TTS_VOICE`

Never commit API keys or bot tokens. Set them in the Render service's Environment page. The `JARVIS_WORKER_SHARED_TOKEN` value on the voice worker and the AI web service must be identical; do not paste either value into chat.

## Discord Developer Portal

Enable the Gateway intents:
- Guilds
- Guild Messages
- Guild Voice States
- Message Content Intent (privileged)

The bot needs View Channel, Connect, Speak, and Send Messages permissions in the configured channels.

## Conversation commands

- Mention Jarvis or use `!ask your question` for text replies.
- A server moderator runs `!listen` in the configured voice channel.
- Each participant opts in with `!voice-consent` before Jarvis processes their speech.
- Use `!voice-withdraw` to withdraw consent or `!stop-listening` to stop the session.
- Use `!voice-test` to test generated speech, `!status` to inspect readiness, and `!help` for the command list.

Voice processing is consent-based. Paper-market announcements are generated from the live market scan feed, with BTC prioritized on 5m and 15m; other supported assets are also eligible. The bot does not execute trades.

## Render service notes

Use the Node background worker that runs `node ./server.js` as the only service with the Discord bot token. Do not start a duplicate voice gateway in the public web service.

An older, manually suspended Python worker was configured with a start command containing a zero-width character after `jarvis_voice_service.py`, and the referenced Python file is not present in this repository. That service is not the active Node voice worker; do not resume it as a fix. Keep it suspended unless that legacy Python worker is deliberately rebuilt and reviewed separately.
