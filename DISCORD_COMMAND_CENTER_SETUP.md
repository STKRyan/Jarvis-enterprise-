# Jarvis Discord Command Center

The website adds an owner-only Discord Command Center tab. It lists servers where the existing bot is installed, lists available voice/text channels, and supports joining/moving, leaving, speaking, and starting/stopping consent-based voice listening.

## Owner access

Set `JARVIS_VOICE_CONTROL_OWNER_EMAILS` on the Node web/voice service to a comma-separated list of verified **Jarvis local email-auth account** addresses authorized to operate the bot. The confirmed Jarvis local sign-in email for this setup is:

```env
JARVIS_VOICE_CONTROL_OWNER_EMAILS=Stkryanyt@gmail.com
```

This must match the email on the existing Jarvis local-auth account; it is not the Render account email.

Do not assume a Render login email is the Jarvis account email. Do not add an address until the account owner has confirmed it. An empty allowlist denies website control to everyone.

The website API validates the `jarvis_local_session` cookie against the existing local-auth PostgreSQL session table. It does not read, change, or replace Discord OAuth. Local email sign-in and Discord OAuth remain separate identities; no account linking is performed.

## Discord setup

- Invite the existing bot to every server where it should be available.
- Enable Guilds, Guild Voice States, Guild Messages, and Message Content intents in the Discord Developer Portal.
- Grant the bot View Channel, Connect, and Speak in intended voice channels.
- Grant View Channel and Send Messages in the selected transcript text channel.
- Keep the existing bot token and configured startup guild/channel environment variables unchanged.

The website checks the bot's effective Discord channel permissions before joining or enabling transcript output. It cannot bypass Discord permissions or join a server where the bot is not installed.

## Voice operation

1. Open the Discord Command Center tab and select a server.
2. Select a voice destination and press `/JOIN`. The one bot identity moves from its previous voice channel; it cannot occupy multiple voice channels simultaneously.
3. Select a text channel for transcript replies and press `/LISTEN`.
4. Each participant must join the active voice channel and type `!voice-consent` in a server text channel before their speech is transcribed. They can type `!voice-withdraw` at any time.
5. Use `/STOP-LISTENING` to stop processing speech and clear consent, `/SPEAK` to queue a spoken message, or `/LEAVE` to disconnect.

Voice listening is off until an owner explicitly starts it. Consent is not inferred from being present in a voice channel. The existing per-Discord-user conversation history is retained; do not merge it with another user's history.

## Deployment notes

No database migration is required. No production deployment is performed by this change. Configure the owner allowlist only after confirming the correct Jarvis local account email, then deploy the reviewed branch through the normal approval process.
