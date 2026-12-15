
const express = require("express");
const path = require("path");
const crypto = require("node:crypto");
const { DiscordVoiceService } = require("./services/discordVoiceService");
const voiceAudioRoute = require("./routes/voiceAudio");
const assistantRoute = require("./routes/assistant");

const app = express();
const PORT = process.env.PORT || 3000;

// Serve website static files
app.use(express.json({ limit: "32kb" }));
app.use(express.static(path.join(__dirname, "public")));

// The trading worker posts adjudicated signal events here. This web process only
// relays confirmed signals to Discord; it does not calculate or execute trades.
const discordVoice = new DiscordVoiceService();
app.locals.discordVoice = discordVoice;
app.use(voiceAudioRoute);
app.use(assistantRoute);

// Register listeners before startup so early failures are never emitted without a handler.
discordVoice.on("ready", () => console.log("[discord-voice] connected"));
discordVoice.on("disabled", reason => console.warn("[discord-voice] disabled:", reason));
discordVoice.on("disconnected", () => console.warn("[discord-voice] disconnected; restart service to reconnect"));
discordVoice.on("error", error => console.error("[discord-voice] error:", JSON.stringify({
  name: error?.name || null,
  message: String(error?.message || "Unknown error").slice(0, 500),
  discordCode: error?.code ?? error?.rawError?.code ?? null,
  httpStatus: error?.status ?? error?.statusCode ?? error?.httpStatus ?? null,
  voiceState: discordVoice.connection?.state?.status || null
})));

void discordVoice.start().catch(error => console.error("[discord-voice] startup failed:", JSON.stringify({
  name: error?.name || null,
  message: String(error?.message || "Unknown error").slice(0, 500),
  discordCode: error?.code ?? error?.rawError?.code ?? null,
  httpStatus: error?.status ?? error?.statusCode ?? error?.httpStatus ?? null,
  voiceState: discordVoice.connection?.state?.status || null
})));

app.post("/api/internal/signals", (req, res) => {
  const expected = process.env.JARVIS_SIGNAL_WEBHOOK_TOKEN || "";
  const supplied = String(req.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!expected || supplied.length !== expected.length ||
      !crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  const accepted = discordVoice.publishSignal(req.body);
  return res.status(accepted ? 202 : 200).json({ accepted, reason: accepted ? "queued" : "not_eligible_or_duplicate" });
});

app.get('/', (req, res) => { res.sendFile(path.join(__dirname, 'public', 'index.html')); });

// Health check
app.get("/health", (req, res) => {
  res.json({
    status: "online",
    service: "JARVIS Enterprises",
    discord: {
      connected: discordVoice.connection?.state?.status === 'ready',
      state: discordVoice.connection?.state?.status || 'offline',
      listening: discordVoice.listening,
      queuedAnnouncements: discordVoice.queue.length,
      aiConfigured: Boolean(process.env.GEMINI_API_KEY),
    },
  });
});

// @discordjs/voice 0.19.x can reject its UDP IP-discovery promise after
// Discord closes a transient voice transport. Handle only this known transport
// race, tear down the stale connection, and let the bounded reconnect loop recover.
// All other unhandled rejections retain fatal behavior instead of being hidden.
process.on('unhandledRejection', reason => {
  const message = String(reason?.message || reason || '');
  if (message.includes('Cannot perform IP discovery - socket closed')) {
    console.warn('[discord-voice] Recoverable UDP IP-discovery rejection; reconnecting voice transport.');
    discordVoice.recoverFromVoiceError(reason instanceof Error ? reason : new Error(message));
    return;
  }
  console.error('[process] Unhandled rejection; exiting to avoid running in an unknown state.', message.slice(0, 500));
  process.exitCode = 1;
  setImmediate(() => { throw reason instanceof Error ? reason : new Error(message); });
});

// Start server and gracefully release the Discord Gateway/voice connection on deploys.
const httpServer = app.listen(PORT, "0.0.0.0", () => {
  console.log(`JARVIS Enterprises running on port ${PORT}`);
});

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[shutdown] ${signal}: closing Discord voice and HTTP server.`);
  const forceExit = setTimeout(() => process.exit(1), 25_000);
  forceExit.unref();
  try {
    await discordVoice.stop();
  } catch (error) {
    console.error('[shutdown] Discord voice cleanup failed:', String(error?.message || error).slice(0, 300));
  }
  httpServer.close(() => {
    clearTimeout(forceExit);
    process.exit(0);
  });
}

process.once('SIGTERM', () => { void shutdown('SIGTERM'); });
process.once('SIGINT', () => { void shutdown('SIGINT'); });
