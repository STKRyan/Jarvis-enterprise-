# Jarvis 3.0 — THE GOAT HUD

A responsive, single-page HTML market dashboard with a dark HUD aesthetic.

## Included
- Two-by-two desktop panel grid: price chart, Level 2 order book, threat radar, terminal.
- Animated falling Bitcoin-whale background and THE GOAT watermark with angel/devil accents.
- Separate 5-minute and 15-minute signal banners and countdowns.
- Mobile responsive layout.

## Important
This repository currently contains a **front-end demo**. Prices, order-book depth, threat values, and BUY/SELL labels are simulated. It does not connect to an exchange, place trades, or produce verified market calls. Connect authenticated market-data services and a validated signal engine before relying on any live values.

## Run locally
Open `index.html` in a browser. No build step or dependencies are required.

## Free hosting
This is a static site and can be hosted on a free static-site tier. Configure the repository root as the publish directory and leave the build command empty.


## Website conversational assistant

The Express website includes a browser assistant panel. Deploy this as the Node/Express web service on Render; a static GitHub Pages deployment cannot run these API routes:
- Typed chat posts to `/api/assistant/chat`.
- A user-started microphone recording is sent to `/api/assistant/voice`, transcribed, passed to the LLM, and returned as synthesized speech.
- A user-started screen share uses the browser's `getDisplayMedia()` permission prompt. The page previews the share locally and submits a still frame about every five seconds to `/api/assistant/screen` for vision analysis. Those frames are sent to the configured AI provider for analysis; do not share sensitive screens. This is **sampled frame analysis**, not a continuous WebRTC video stream. A WebRTC media relay/SFU and a receiving analysis worker are still required for continuous live video.
- Browser sessions receive signed, HttpOnly cookies and separate in-memory conversation histories. Sessions and conversation state reset when the web process restarts; this is not a replacement for authenticated account-level identity.

### Required website environment variables

Configure these on the Jarvis web service in Render:

- `OPENAI_API_KEY` — secret API key used only server-side for chat, transcription, vision and speech.
- `JARVIS_LLM_MODEL` — optional; defaults to `gpt-4o-mini`.
- `JARVIS_STT_MODEL` — optional; defaults to `whisper-1`.
- `JARVIS_TTS_MODEL` — optional; defaults to `gpt-4o-mini-tts`.
- `JARVIS_TTS_VOICE` — optional; defaults to `onyx`.
- `JARVIS_WEB_SESSION_SECRET` — recommended long random secret for signing browser session cookies.

The Discord voice assistant also uses `OPENAI_API_KEY` (or `JARVIS_OPENAI_API_KEY`) and `JARVIS_LLM_MODEL`. Discord participants must opt in using the existing `!voice-consent` command after a moderator starts `!listen`. Each Discord user has a separate short-lived conversation history, cleared when consent is withdrawn or listening stops. Piper remains the Discord speech output engine.

All voice and screen actions require an HTTPS website and explicit browser permission. Do not expose API keys in frontend JavaScript. Trading remains paper-only. The website must not label prices, order books, calls, parlay probabilities, P&L or cash-out values as live until a verified market feed and the corresponding engines are connected.
