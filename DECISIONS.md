# Decisions

The standing choices behind this codebase, each with the reason. Read this
before changing behaviour: most of these were argued over once, some were
tried the other way and reverted, and several are owner decisions rather
than engineering ones. `DEVLOG.md` has the day-by-day story; this is the
part of it that still binds.

Format: the decision, why, where it lives in code, and what not to do.

---

## The record

**Readings are never deleted or rewritten.** The product is the compliance
record. History is append-only, a reading is judged against the limits that
applied when it was taken (`alert_threshold_history`), and a report refuses
to generate rather than print something plausible and wrong.
*Do not:* add a retention job without an owner decision. Readings are kept
indefinitely today (about 7 MB per sensor per year); the privacy policy
promises at least one year after a subscription ends.

**Recovered readings never change what happened.** A sensor stores readings
while its gateway is down and hands them back afterwards. They are filed
with the times the sensor took them, but they can neither open nor close an
alert, and they never move `last_reading_at` backwards (`readings_after_insert`
stamps only when the reading is newer; `storeDatalog` accepts only readings
older than the latest live one). Where: `apps/admin/lib/ingest/backfill.ts`.

**The backfill reaches 7 days** (`BACKFILL_MAX_AGE_MS`, 2026-12-27; was 48
hours). The sensor's own memory is the hard ceiling, about 34 days at 15
minutes. Seven covers a long weekend plus a slow site; a replay of a week is
about 10 minutes of radio per sensor. Going further wants a staged test of a
long replay first.

---

## Time

**A live reading's time is ChirpStack's `time` field.** The sensor does not
timestamp live readings; ChirpStack stamps each packet on arrival, about a
second after the measurement. Checked against the record on 2026-12-27: the
stored readings match `time` to the millisecond.
*Do not:* switch to `rxInfo.nsTime`. It was tried on 2026-12-27 and reverted
the same day: on a real uplink it was three hours behind while `time` was
right, and it would have shown the whole fleet offline. Where:
`apps/admin/app/api/ingest/route.ts`, the comment above `recordedAt`.

**The sensor's clock enters only through recovered readings**, which carry
the time the sensor took them. That clock drifts about 45 seconds a day and
resyncs on join; the backfill allows ten minutes of slack and matches by
proximity, never equality (`BACKFILL_MATCH_WINDOW_MS`,
`BACKFILL_CLOCK_SLACK_MS`). After a long outage the recovered points in a
report may be a few minutes off true time. They are never duplicated and
never affect online status.

**A reading more than five minutes in the future is clamped to now; one
more than six hours in the past is refused.** `recorded_at` is the upsert
key, so a future stamp would swallow the real reading for that slot later;
and the past is not for re-filing (`MAX_CLOCK_SKEW_MS`, `MAX_READING_AGE_MS`).

---

## Online and offline

**"Online" means a reading newer than 35 minutes**, everywhere: the SQL
sweep, both dashboards, every page (`SENSOR_STALE_MS` in `@senso/status`,
`sweep_offline_sensors()`). Two missed 15-minute readings plus margin.

**Status comes from the snapshot on the sensor row** (`last_reading_at`,
`last_temperature`, `last_reading_id`, stamped by the ingest trigger), not
from scanning `readings`. On 2026-12-18 a dashboard query that sorted a
customer's whole history timed out and showed every sensor offline. The
customer dashboard and Settings read the snapshot; the remaining pages that
still scan are listed as phase 6 in `ALERTING.md`.

**A page that cannot read its data shows an error, never "everything
offline".** Admin dashboard, customer detail and sensor page throw on a
failed read and the error boundary says so (2026-12-27). A dropped request
must not look like a fleet-wide outage.

**A gateway is marked alive by any packet it relays from a known sensor**,
not only by a stored reading. A sensor with an unseated probe transmits but
stores nothing; before 2026-12-27 it took its gateway "dark" with it.

**"Platform down" means our heartbeat stopped, never a customer's gateway.**
`platform_is_down()` looks only at the VPS pulse and ChirpStack's health. A
silent site can at most put the admin card on "late". Where:
`20260910_alerting_v2_cutover.sql`.

**After a platform outage, the offline sweep waits a full 35 minutes before
opening anything** (`platform_status.down_last_seen_at`, 2026-12-27). The
hold during the outage already existed; the gap was the moment the pulse
returned, when every sensor was stale by the outage length and customers
were emailed "check the battery" about our downtime (17 October 2026). A
customer gateway that genuinely dies during our outage is reported up to 35
minutes later than it otherwise would be. Accepted.

---

## Alerts and emails

**Threshold alerts wait out a grace period before the first email; offline
alerts do not.** `customers.alert_grace_minutes`, default 45, range 0–240,
set per customer in admin (2026-12-18). Two months at Kamachi showed most
emails were door swings and compressor cycles.

**The grace clock restarts when an alert closes.** A fridge out of range for
44 minutes and back for one reading never emails, however often it repeats.
Owner decision, 2026-12-27: that is the trade the 45-minute default makes; a
factory customer gets a lower number. Where: `claim_due_alerts()` compares
`triggered_at`, and a reopened alert is a new row.

**Limits are optional.** A sensor with no limits is monitoring only: it logs,
reports and shows "No limit set", and never alerts. Owner decision,
2026-12-27, for fridge-performance monitoring. *Do not:* create default
limits when a sensor is added, or refuse activation without limits (tried,
removed the same day). Saving only one of the two limits is not yet
possible from either site; see `TODO.md`.

**Dashboard alert tiles count temperature alerts only.** Offline alerts are
connectivity events, often a whole site at once, and would swamp the number
that says how the fridges are doing. Owner decision, 2026-12-27, after the
tiles were briefly changed to count both. Offline sensors show on the cards,
in "sensors offline" and "sites dark", and on the Alerts page.

**The report flags only sustained breaches, and says nothing about the
rest.** A reading is marked "Out of range" only when it belongs to a run of
out-of-range readings that lasted at least the customer's grace period, the
same rule as the emails, so the report and the inbox never disagree. A run
already under way at the period start is measured from the alert that
opened it. Rows that are fine, or out for one interval, carry no status at
all: no "OK", no "No limit set"; the numbers stay exactly as recorded and
the bad rows stand out. Owner decision, 2026-12-28. Where:
`apps/customer/lib/report-breaches.ts`, with `report-breaches.check.ts`
(`npm run check:breaches` in `apps/customer`).
*Do not:* bring back per-reading verdicts, or judge a report by a rule the
emails do not use.

**Reminders at +30 minutes and +2 hours, then silence until it resolves.**
Measured from `last_notified_at`, so a failed first email does not consume a
reminder. No all-clear email, no quiet hours.

**One email per customer per branch, listing everything open there.**
Recipients are the account list plus the branch list. A group login's own
recipients are never used; alerts go to the member whose sensors they are.
Customers are never emailed about gateways: a dark site is ours to notice
(admin dashboard), and its sensors raise their own offline alerts.

**No recipients is a configuration state, not a failure.** The alert is
counted as sent, recorded in `alert_notifications` as `skipped`, and logged
(2026-12-27). It is not retried. A failed database lookup is a different
thing and is retried: before 2026-12-27 the two were indistinguishable and a
dropped read could mark a batch sent, unsent.

**The sender's "ok" means nothing failed.** A run whose sends failed reports
failure, so `sender_last_ok_at` goes stale and the admin card turns "late"
within 30 minutes. Each branch is marked sent the moment Resend accepts, not
at the end of the run; each email carries an idempotency key covering the
alerts, reminder step, recipients, subject and body, so a retry after a lost
answer is the same send on Resend's side and never a second copy. One
branch's failure releases its own alerts and the loop continues.

**An alert that cannot be attributed to a sensor and customer is closed**,
not released: releasing would only re-claim it every five minutes forever.

**Suspended customers keep receiving alert emails.** Readings and alerts
continue; only the portal and reports are locked. Compliance does not pause
with the invoice.

**The alert scheduler runs from the ChirpStack VPS, not Vercel Cron.** The
Hobby plan cannot run a cron more often than daily. The sender holds while
the platform is down, so the VPS being in the sending path costs nothing;
moving it into the database is phase 5 of `ALERTING.md`, deferred.

---

## Security and data boundaries

**The database enforces the same rules as the app.** The browser holds the
customer's session, so anything the column grants allow can be written with
a raw PostgREST call, skipping the API's validation. Timezone, recipients,
threshold range and sensor-name length are check constraints
(`20261227_customer_write_guards.sql`); the app's checks are the friendly
message, the constraint is the guard. Never trust the client.

**Admin is `app_metadata.role === 'admin'`.** Only the service role can set
`app_metadata`, so a customer cannot promote themselves. It is set by hand
in the Supabase dashboard; there is no admin-creation tool by choice.
*Do not:* read the role from `user_metadata`, which the user can edit.

**Ending a customer's sessions is `end_customer_sessions()`**, a definer
function that deletes the user's `auth.sessions` rows. supabase-js's admin
`signOut` takes a session token, not a user id; a call with a user id fails
quietly (found 2026-12-28). Used after a password reset and on suspension.

**Changing a customer's email moves the login too.** The email is the login;
before 2026-12-27 only the record changed and the customer kept signing in
with an address that no longer appeared anywhere. A typo now breaks sign-in
until corrected; before, it only misdirected an invoice.

**Trigger functions are not callable over the API, and the ownership
helpers are not callable anonymously.** Postgres does not check EXECUTE when
a trigger fires, so revoking it from the API roles costs nothing (verified as
a customer login before applying). `senso_support_contact()` stays callable
by anon on purpose: the login page shows the support phone and email before
sign-in.

**Every mutating API route checks the request's Origin.** `sameOriginRequest`
in `@senso/security`, used by the customer middleware for `/api/*` and by
`requireAdmin()`. The cookie's SameSite rule already stops cross-site posts;
this is the explicit check the project rules ask for.

**The middleware skips only files at the root of `/public`.** A page route
that happens to end in an image extension still passes the session check.

**Every new table needs its own grants.** Since Supabase's change of
2026-10-30 the API roles get nothing by default; the migration that creates
a table grants what the app needs.

---

## Hardware and installation

**A sensor is registered first, activated later.** Registration (DevEUI and
AppKey in ChirpStack, the row in `sensors`) never expires; the sensor can sit
in its box for months. Activation (`commissioned_at`) is the moment its
readings enter the customer's record. Readings before it are stored but
never shown or alerted. There is no un-activate endpoint by design; see the
comment in `.../commission/route.ts`.

**The probe value is the reading.** `readings.temperature` is `TempC_DS`, the
external probe inside the fridge, never `TempC_SHT`, the sensor body's own
temperature. A reading without a plausible probe value is refused.

**Customers are not emailed about gateways.** A gateway's liveness is
derived from its sensors' readings, so it says nothing a silent sensor does
not, and a dark site is ours to fix.

---

## Marketing site and contact

**Inquiries are WhatsApp only.** No form, no email option: every button is a
`wa.me` link with a pre-filled message starting "Hello,". Owner decision,
October 2026, after a form, an email option and a choice of both were each
tried. Spelling is "Inquire". `www.sensoqa.com` is canonical; the apex
redirects to it.

**The marketing copy is the owner's.** It still promises humidity, a
per-unit grace period and a signed report, none of which the product does;
the owner has chosen to leave it. Listed in `TODO.md`, not for engineers to
fix.

---

## Things deliberately not done

- **Audit log for admin edits outside billing.** Console only. Recommended
  before a second customer; owner has deferred it.
- **Leaked-password protection** in Supabase Auth: a dashboard switch,
  currently off, owner's call.
- **One-limit sensors**: a feature, scoped in `TODO.md`.
- **Readings retention**: none; see "The record".
- **Phase 5 of alerting** (scheduler in the database) and **phase 6** (every
  page on the snapshot): deferred, see `ALERTING.md`.
