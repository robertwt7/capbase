# Deployment runbook

Production deployment for Capbase on **a single VPS** — one box running Postgres,
the app, and nginx. That is the supported, default topology; the two-box split is
kept working but demoted to [an appendix](#appendix-split-vps-two-boxes). Driven
by the compose files in this folder and the `make deploy-*` targets. The local dev
workflow (root `docker-compose.yml`, `make up/dev/down/...`) is unaffected.

## Architecture

```
                          Single VPS
        ┌──────────────────────────────────────────────┐
browser ──▶ nginx :80/:443 ──▶ web :3001 ──▶ api :3000 │
        │   (TLS, Let's        (Next.js)     (NestJS)  │
        │    Encrypt)                            │     │
        │                     jobs :3002 ────────┼─────┤
        │                     (SEC ingest)       ▼     │
        │                            postgres 127.0.0.1:5432
        └──────────────────────────────────────────────┘
```

- **Only nginx binds a public port** (80/443). `web` reaches the API at
  `http://api:3000` on the internal Docker network; nginx also proxies `/v1/`
  (the public API, for scripts) straight to it.
- **Postgres is loopback-only.** The compose default is
  `POSTGRES_BIND=127.0.0.1`, so nothing off the box can reach it. For remote
  `psql`, use [`make db-tunnel`](#remote-database-access) — not an open port.
- **jobs is never exposed; the api only under `/v1/`.** The website never sends the
  browser to the API: `API_URL` is a server-only env var (`apps/web/lib/api.ts`) —
  all of the site's API calls happen server-side in Next.js. The one public API
  surface is the key-authenticated `/v1` (see [Public API](#public-api-v1)); nginx
  forwards nothing else, so `/auth`, `/admin` and the rest stay internal. No CORS.
- **HTTPS is required, not optional**: login cookies are `secure`-only in
  production (`apps/web/app/api/*/login/route.ts`), so admin/user login silently
  breaks over plain HTTP.
- **Migrations run automatically**: the api container runs `prisma migrate deploy`
  on every boot (`apps/api/Dockerfile`) against whatever `DATABASE_URL` points at.

Files here:

| File | Purpose |
| --- | --- |
| `docker-compose.db.yml` | Postgres — base of the single-VPS stack (and the DB VPS in the split) |
| `docker-compose.app.yml` | web + api + jobs + nginx + certbot + `seed`/`admin` profiles |
| `docker-compose.all.yml` | single-VPS override: api/jobs wait for the local postgres |
| `env/*.env.example` | commented env templates — copy to `*.env` and fill in |
| `nginx/conf.d/capbase.conf` | the vhost — **static**, domain hardcoded (no templating) |
| `docker-compose.glitchtip.yml` | optional overlay: self-hosted GlitchTip error tracking |
| `nginx/conf.d/glitchtip.conf` | the `errors.capbase.fyi` vhost (boots fine before GlitchTip runs) |
| `certbot/init-letsencrypt.sh` | one-time TLS bootstrap (`make deploy-tls`) |
| `backup/recipients.txt.example` | where the age **public** key goes on the VPS |
| `backup/rclone.conf.example` | the off-site bucket remote (R2 or B2) for backups |

Real `env/*.env` files, `backup/recipients.txt`, `backup/rclone.conf`, `*.key`
and `certbot/conf|www` state are gitignored.

## Prerequisites

- A VPS (these defaults are tuned for **4 GB RAM**, plus 2–4 GB of swap — see [Tuning](#tuning)) with Docker Engine + the
  compose plugin (`docker compose version`).
- This repo cloned on it (`git clone`, later `git pull` to update) — the box
  builds its own images.
- **`capbase.fyi` A record pointing at the VPS public IP.**
- Ports open: **22, 80, 443**. Deliberately *not* 5432.

---

## Before you start (once, on your laptop)

Generate the backup keypair **first**. It is the one step that is painful to
retrofit: backups taken before it exists are unencrypted, and a key generated on
the server defeats the whole design.

```sh
make backup-keygen          # → ~/.capbase/backup-identity.key + an age1… public key
```

- The **identity (private key)** is written outside the repo, `chmod 600`. **Save
  it in your password manager now.** Lose it and every encrypted backup becomes
  permanently unreadable — there is no recovery path.
- The **public key** is what goes on the VPS. It can only encrypt, so it is safe
  to paste anywhere. `backup-keygen` prints the exact one-liner.

---

## Deploy — Flow A: ship the dataset you already have

The normal path. Your laptop already holds a fully ingested database; copying it
takes about a minute instead of the hours of throttled SEC requests a rebuild
costs, and guarantees production matches what you have been looking at locally.

**1. On the VPS — provision and start the stack:**

```sh
git clone … && cd capbase
make deploy-secrets                 # strong POSTGRES_PASSWORD / JWT_SECRET / ADMIN_PASSWORD
$EDITOR infra/env/all.env           # LETSENCRYPT_EMAIL, SEC_USER_AGENT (DOMAIN is preset)
make deploy-all                     # builds + starts EVERYTHING, Postgres included
make deploy-tls                     # Let's Encrypt for capbase.fyi
```

`make deploy-secrets` prints the generated `ADMIN_PASSWORD` **once** — save it,
though Flow A replaces it in step 3 anyway. It also rewrites the password inside
`DATABASE_URL` so the two can never drift, and `chmod 600`s the file.

(nginx restart-loops between `deploy-all` and `deploy-tls` because the cert files
don't exist yet — expected; `deploy-tls` fixes it.)

**2. Back on your laptop — ship the data:**

```sh
make db-dump-prod                   # → backups/capbase-prod-<utc-stamp>.dump
make deploy-restore FILE=backups/capbase-prod-….dump VPS=user@host CONFIRM=yes
```

`db-dump-prod`, not `db-dump`: your local database also holds the demo seed
companies (`helia`, `gridpoint`, …), e2e test accounts and whatever the e2e suite
approved onto them. It copies the database into a scratch DB, strips those
(`scripts/sql/prod-cleanup.sql`), prints before/after counts and the accounts
that will ship, and dumps the copy. Your local DB is never modified.

The dump is streamed over SSH into the VPS's own Postgres container, so the
loopback binding is not in the way and no port needs opening. It is
**destructive** — every row on production is replaced — hence `CONFIRM=yes`.

**3. Rotate the admin password — MANDATORY, not hygiene:**

```sh
make rotate-admin-password VPS=user@host
```

**Why this is not optional:** the restore replaced the `User` table with *your
local users*, including your local admin's password hash. Until you rotate,
production's admin login is whatever your dev box used.

**Which account it rotates:** `ADMIN_EMAIL` from `infra/env/all.env` (default
`admin@capbase.fyi`). The admin that came across is your *local* one, so keep
the local admin on `admin@capbase.fyi` and the default just works. If they
differ, pass `ADMIN_EMAIL=`; on a miss the script lists the `ADMIN` emails it
actually found, and `deploy-restore` prints the full user table too.

**4. Turn on backups:**

```sh
# on the VPS — the public key printed by `make backup-keygen`
echo 'age1…' > infra/backup/recipients.txt
apt-get install -y age rclone
cp infra/backup/rclone.conf.example infra/backup/rclone.conf   # fill in the bucket token
make deploy-backup              # one run now: proves dump, verify, encrypt AND upload
make deploy-backup-cron
```

Set `OPS_ALERT_EMAIL` (or a GlitchTip DSN) in `infra/env/all.env` so a failing
night is loud. From here on every `make deploy-all` also snapshots the database
before the migrations run — see [Backups](#backups).

**There is no `make deploy-seed` in this flow.** The dump already contains every
seed phase *and* its `SeedHistory` rows, so the seed runner would skip everything
anyway.

---

## Deploy — Flow B: rebuild from public sources on the VPS

Same as Flow A steps 1 and 4, but instead of restoring a dump:

```sh
make deploy-seed                # admin user (bootstrap phases only — no demo data)
make ingest-prod DAYS=1 LIMIT=1000000 SOURCE=SEC_ADV       # managers first…
make ingest-funds-prod                                     # …then their funds…
make ingest-prod DAYS=3650 LIMIT=1000000 SOURCE=SEC_EDGAR  # …then vintages/sizes
make ingest-prod DAYS=1 LIMIT=1000000 SOURCE=WIKIDATA
make backfill-sectors-prod
```

The order is forced: a fund whose manager is not yet in the `Investor` table is
dropped, and the Form D walk can only date and size a fund Schedule D has
already named.

`deploy-seed` refuses to run with a weak `ADMIN_PASSWORD` (unset, `admin12345`,
or under 16 chars) — the seed phase's fallback is fine locally and fatal in
production. The full sequence and expected row counts live in
[`docs/DATA_REBUILD.md`](../docs/DATA_REBUILD.md). A ten-year Form D walk takes
hours; this is why Flow A exists.

---

## Firewall

Default-deny inbound, three ports open:

```sh
ufw default deny incoming
ufw default allow outgoing
ufw allow 22/tcp && ufw allow 80/tcp && ufw allow 443/tcp
ufw enable
```

**5432 is deliberately absent.** Postgres binds `127.0.0.1` only, so there is
nothing to firewall — and nothing to accidentally leave open.

## Remote database access

```sh
make db-tunnel VPS=user@host          # then connect to localhost:5433
psql 'postgresql://capbase:<POSTGRES_PASSWORD>@localhost:5433/capbase'
```

A tunnel beats an open port: there is no firewall rule to maintain, it survives
your home IP changing, and it is authenticated by the SSH key you already have.
Override the local port with `TUNNEL_PORT=`.

## Backups

`make deploy-backup` does the whole cycle in one run: `pg_dump` → **restore it
into a scratch database and print row counts** → encrypt → prune → **off-site
upload**. The verify step is not optional decoration — an untested backup isn't a
backup, so every run proves the dump restores before it is kept.

- **Encryption is `age` in public-key mode.** The VPS holds only
  `infra/backup/recipients.txt` (the public key), so it can *write* backups but
  never read them. That is the intended property — verify it by trying `age -d`
  on the box and watching it fail.
- **Settings** (`BACKUP_*` in `infra/env/all.env`) are read by the script itself,
  so the cron and `make` see the same values. Local retention is
  `BACKUP_KEEP_DAYS` (default 14). The nightly cron (`make deploy-backup-cron`,
  `BACKUP_HOUR=3`) logs to `/var/log/capbase-backup.log`.
- **Free-space guard**: refuses to run below `BACKUP_MIN_FREE_MB` (2048) rather
  than half-writing a dump onto a full disk.
- **Before every deploy**: `make deploy-all` builds the images, then takes a
  `capbase-predeploy-*.dump.age` snapshot, *then* recreates the api container
  (which runs the migrations). A bad migration is a restore of a dump minutes
  old. It refuses to deploy when backups aren't set up; `SKIP_BACKUP=1` overrides.
- **Failures alert.** Any non-zero exit — dump, verify, encrypt or upload —
  posts an error event to GlitchTip (`JOBS_SENTRY_DSN`, or `OPS_SENTRY_DSN`) and/or
  emails `OPS_ALERT_EMAIL` through Resend (`scripts/notify-failure.sh`). Set at
  least one, or a failing cron is silent.

### Off-site copy (Cloudflare R2 or Backblaze B2)

A backup on the same disk as the database dies with the VPS. Every run copies the
encrypted dump to a bucket with `rclone`, then checks the object's size matches:

```sh
apt-get install -y rclone
cp infra/backup/rclone.conf.example infra/backup/rclone.conf && chmod 600 infra/backup/rclone.conf
# edit: keep the R2 or the B2 section, paste a token scoped to ONE bucket
rclone --config infra/backup/rclone.conf lsd offsite:     # sanity check
make deploy-backup                                       # → "Off-site upload → offsite:capbase-backups/…"
```

- **Retention in the bucket is a lifecycle rule** (delete after 30 days), set in
  the R2/B2 dashboard as the template describes — the VPS token never needs
  delete rights, so a compromised box can't wipe the off-site history.
- Uploads use `--immutable`: an existing object is never overwritten.
- The objects are already age-encrypted; the bucket never sees plaintext.
- `make deploy-doctor` shows the newest off-site object next to the newest local one.

### Restore drill (monthly)

Prove the recovery path from where it would actually start — the bucket and your
laptop, not the VPS. Put a copy of `rclone.conf` on the laptop (a read-only
token is enough):

```sh
rclone --config rclone.conf lsf offsite:capbase-backups | sort | tail -3
rclone --config rclone.conf copy offsite:capbase-backups/capbase-….dump.age .
make deploy-backup-verify FILE=capbase-….dump.age IDENTITY=~/.capbase/backup-identity.key
```

`deploy-backup-verify` decrypts with your identity and restores into a throwaway
database, printing row counts. To actually restore production from it, decrypt
(`age -d -i ~/.capbase/backup-identity.key -o capbase.dump capbase-….dump.age`)
and ship it with `make deploy-restore FILE=capbase.dump VPS=user@host CONFIRM=yes`.

## Error tracking & uptime

Two separate systems, on purpose: **GlitchTip** (self-hosted, Sentry protocol)
collects errors from inside the apps, and an **external uptime monitor** notices
when the box itself is gone — which GlitchTip, living on that box, never can.

### GlitchTip (errors.capbase.fyi)

The apps carry the Sentry SDKs (`@sentry/nestjs` in api + jobs, `@sentry/nextjs`
in web). Each is a **no-op until its DSN is set**, so this whole section is
optional and can be done after launch.

What gets reported: api 5xx (never 4xx — a 404 is the API working), every
server-side render/route/action error in web plus errors the browser hits, and
every failed ingest (the cron *and* manual `ingest-prod` backfills).

```sh
# once — needs the main stack running
make deploy-glitchtip-init
```

That script is idempotent. It writes `GLITCHTIP_DB_PASSWORD` /
`GLITCHTIP_SECRET_KEY` (and `GLITCHTIP_EMAIL_URL` from `RESEND_API_KEY`, so alerts
go out through Resend's SMTP relay) into `infra/env/all.env`, creates a
`glitchtip` role + database on the existing Postgres, boots GlitchTip (it runs its
own migrations), and prompts for the dashboard account. Sign-ups are disabled for
everyone else. Then:

1. **DNS + cert** — add an `errors` A record pointing at the VPS, and reissue the
   cert with both names (one lineage, both vhosts use it):
   ```sh
   CERT_DOMAINS='capbase.fyi errors.capbase.fyi' FORCE=1 make deploy-tls
   ```
2. Sign in at `https://errors.capbase.fyi`, create an organisation and three
   projects: **web**, **api**, **jobs**.
3. Paste each project's DSN into `infra/env/all.env` as `WEB_SENTRY_DSN`,
   `API_SENTRY_DSN`, `JOBS_SENTRY_DSN`, then `make deploy-all`.
4. In each project, add an alert rule that emails you on a new issue. For **jobs**
   this is the failed-ingest alert: every failed cron run (tagged `ingest:
   scheduled`) and every failed manual backfill lands there, so "1 event in 1
   minute → email" is the right rule. The api project also receives mail failures
   (tagged `mail:<template>`) and failed queue-email runs (`ops:queue-digest` /
   `ops:queue-alert`).
5. Prove it end to end (the plan's manual check): stop the API's database access
   briefly or hit a broken page and watch the event land in each project.

Day-2: `make deploy-glitchtip` after a pull or version bump,
`make deploy-glitchtip-logs` to tail it. Footprint: one all-in-one container
(web + worker, ~170 MB idle, capped at `GLITCHTIP_MEM_LIMIT=640m`) plus a 128 MB
Valkey, and a handful of Postgres connections — well inside `max_connections=50`.
Events are kept 30 days (`GLITCHTIP_RETENTION_DAYS`). Its database is **not** in
the nightly dump; error events are disposable.

The CSP's `connect-src` already allows `https://errors.capbase.fyi` for the
browser SDK.

### External uptime monitor

Use any free external monitor — UptimeRobot or Better Stack both work — with two
HTTP checks, every 5 minutes, alerting by email (and push, if you like):

| Check | URL | Healthy when |
| --- | --- | --- |
| Site | `https://capbase.fyi/` | HTTP 200 |
| Web + API + DB | `https://capbase.fyi/api/health` | HTTP 200 and body contains `"ok":true` |

`/api/health` is a route on the web container that calls the API's DB-backed
`/health` — so one check covers nginx, web, api and Postgres together. Stop the
api container once (`docker stop capbase-api`) to watch the alert fire, then
start it again.

Don't use GlitchTip's own uptime monitors for these: it runs on the same VPS, so
the outage you most need to hear about (the box, Docker or the disk) takes the
monitor down with it.

### Missed-ingest heartbeat

A failed ingest reaches GlitchTip, but a cron that **never fires** — jobs
container stopped, crash-looping, a run hanging forever — reports nothing. For
that the jobs worker POSTs to `INGEST_HEARTBEAT_URL` after every scheduled run
that succeeds, and an external dead man's switch alerts when the ping stops.

1. Create a check at [healthchecks.io](https://healthchecks.io) (free tier) —
   **period 1 day, grace 2 hours**, so a missed run alerts at 26 h. Add your email
   (and the phone app, if you like) as the integration. Better Stack heartbeats
   work the same way, if the uptime monitor already lives there.
2. Put its ping URL in `infra/env/all.env` as `INGEST_HEARTBEAT_URL`, then
   `make deploy-all`.
3. Prove it: `INGEST_ON_BOOT=true` for one deploy (or wait for the 06:00 UTC run)
   and watch the check turn green; `docker stop capbase-jobs` for a day turns it red.

No ping is sent when a run fails (GlitchTip already has that one) or when a tick is
skipped because a manual backfill holds the ingest lock — the data didn't refresh,
so a backfill longer than the grace period alerting is the truth. The jobs worker
logs a warning if the ping itself can't be delivered and carries on.

### Moderation-queue emails

The API emails **every ADMIN account** about the PENDING queue, through Resend —
so the admin account's email must be a real inbox (change it under
`/profile/settings` if the seed's `ADMIN_EMAIL` isn't):

- a **daily digest** — counts by type plus the oldest item's age — only when
  something is pending: `QUEUE_DIGEST_CRON` (default `0 8 * * *`) in
  `QUEUE_DIGEST_TZ` (default `UTC`; an IANA zone such as `Australia/Sydney`);
- an **immediate alert** when the queue reaches `QUEUE_ALERT_THRESHOLD`
  (default 100, `0` turns it off), checked every 10 minutes. It fires once, then
  re-arms when the queue drops back below the threshold. The armed state is in
  memory, so a deploy while the queue is still over the line sends it once more.

Without `RESEND_API_KEY` both are logged and skipped, like every other email.

## Credentials

Two different secrets, often confused:

| Secret | Protects | Where it lives |
| --- | --- | --- |
| `POSTGRES_PASSWORD` | the Postgres role — **also embedded in `DATABASE_URL`** | `infra/env/all.env` |
| `ADMIN_PASSWORD` | the `/admin` moderation login | `infra/env/all.env`, hashed into the DB |

`make deploy-secrets` generates both (plus `JWT_SECRET` and `MFA_ENCRYPTION_KEY`) from a URL-safe alphabet
— `@ : / ? #` in a password would corrupt `DATABASE_URL` — and refuses to re-run
over a provisioned file unless you pass `FORCE=yes`.

**Re-seeding cannot rotate the admin password.** The `001-admin-user` seed phase
upserts with `update: {}` so it can never clobber a real user, which also means
it can never update one. `make rotate-admin-password` is that missing path: it
writes a fresh bcrypt hash directly, works on a live database, and prints the new
password once.

Rotating `POSTGRES_PASSWORD` on a live database is *not* automated — generation
happens at provision time only.

## Two-factor authentication

Accounts can add an authenticator app (TOTP), passkeys and one-time recovery codes at
`/profile/settings` → Security. `MFA_REQUIRED_ROLES` makes it mandatory: a role listed there
with no second factor gets no session (an existing one is signed out on its next request), is
sent to `/login/setup-2fa` after the password, and its `/v1` keys answer
`403 { code: "MFA_REQUIRED" }` until it enrolls (the keys are suspended, not revoked).

| Env | Meaning |
| --- | --- |
| `MFA_ENCRYPTION_KEY` | Required. 32 bytes, base64 (`openssl rand -base64 32`; `make deploy-secrets` fills it). Encrypts every authenticator-app secret at rest. |
| `MFA_REQUIRED_ROLES` | Comma list of roles. **Unset = `ADMIN,CONTRIBUTOR`** (the compose default); empty = off. |
| `WEBAUTHN_RP_ID` | Optional passkey relying-party id; defaults to `SITE_URL`'s host. Passkeys are bound to it — changing domain orphans them. |

**Back up `MFA_ENCRYPTION_KEY` with the other secrets.** Losing or changing it makes every
stored authenticator secret unreadable: those users fall back to a recovery code or an admin
"Reset 2FA" (`/admin/users`). Passkeys and recovery codes don't use it. There is no rotation
tooling; rotating means resetting every authenticator-app user.

**Recovery.** A password reset by email never turns 2FA off. A user who lost every device signs
in with a recovery code, or an admin presses **Reset 2FA**, which removes every factor, signs
the account out everywhere and emails them.

### Rollout (first deploy with 2FA)

1. Add `MFA_ENCRYPTION_KEY=$(openssl rand -base64 32)` and an empty `MFA_REQUIRED_ROLES=` to
   `infra/env/all.env` by hand (`deploy-secrets` refuses to touch a provisioned file), then
   `make deploy-all`. The migration is additive; nothing changes for anyone yet.
2. Every ADMIN and CONTRIBUTOR enrolls at `/profile/settings`. Check who hasn't:
   `SELECT email, role FROM "User" WHERE role IN ('ADMIN','CONTRIBUTOR') AND "mfaEnabledAt" IS NULL;`
3. Tell contributors with active `/v1` keys that the keys will answer `403 MFA_REQUIRED` until
   they enroll.
4. Delete the `MFA_REQUIRED_ROLES=` line (or set it to `ADMIN,CONTRIBUTOR`) and redeploy.

Rollback: set `MFA_REQUIRED_ROLES=` and redeploy; enrolled users keep their factors. Rolling
back to a pre-2FA image (`deploy-rollback SHA=…`) is safe — the new columns and tables are
ignored.

## nginx

The vhost is **`nginx/conf.d/capbase.conf`** — a real static config mounted
read-only, not a rendered template. The domain is hardcoded in it.

- **Changing the domain means editing two places**: the `server_name` lines in
  that file *and* `DOMAIN` in `infra/env/all.env` (used for the cert path and
  `SITE_URL`). `make deploy-tls` compares them and refuses to run if they
  disagree, rather than letting you discover it via a certificate nginx never
  serves.
- The catch-all `default_server` returns **444** (drop, no response) so scanners
  hitting the bare IP get nothing.
- HSTS, `nosniff`, a referrer policy, gzip, and immutable caching on
  `/_next/static/` are all set there.
- **Rate limits** are per-IP `limit_req` zones answering 429: `auth` 10 r/m on
  sign-in, `writes` 30 r/m on every POST, `general` 10 r/s. On top of those,
  `crawlers` (30 r/m, burst 10) is keyed on the **bot's name** from the
  User-Agent, not its IP, so a crawler spread over dozens of addresses shares one
  bucket; search engines (Googlebot, Bingbot, …) are exempt from it. nginx's 429s
  carry `Retry-After: 60`. To see who is being throttled:
  `docker logs capbase-nginx 2>&1 | grep '" 429 ' | awk -F'"' '{print $6}' | sort | uniq -c`.
  nginx passes the
  visitor's address on as `X-Real-IP`; the web forwards it to the API on every
  write, where `@nestjs/throttler` is a second, per-user layer (limits in
  `apps/api/src/throttle/throttle.ts`, each at or above its nginx twin so nginx
  normally answers first). Nothing to configure for it.
- **`www` redirect**: shipped commented out at the bottom of the file, and not
  used at launch (see [Search engines](#search-engines)). Enabling it without a
  `www` DNS record makes issuance fail for *both* names. **Known gap:** as
  shipped it can't issue at all — the `:80` server answers only
  `server_name capbase.fyi;`, so the `www` HTTP-01 challenge lands on the
  `default_server` 444. First add `www.capbase.fyi` to that `:80` `server_name`
  (leave the `:443` block's alone, so `init-letsencrypt.sh`'s check still
  passes). Then, in this order — add the `www` A record, uncomment the block, and:
  ```sh
  CERT_DOMAINS='capbase.fyi www.capbase.fyi' FORCE=1 make deploy-tls
  ```

### Public API (`/v1`)

`location ^~ /v1/` proxies straight to `api:3000` (the web is not involved). It has
its own per-IP zone, `apikeys` (10 r/s, burst 40), deliberately **not** `crawlers`:
that zone buckets every `curl`/`python-requests` caller on earth into one 30 r/m
bucket. Behind it the API throttles per key (`API_KEY_LIMITS` in `@repo/api`).
nginx **overwrites** `X-Forwarded-For` with `$remote_addr` there — the API trusts
this hop (`TRUST_PROXY`) and keys both rate limits and per-key IP allowlists on it,
so an appended, client-supplied value would let anyone spoof their address.

Smoke test after a deploy:

```sh
curl -s -o /dev/null -w '%{http_code}\n' https://capbase.fyi/v1/me             # 401
curl -s https://capbase.fyi/v1/me -H 'Authorization: Bearer cbk_…'              # 200, your user
curl -s -o /dev/null -w '%{http_code}\n' https://capbase.fyi/v1/openapi.json  # 200
curl -s -o /dev/null -w '%{http_code}\n' https://capbase.fyi/auth/me          # 404 (web, not the API)
```

and open `https://capbase.fyi/v1/docs` (Swagger UI; "Authorize" with a key, then
"Try it out" on `GET /v1/me`).

**A leaked key**: the owner revokes it on `/profile/api-keys` (it dies on the next
request). If they can't, an admin demotes the owner to *User* or bans them on
`/admin/users` — either revokes every key they hold, in the same transaction. Keys
start with `cbk_`, so a secret scanner or a `grep` finds one pasted somewhere it
shouldn't be.

### Putting Cloudflare in front (optional)

nginx is already prepared; turning Cloudflare on is a dashboard change only.

**How it works.** With the record proxied (orange cloud), the browser talks
TLS to Cloudflare, and Cloudflare opens its own HTTPS connection to this VPS.
nginx therefore sees every request arrive **from a Cloudflare edge address**,
not from the visitor. Left alone, that would put every visitor behind the same
edge into one rate-limit bucket, and they would start getting each other's
429s. **`nginx/conf.d/cloudflare-realip.conf`** fixes that: for a request whose
peer is a Cloudflare range, nginx takes the visitor's address from the
`CF-Connecting-IP` header, so the limits, the access log, `X-Real-IP` and the
API throttler all see the real visitor. From any other peer the header is
ignored, so nobody can claim an address by sending it straight to the IP.
While Cloudflare is off the file does nothing.

To turn it on:

1. Add `capbase.fyi` to Cloudflare and switch the A record (and
   `errors.capbase.fyi`, if you like) to **Proxied**.
2. **SSL/TLS → Full (strict).** The Let's Encrypt certificate stays valid on
   the origin. **Never "Flexible"**: Cloudflare would call port 80, which
   redirects to https, and the redirect loops forever.
3. Leave HTML uncached (the default; don't add a "Cache Everything" rule).
   Pages carry per-user state from cookies.
4. Check it worked: `docker logs --tail 20 capbase-nginx` should show visitor
   addresses. If you see `172.64.x`, `104.16.x` or `2606:4700:…`, the realip
   file isn't loaded.

Certificate renewal keeps working through the proxy. The HTTP-01 challenge
passes through, and the challenge path is also served on :443 in case "Always
Use HTTPS" redirects it.

Cloudflare's ranges change rarely. Refresh them with
`make nginx-cloudflare-ips` on the laptop (it rewrites the conf file), then
commit, deploy and run `docker exec capbase-nginx nginx -s reload`.

*Optional hardening, not done:* restrict 80/443 in `ufw` to those same ranges
so nobody can bypass Cloudflare by hitting the IP. Do this only once Cloudflare
is permanently on, because turning Cloudflare off afterwards takes the site
down.

## Tuning

Postgres runs with explicit settings (`shared_buffers=1GB`,
`effective_cache_size=2GB`, `max_connections=50`, SSD-appropriate
`random_page_cost`, …) instead of the stock 128 MB defaults, and every container
has a `mem_limit` and a capped `json-file` log (10 MB × 3).

`max_connections=50` is sized from measurement, not superstition: Prisma 7 is
adapter-based, so `?connection_limit=` is a no-op and the real ceiling is
`pg.Pool`'s default of **10 per process** — api + jobs + an occasional backfill
≈ 30. No PgBouncer needed at this scale.

**All of it is env vars with 4 GB defaults**, so a resize is an edit to
`infra/env/all.env`, never a compose edit:

| Knob | Default | Rule after a resize |
| --- | --- | --- |
| `PG_SHARED_BUFFERS` | `1GB` | ≈ 25% of RAM |
| `PG_EFFECTIVE_CACHE_SIZE` | `2GB` | ≈ 50% of RAM |
| `PG_MEM_LIMIT` | `1536m` | comfortably above `shared_buffers` |
| `API_MEM_LIMIT` / `WEB_MEM_LIMIT` | `512m` | — |
| `JOBS_MEM_LIMIT` | `1g` | highest: ADV unzips multi-MB bulk files |
| `GLITCHTIP_MEM_LIMIT` | `640m` | only if you run GlitchTip (+128 MB Valkey) |

Ceilings total ≈ 3.8 GB on a 4 GB box — these are limits, not reservations, and
steady state sits far below. GlitchTip (+≈ 0.8 GB with Valkey) does not fit
alongside them at full ceiling on 4 GB: run it only with swap, or on a bigger box.
**Add swap before the first `make deploy-all`** — an on-box `next build` can use
1.5–2 GB on its own, and Vultr images ship with none:

```sh
fallocate -l 4G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab
echo 'vm.swappiness=10' > /etc/sysctl.d/99-swap.conf && sysctl --system
```

Prefer swap over lowering the Postgres limit. On an 8 GB box, restore the old
defaults: `PG_SHARED_BUFFERS=2GB`, `PG_EFFECTIVE_CACHE_SIZE=4GB`,
`PG_MAINTENANCE_WORK_MEM=512MB`, `PG_WORK_MEM=16MB`, `PG_MEM_LIMIT=3g`,
`API_MEM_LIMIT`/`WEB_MEM_LIMIT=768m`, `JOBS_MEM_LIMIT=1536m`.

## Search engines

Go-live, once, after the first deploy. A sitemap is never uploaded: Search
Console is given its **URL** and fetches it, on its own schedule, from then on.

**Apex only, no `www`.** Only `capbase.fyi` gets a DNS record and a cert;
`www.capbase.fyi` simply doesn't resolve, which costs nothing in search (no
duplicate host to canonicalise). Don't point a `www` A record at the VPS on its
own: `http://www` hits the `default_server` 444 and `https://www` serves the apex
cert (a browser warning). If a `www` redirect is wanted later, prefer the
registrar's HTTPS URL forwarding or a Cloudflare redirect rule — neither touches
the VPS. (The self-hosted route under [nginx](#nginx) needs one more change
first — see the note there.)

1. **DNS.** One A record, `capbase.fyi → <VPS IP>`. Check: `dig +short capbase.fyi`.
2. **Deploy + TLS** exactly as [Flow A](#deploy--flow-a-ship-the-dataset-you-already-have):
   `make deploy-all`, then `make deploy-tls`.
3. **Confirm the origin.** web and api both default `SITE_URL` to
   `https://${DOMAIN}` (`docker-compose.app.yml`) and `infra/env/all.env` presets
   `DOMAIN=capbase.fyi` — leave `SITE_URL` commented. (The root
   `docker-compose.yml`'s `localhost` default is the local stack only.)
   ```sh
   curl -s https://capbase.fyi/robots.txt | grep Sitemap   # → https://capbase.fyi/sitemap.xml
   ```
4. **Smoke the sitemap from outside.**
   ```sh
   curl -s https://capbase.fyi/sitemap.xml | grep -oE '<loc>[^<]*'
   ```
   Expect `static.xml`, `companies-0.xml`, `investors-0.xml`, `people-0.xml`. Only
   `static.xml` means the web container can't reach the API — fix that before
   submitting.
5. **Google Search Console.** Add property → **Domain** → `capbase.fyi` → add the
   TXT record it shows at the DNS provider → Verify. A Domain property covers
   every protocol and subdomain, and needs no HTML file or meta tag (so no code
   change).
6. **Submit.** Indexing → Sitemaps → enter `sitemap.xml` → Submit. Submit **only
   the index**, never the child files. Expect "Success" and a discovered count of
   roughly companies + indexable investors + indexable people + ~30 static pages
   (≈ 36k + 6.3k + 5.4k at launch).
7. **Request indexing** (URL Inspection) for `/`, `/companies`, `/investors`,
   `/alternatives/crunchbase`, `/alternatives/pitchbook`, `/faq`, `/about`.
8. **Bing Webmaster Tools.** Sign in → *Import from Google Search Console* (pulls
   the property and the sitemap). Covers DuckDuckGo and Yahoo too.
9. **Validate.** [Rich Results Test](https://search.google.com/test/rich-results)
   on `/faq`, one company, one person and one investor;
   [opengraph.xyz](https://www.opengraph.xyz/) on `/` and one company.
10. **Week-one watch.** Search Console → Pages. "Crawled – currently not indexed"
    should be a small fraction of what was submitted; "Duplicate, Google chose
    different canonical" should be ~0.

**What is deliberately not in the sitemap.** Thin person and investor profiles —
one Form D line under a name, or a firm with no holding, fund or officer — render
`noindex, follow` and are left out of the sitemap. They stay public and linkable,
and cross the bar with no code change as data arrives. The rule lives in the API
(`PERSON_INDEX_MIN_ROLES` in `@repo/api`, `PeopleService.listSlugs`,
`InvestorsService.listSlugs`); the web only reads `indexable` off the detail
response. Change history pages (`/companies/*/history`) are `noindex, follow` too.

## Day-2 operations

```sh
make deploy-doctor    # disk, volume size, log sizes, container health, backup age
make deploy-ps        # what's running
make deploy-logs      # tail everything, Postgres included
make deploy-down      # stop the stack, keep the data
git pull && make deploy-all   # redeploy
```

On a single VPS these all cover **the whole stack** — the Makefile detects the
topology from whether `infra/env/app.env` exists.

Every app container runs as the unprivileged `node` user, and every service has a
healthcheck (`make deploy-ps` should show all of them `healthy`): api and web are
deep checks that touch Postgres, jobs answers on `/`, nginx on a loopback-only
`/nginx-health`.

### Rollback

`make deploy-all` tags the app images with the commit it built
(`capbase-api:<sha>` …), points `:latest` at the live one, and keeps the newest
five releases on disk (`RELEASES_KEEP`). To go back:

```sh
make deploy-releases              # what's on disk, plus current/previous
make deploy-rollback SHA=<sha>    # re-run api/web/jobs on those images — no rebuild
```

**Code rolls back; the database does not.** If the release you are leaving ran a
migration the older code can't live with, restore the snapshot `deploy-all` took
just before it — the newest `capbase-predeploy-*.dump.age` — as in the
[restore drill](#restore-drill-monthly), then roll back.

### Ingest lock

The cron and manual backfills (`make ingest-prod`, `ingest-all`, …) share a
Postgres advisory lock, so they can't race each other's upserts. A cron tick that
finds a backfill running logs `Ingest lock held by another process` and skips; a
backfill that finds the cron running exits **75** and asks you to retry. The lock
lives on a database session, so a crashed run can never leave it stuck.

### Adding a data source to a live production

Production is never restored over to add data. A new source arrives as **an
additive migration** (applied by the api container's `prisma migrate deploy` during
`deploy-all`, after the `predeploy` backup) plus **re-runnable `*-prod` make targets**
run in the deployed jobs container. Every step below is idempotent: re-run it after
a failure. The worked example is the UK release (`global_geography` migration,
`INNOVATE_UK` + `COMPANIES_HOUSE` sources); the numbers are from the local
rehearsal against a prod-shaped database.

Read-only pre-checks:

```sh
ssh root@<vps>
cd /root/Development/capbase && git status && git log --oneline -1   # clean, on the previous release
df -h / && docker system df                                          # ≥ 15 GB free wanted
make deploy-doctor
```

1. **Free disk if needed** — build cache only, never images or volumes:
   `docker builder prune -f --filter until=72h`.
2. **Deploy**: `git pull && make deploy-all`. Check the `predeploy` backup landed
   (backup dir / R2), then `docker logs capbase-api 2>&1 | grep -i migrat` shows
   `20261015000000_global_geography` applied and `make deploy-ps` is all healthy.
   The migration is additive (nullable columns, a constant default, two indexes):
   no table rewrite, and the old images still run against it.
3. **Backfill country** on the rows already there: `make backfill-geography-prod`
   (~20 s; SBIR, Form C and Form D end with no nulls; a second run derives 0).
4. **Wikidata re-run** for P297 country codes and P2622 company numbers:
   `make wikidata-prod` (~6 min). Run it after 06:00 UTC so it doesn't meet the daily
   cron; a collision exits 75 and is safe to retry.
5. **UK ingest**: `make ingest-uk-prod` — Innovate UK (~3 min, ~20.9k companies,
   ~44.4k awards) then Companies House (~10–15 min: streams a ~494 MB zip, scans
   5.7M rows, keeps ~107k). Watch `docker stats capbase-jobs`: V8's heap is capped
   at ~549 MB inside the 1 GB container and both runs fit under it in rehearsal
   (peak RSS ~790 MB).
6. **Derived data**, in this order: `make backfill-identifiers-prod`,
   `make merge-candidates-prod`, `make backfill-citations-prod` (the last is the
   long one — one upsert per row across ~500k rows).
7. **Turn on the monthly refresh**: set `MONTHLY_INGEST_SOURCES=INNOVATE_UK,COMPANIES_HOUSE`
   (and optionally `MONTHLY_INGEST_HEARTBEAT_URL`, a healthchecks.io check with a
   period of 31 days) in `infra/env/all.env`, then `make deploy-all SKIP_BACKUP=1`.
   The jobs log then says `Scheduled monthly snapshot ingest [...] with cron "0 3 10 * *"`.

Verification (`docker exec -i capbase-postgres psql -U capbase -d capbase`):

```sql
SELECT "countryCode", count(*) FROM "Company" GROUP BY 1 ORDER BY 2 DESC LIMIT 10;
SELECT "externalSource", count(*) FROM "Company" GROUP BY 1 ORDER BY 2 DESC;
SELECT currency, count(*) FROM "FundingRound" GROUP BY 1;
SELECT count(*) FROM "MergeCandidate" WHERE status = 'PENDING';
SELECT pg_size_pretty(pg_database_size('capbase'));
```

**Rollback**: `make deploy-rollback SHA=<previous>` — the old code ignores the new
columns and `currency` has a default, so it runs against the new schema as is. UK
rows could be removed by `externalSource IN ('COMPANIES_HOUSE','INNOVATE_UK')` with
cascades, but a row they *enriched* keeps its filled blanks; no destructive cleanup
is scripted on purpose.

#### The EU release (CORDIS, GLEIF, Brønnøysund, SIRENE)

The same route, with the `company_registry_only` migration (one boolean + one index).
Each step is run or approved by a human, in order:

1. **Pre-checks**: `make deploy-doctor`, `df -h /`. Expect the DB to grow by
   ≈150–250k companies (the UK load was +~400 MB).
2. **Deploy**: `git pull && make deploy-all`. Check the `predeploy` backup landed and
   `docker logs capbase-api 2>&1 | grep -i migrat` shows
   `20261202000000_company_registry_only` applied.
3. **Flag register-only rows**: `make backfill-registry-only-prod` (flags the ~88k
   Companies-House-only rows; ~1–2 min; a second run updates 0). The sitemap count
   drops by the same number.
4. **Purge the Wikidata project rows**: `make purge-wikidata-projects-prod` (a dry run:
   it lists the count and every skip reason — expect ≈5.6k candidates and ~0 skips),
   review, then `make purge-wikidata-projects-prod CONFIRM=yes`. **Not reversible**
   except from the `predeploy` backup.
5. **Wikidata re-run** for the new seed and the SIREN / org number / PIC identifiers:
   `make wikidata-prod` (after the 06:00 UTC cron).
6. **EU ingest**: `make ingest-eu-prod` — CORDIS → GLEIF → BRREG → SIRENE → GLEIF.
   Watch `docker stats capbase-jobs` stays under 1 GiB; SIRENE streams ~3.8 GB of
   zips. CORDIS is the slowest from the VPS: cordis.europa.eu serves it at ~10–25 KB/s
   (a laptop gets ~500 KB/s), so its 126 MB of zips take 1.5–3.5 h, and dropped
   connections resume (`CORDIS …: connection lost at …, resuming` in the log).
7. **Derived data**: `make backfill-identifiers-prod`, `make merge-candidates-prod`,
   `make backfill-registry-only-prod`, `make backfill-citations-prod`.
8. **Monthly refresh**, after one clean manual cycle:
   `MONTHLY_INGEST_SOURCES=INNOVATE_UK,CORDIS,GLEIF,COMPANIES_HOUSE,BRREG,SIRENE`
   in `infra/env/all.env`, then `make deploy-all SKIP_BACKUP=1`. Sources run in
   registration order whatever the env says; the run on the 10th sees INSEE's stock
   of the 1st and the nightly Brønnøysund file, and every run ends with the
   `registryOnly` refresh.

Verification adds `SELECT "externalSource", count(*) FROM "Company" WHERE
"externalSource" IN ('CORDIS','BRREG','SIRENE') GROUP BY 1;`, `SELECT count(*) FROM
"Company" WHERE "externalSource" = 'GLEIF';` (must be 0) and `SELECT count(*) FROM
"Company" WHERE "registryOnly";`.

**Rollback**: the migration is additive (old images ignore `registryOnly`). EU rows
can be removed by `externalSource IN ('CORDIS','BRREG','SIRENE')` with cascades; rows
they enriched keep the filled blanks, as with the UK release. The Wikidata purge is
undone only by the `predeploy` backup, hence the dry run.

TLS does not need re-running: certbot renews on a 12h check cycle and nginx
reloads every 6h.

> ⚠️ **Never run `docker compose down -v` on the VPS.** It deletes the
> `capbase-pgdata` volume. There is deliberately no `make` target that does this
> in production; even the local `make clean` now requires `CONFIRM=yes`.

## Troubleshooting

- **`make deploy-all` refuses to run** — the `check-env` guard found a missing
  env file or a leftover `CHANGE_ME`. Run `make deploy-secrets`.
- **`make deploy-seed` refuses to run** — `ADMIN_PASSWORD` is unset, still
  `admin12345`, or under 16 characters. Run `make deploy-secrets`.
- **`rotate-admin-password` says "No user with email …"** — after a Flow A
  restore the admin is your *local* one, whatever its email was. The error lists
  every `ADMIN` email in the database; re-run with `ADMIN_EMAIL=` set to one.
- **Cert issuance fails** (`deploy-tls`): the A record must point at this VPS and
  80/443 must be reachable *before* running it. Check `dig +short capbase.fyi`
  and the firewall. `FORCE=1 make deploy-tls` recreates a bad cert. If it
  complains about `server_name`, `DOMAIN` and the vhost disagree — fix both.
- **Backup failed** (you got an alert) — check `/var/log/capbase-backup.log`.
  Common causes: `recipients.txt` missing (put the age public key there), `age`
  or `rclone` not installed (`apt-get install -y age rclone`), an expired bucket
  token, or the free-space guard tripping.
- **`make deploy-all` refuses: "Backups aren't set up"** — the pre-migrate backup
  needs `infra/backup/recipients.txt`. Set backups up, or `SKIP_BACKUP=1` once.
- **Disk filling up** — `make deploy-doctor` shows the volume, container logs and
  backup directory. Logs are capped at 10 MB × 3 per container; the usual culprit
  is the backup directory with a long `BACKUP_KEEP_DAYS`, or Docker build cache
  (`docker builder prune`).
- **A container keeps restarting after a deploy** — it may be OOM-killed
  (`docker inspect capbase-<svc> --format '{{.State.OOMKilled}}'`). Raise its
  `*_MEM_LIMIT` in `infra/env/all.env` or add swap.
- **api can't reach the DB** (api restart-loops on `migrate deploy`): check the
  `DATABASE_URL` password matches `POSTGRES_PASSWORD` — `make deploy-secrets`
  keeps them in sync, hand-editing does not. `make deploy-logs` shows the errors.
- **Login doesn't work but the site renders** — you're on plain HTTP. Auth
  cookies are `secure`-only in production; run `make deploy-tls`.
- **Where are the logs?** `make deploy-logs`, or
  `docker compose -p capbase logs -f <service>`.

---

## Appendix: split VPS (two boxes)

> **You almost certainly don't need this.** The single VPS above is the supported
> path. This is kept working for the day Postgres needs its own box.

Postgres on one VPS, the app on another. The presence of `infra/env/app.env` is
what switches every `deploy-*` target into split mode.

> ⚠️⚠️ **ORDER MATTERS** ⚠️⚠️
> Deploy the **DB first**, then copy its host + credentials into the App VPS env,
> **then** deploy the app. `make deploy-app` refuses to run while
> `infra/env/app.env` still contains `CHANGE_ME` placeholders.

1. **DB VPS** — start Postgres:

   ```sh
   cp infra/env/db.env.example infra/env/db.env
   # edit: strong POSTGRES_PASSWORD
   make deploy-db
   ```

   **This is the one topology that must override the loopback default.**
   `db.env.example` sets `POSTGRES_BIND` explicitly for that reason — point it at
   the DB VPS's **private** IP (never a public one).

2. **Note the DB host + creds.** Use the private IP once the private network is
   up; a public IP works only if you firewall 5432 to the App VPS.

3. **App VPS** — fill the env, *then* deploy:

   ```sh
   cp infra/env/app.env.example infra/env/app.env
   # edit infra/env/app.env:
   #   DATABASE_URL       → postgresql://capbase:<PASS>@<DB_VPS_PRIVATE_IP>:5432/capbase?schema=public
   #   DOMAIN             → must match server_name in nginx/conf.d/capbase.conf
   #   LETSENCRYPT_EMAIL  → your email
   #   JWT_SECRET         → openssl rand -hex 32
   #   ADMIN_PASSWORD     → 16+ chars
   make deploy-app
   make deploy-tls
   make deploy-seed   # first deploy only
   ```

4. **Private network + firewall** (Hetzner / exe.dev; not scripted):

   ```sh
   # DB VPS — only SSH + Postgres from the App VPS's private IP
   ufw allow 22/tcp
   ufw allow from <APP_VPS_PRIVATE_IP> to any port 5432 proto tcp
   ufw enable

   # App VPS — SSH + web only
   ufw allow 22/tcp && ufw allow 80/tcp && ufw allow 443/tcp
   ufw enable
   ```

Note that `make deploy-restore` and `make db-tunnel` assume the database runs on
the box you SSH into; in a split they target the DB VPS.

## Not covered yet (future work)

- **PITR / WAL archiving** (pgbackrest, wal-g). Nightly dumps bound data loss at
  24h, which is the accepted trade for one box.
- **Postgres TLS** — `sslmode=require` + server certs. Moot on a single box where
  the connection never leaves the Docker network.
- **CI image builds** — build/push in CI and pull on the VPS instead of building
  on-box (the SHA tags `deploy-all` already uses would carry over).
- **`postgres:16` → `17`** — the tag is a pinned major on purpose; a bump is its
  own maintenance task because the data directory is not forward-compatible. The
  sequence is: `make deploy-backup`, `make deploy-down`, remove the
  `capbase-pgdata` volume, bump the tag, `make deploy-all`, restore.
  **Never point 17 at a 16 PGDATA.**
- **Moving single-VPS → split later** — `pg_dump` on the old box, `pg_restore`
  into the new DB VPS, flip `DATABASE_URL`, add `infra/env/app.env`.
