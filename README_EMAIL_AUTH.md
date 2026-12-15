# Jarvis Enterprises standalone email authentication

This module adds an independent local email/password authentication path. It does not use, inspect, replace, or modify the externally managed Discord OAuth provider or its sessions. It does not link accounts by email.

## Requirements

- Node.js 22.12+
- PostgreSQL
- SMTP account for transactional email
- HTTPS public app URL in production

## Install

Run from the repository root:

```bash
npm install
```

The module adds `pg`, `bcryptjs`, and `nodemailer`. Keep the existing dependencies and scripts.

## Database migration

1. Take and verify a PostgreSQL backup.
2. Confirm `DATABASE_URL` points to the intended Jarvis PostgreSQL database.
3. Review `database/migrations/005_email_authentication.sql` and `database/migrations/006_local_auth_owner_roles.sql`.
4. Apply both additive migrations in order using your normal migration process or PostgreSQL client:

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f database/migrations/005_email_authentication.sql\npsql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f database/migrations/006_local_auth_owner_roles.sql
```

This migration creates only new `local_auth_*` tables and indexes. It does not reset, drop, or alter existing Jarvis tables. Never run integration tests against production.

## Environment variables

Set these in Render's environment settings (not in Git):

- `DATABASE_URL`: PostgreSQL connection string
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`: SMTP provider settings
- `APP_BASE_URL`: public Jarvis base URL; HTTPS is mandatory when `NODE_ENV=production`
- `AUTH_RATE_LIMIT_SECRET`: optional random secret for hashing rate-limit keys\n- `JARVIS_OWNER_EMAILS`: comma-separated owner allowlist; defaults to `rneal024@gmail.com,stkryanyt@gmail.com`
- `BCRYPT_ROUNDS`: optional bcrypt cost, defaults to 12
- `EMAIL_AUTH_DB_POOL_MAX`: optional pool size, defaults to 5

Copy the variable names from `.env.example`. Do not commit credentials.

## API

All endpoints are mounted under `/api/auth`:

- `POST /register` — body: `{ "email": "...", "password": "..." }`
- `POST /verify-email` — body: `{ "token": "..." }`
- `POST /login` — body: `{ "email": "...", "password": "..." }`
- `POST /logout`
- `POST /forgot-password` — body: `{ "email": "..." }`
- `GET /reset-password/validate?token=...`
- `POST /reset-password` — body: `{ "token": "...", "newPassword": "..." }`
- `POST /change-password` — body: `{ "currentPassword": "...", "newPassword": "..." }`

Successful login sets the independent `jarvis_local_session` HTTP-only cookie. In production it is Secure and SameSite=Lax. The session expires after seven days. Password changes and resets revoke every local email-auth session. These operations do not clear or change external Discord cookies.

Passwords must be 12–72 characters and contain uppercase, lowercase, a number, and a symbol. Verification links expire after 24 hours. Password recovery links expire after exactly 30 minutes and are single-use.

Forgot-password always returns a generic accepted response, regardless of whether an eligible local account exists. IP and normalized-email request limits are stored in PostgreSQL and shared across app instances.

## Tests

Unit tests use Node's built-in test runner and do not require a database:

```bash
node --test test/email-auth.test.js
```

To run PostgreSQL integration tests, create a dedicated disposable test database, set `TEST_DATABASE_URL` to that database, and run the same command. The suite applies migration 005 and uses mocked email delivery. It cleans only test-prefixed accounts created by the suite. Never set `TEST_DATABASE_URL` to the production database.

## Frontend integration

The API is independent of Discord. The frontend provides a separate email sign-in / registration / recovery panel. Verified addresses in `JARVIS_OWNER_EMAILS` receive the `owner` role; all other registrations receive `user`. An allowlisted active account is promoted on login, so the migration can be applied after a previous local registration. Owner status is never granted by a user-submitted role field. `/api/auth/me` returns the authenticated local account and role. The `/verify-email` and `/reset-password` routes serve the recovery UI. A verified local email account is a separate identity; matching email addresses do not associate it with a Discord identity.
