
const express = require("express");
const path = require("path");
const crypto = require("node:crypto");
const { DiscordVoiceService } = require("./services/discordVoiceService");
const voiceAudioRoute = require("./routes/voiceAudio");
const assistantRoute = require("./routes/assistant");
const emailAuthRoute = require("./routes/emailAuth");
const marketHistoryRoute = require("./routes/marketHistory");
const ownerTradingControlRoute = require("./routes/ownerTradingControl");

const app = express();
const PORT = process.env.PORT || 3000;

// Serve website static files
app.use(express.json({ limit: "32kb" }));
app.use(express.static(path.join(__dirname, "public")));
// Standalone local email authentication; external Discord OAuth remains untouched.
app.use(emailAuthRoute);
app.use(marketHistoryRoute);
app.use(ownerTradingControlRoute);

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

// Render can briefly overlap the old and new background-worker instances during a rolling deploy.
 // Give the previous process time to receive SIGTERM and release its single Discord Gateway/voice session.
const configuredVoiceStartDelayMs = Math.max(0, Math.min(60_000, Number(process.env.DISCORD_VOICE_START_DELAY_MS ?? 20_000) || 0));
const voiceStartDelayMs = configuredVoiceStartDelayMs + Math.floor(Math.random() * 5_000);
const voiceStartupTimer = setTimeout(() => {
  void discordVoice.start().catch(error => console.error("[discord-voice] startup failed:", JSON.stringify({
    name: error?.name || null,
    message: String(error?.message || "Unknown error").slice(0, 500),
    discordCode: error?.code ?? error?.rawError?.code ?? null,
    httpStatus: error?.status ?? error?.statusCode ?? error?.httpStatus ?? null,
    voiceState: discordVoice.connection?.state?.status || null
  })));
}, voiceStartDelayMs);
console.log(`[discord-voice] Gateway startup scheduled in ${voiceStartDelayMs}ms to avoid overlapping deploy instances.`);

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

app.get(['/','/verify-email','/reset-password'], (req, res) => { res.sendFile(path.join(__dirname, 'public', 'index.html')); });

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
      aiConfigured: Boolean(process.env.GEMINI_API_KEY || process.env.VOICE_SERVICE_TOKEN),
    },
  });
});

// discord.js voice 0.19.x can surface UDP IP-discovery socket closure as an
// unhandled rejection during a transient voice reconnect. Recover only this known
// voice-network error; unexpected unhandled rejections still fail fast.
process.on('unhandledRejection', reason => {
  const message = reason instanceof Error ? reason.message : String(reason);
  if (message.includes('Cannot perform IP discovery - socket closed')) {
    console.warn('[discord-voice] Recoverable UDP IP-discovery rejection; rebuilding the voice transport.');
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
  clearTimeout(voiceStartupTimer);
  const forceExit = setTimeout(() => process.exit(1), 10_000);
  forceExit.unref();
  try {
    await discordVoice.stop();
  } catch (error) {
    console.error('[shutdown] Discord voice cleanup failed:', String(error?.message || error).slice(0, 300));
  }
  // Background-worker deploys may briefly overlap old/new instances. Do not
  // wait indefinitely on keep-alive sockets after releasing the Discord session.
  httpServer.close();
  httpServer.closeAllConnections?.();
  clearTimeout(forceExit);
  process.exit(0);
}

process.once('SIGTERM', () => { void shutdown('SIGTERM'); });
process.once('SIGINT', () => { void shutdown('SIGINT'); });
