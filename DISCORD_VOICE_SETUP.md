# Jarvis Discord voice alerts

## Required Render environment variables

Set these on the Jarvis web service (never commit their values):

- `DISCORD_BOT_TOKEN`: bot token from the Discord Developer Portal.
- `DISCORD_GUILD_ID`: server ID containing the voice channel.
- `DISCORD_VOICE_CHANNEL_ID`: voice channel ID the bot should join.
- `GEMINI_API_KEY`: valid Google Gemini API key for voice transcription, answers, and speech generation.
- `DISCORD_ALERT_CHANNEL_ID` (optional): text channel ID for confirmed market alerts.
- `JARVIS_MARKET_API_URL` (optional): Jarvis market API base URL; defaults to `https://jarvis-enterpris.onrender.com`.
- `JARVIS_SIGNAL_WEBHOOK_TOKEN`: long random bearer token shared with the signal-producing worker.
- `JARVIS_WHISPER_BIN` (optional): `whisper-cli` executable path; defaults to `whisper-cli`.
- `JARVIS_WHISPER_MODEL` (optional): Whisper model path; defaults to `models/ggml-base.en.bin`.
- `JARVIS_PIPER_PYTHON` (optional): Python executable with Piper installed; defaults to `python3`.
- `JARVIS_PIPER_VOICE` (optional): Piper voice ID; defaults to `en_GB-alan-medium` (British English male).
- `JARVIS_PIPER_DATA_DIR` (optional): directory containing the Piper `.onnx` model and `.onnx.json` config; defaults to `models`.

The bot needs View Channel, Connect, Speak, and (for text alerts) Send Messages permissions. Enable Guilds, Guild Messages, Guild Voice States, and the privileged Message Content Intent in Developer Portal > Application > Bot. The dedicated background worker is the only Discord Gateway/voice owner and joins the configured channel on startup. A valid `GEMINI_API_KEY` is required for voice transcription, conversational answers, and generated speech.

## Local speech setup

Speech recognition and synthesis run locally on the bot host; voice audio is not sent to a speech API. Install the system build tools required by Whisper.cpp and Python 3, then prepare the models:

```sh
git clone https://github.com/ggml-org/whisper.cpp.git
cd whisper.cpp
cmake -B build
cmake --build build --config Release
sh ./models/download-ggml-model.sh base.en
```

Set `JARVIS_WHISPER_BIN` to the resulting `build/bin/whisper-cli` and `JARVIS_WHISPER_MODEL` to `whisper.cpp/models/ggml-base.en.bin`, or place the binary on `PATH` and model at `models/ggml-base.en.bin` in this repository.

Install Piper and its British male voice model:

```sh
python3 -m pip install piper-tts
python3 -m piper_tts.download_voices --data-dir models en_GB-alan-medium
```

Set `JARVIS_PIPER_DATA_DIR` to the directory containing `en_GB-alan-medium.onnx` and its `.onnx.json` config if it is not the repository's `models` directory. The first listen command checks that the Whisper and Piper executables/models are available. Confirm that the selected voice model's terms fit your use.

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
- Confirmed signal announcements are synthesized with Piper's `en_GB-alan-medium` voice and played into the connected Discord voice channel.
- This is an alert-only integration. It does not place, modify, or close trades.


## Text commands

In the configured Discord server, users can issue commands in a text channel:

- `!join`: joins the configured `DISCORD_VOICE_CHANNEL_ID`.
- `!leave`: retrieves the current guild voice connection and disconnects it.
- `!listen`: a member with Manage Server permission starts transcription and chooses the text channel where transcripts are posted. The bot announces that listening is active.
- `!voice-consent`: a participant in the configured voice channel opts in to transcription for the current listening session.
- `!voice-withdraw`: immediately withdraws that participant's consent and stops processing their incoming audio.
- `!stop-listening`: stops transcription and clears all participant consent.

Only opted-in participants are transcribed. Captured utterances are limited to 15 seconds, processed one at a time, and temporary WAV files are deleted after processing; transcripts are posted to the text channel where `!listen` was issued. Leaving the configured voice channel withdraws consent. Audio is decoded and transcribed on the bot host, not uploaded to a provider.

The bot requires the **Message Content Intent** enabled in the Discord Developer Portal, as well as View Channel, Send Messages, Connect, and Speak permissions. The service requests the Guilds, Guild Messages, Guild Voice States, and Message Content gateway intents. Only commands from the configured `DISCORD_GUILD_ID` are handled.


## Conversational voice and market notifications

- Mention Jarvis in a server text channel, reply to a Jarvis message, or use `!ask your question` for a text conversation.
- A moderator starts voice transcription with `!listen`; each speaker must opt in with `!voice-consent`. Use `!voice-withdraw` to opt out or `!stop-listening` to end the session.
- Use `!voice-test` to test spoken output and `!status` to inspect connection and AI configuration.
- The worker polls the Jarvis market scanner for 5m and 15m setups. BTC has the first alert priority; other supported crypto markets are also eligible at stricter score thresholds. Alerts are deduplicated per market/timeframe round and remain paper-only.
- Voice alerts require a connected voice channel and valid Gemini credentials. If `DISCORD_ALERT_CHANNEL_ID` is set, confirmed scan alerts are also posted to that text channel.
- The current market scanner covers BTC, ETH, SOL, XRP, DOGE, BNB, and HYPE. Gold, Silver, and Oil can be discussed, but they are not yet in this scanner's live-feed universe.
- This is a paper-signal notification system. It does not place or execute trades.
