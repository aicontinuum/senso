# Senso Dev Log

Running record of what was built each session. Most recent first.

---

## 2026-09-24 — Branch recipients: addition, not replacement

Decided today, on the customer's own reading of the rule: an address on
**All branches** is emailed about any alert anywhere; an address on **one
branch** is emailed only about that branch. Both are emailed when both
apply. Phase 4 had a branch list *replace* the account list for that
branch, which the flat list on Settings could not say honestly: "ops@ on
all branches, manager@ on West Bay" would have meant ops@ hears nothing
from West Bay.

The change is one rule in two places: the alert job's per-branch list is
now the account list plus the branch's own, still resolved from the rows
alone so recipients never depend on what else is open; and the customer
app's `effectiveRecipients` says the same for the sensor page. Storage is
unchanged (`customers.alert_recipients`, `branches.alert_recipients`).
A customer who never touches branches is emailed exactly as before.

The Settings card is one flat list: every address tagged with its branch
or All branches, and one add row of address, branch dropdown, Add. No
section per branch, nothing to expand.

---

## 2026-09-23 — Branches, phase 1: the schema

Multi-location support, taken off the out-of-scope list by decision today. The
plan is four phases; this is the first and is invisible to every customer.

**What a branch is.** A row in `branches` (`customer_id`, `name`, optional
`address`) and a required `branch_id` on `gateways`. It is a grouping on the
gateway, not a security boundary: ownership still resolves sensor → gateway →
customer, so `customer_owns_sensor()` and every existing policy are untouched.
Customers read their own branches through one select policy; writes are
service-role only.

**Every customer has one.** The migration creates a branch per existing
customer named after the business and points their gateway at it; a trigger
on `customers` does the same for every customer created from here on. So the
invariant "a gateway is always in a branch" holds without the admin create
route knowing about branches at all.

**Guards.** A gateway's branch must belong to the gateway's customer (checked
on insert and on any change of branch or customer); a branch never moves
between customers; a branch with a gateway cannot be deleted; names are
unique per customer ignoring case and spacing.

**Admin route.** `POST /api/customers/[id]/gateways` now resolves the branch:
the customer's only one when there is one, otherwise a `branchId` from the
body that must be one of the customer's own. That is the one code path that
inserts gateways, and it had to change before the migration goes live.

**Tests.** `supabase/tests/branches/` — 21 cases on PostgreSQL 16, including
RLS as a signed-in customer through a stub `auth.uid()`.

Phases 3 and 4 (customer app grouping, per-branch recipients and address)
wait for a real two-site customer.

## 2026-09-23 — Branches, phase 2: the admin side

**Customer page.** A Branches card between Account and Gateways: each row
is the name, the address (or "No address") and how many live gateways sit
there, with Edit inline and Remove only where the database would allow it
(not the last branch, not one that has ever had a gateway). Add branch opens
the same form under the header. `BranchForm` serves both add and edit.

**Gateways card.** The link form (`LinkGatewayForm`, split out of the
section, which was over size) shows a Branch picker only when the customer
has more than one branch. The table gains a Branch column under the same
condition, and that cell is a select: changing it moves the gateway. With
one branch the card is pixel-for-pixel what it was.

**Routes.** `POST /api/customers/[id]/branches`, `PATCH` and `DELETE`
`…/branches/[branchId]`, `PATCH …/gateways/[gatewayId]` (`{ branchId }`).
All admin-only through the shared `requireAdmin`; a duplicate name comes
back 409 in words; the branch lookup is scoped to the customer, so another
customer's id is a 404. The database guards remain the last word.

Flagged, not touched: `customers/[id]/page.tsx` calls `Date.now()` in the
component body, which the React compiler lint refuses. Predates this work;
the billing loader's fix (return `now` from the loader) is the pattern.
(Fixed later the same day: the page now loads through `lib/customers/detail.ts`.)

## 2026-09-23 — Branches, phase 3a: the customer dashboard

Brought forward from "when a two-site customer exists" because the home
account is now one, for testing.

**One branch: unchanged.** `hasBranches()` is the gate everywhere; it is
true only from the second branch on.

**Two or more.** A segmented filter (All branches, then each branch) sits
beside the Sensors heading; the choice is `?branch=` in the URL, so the
page stays a server component and a filtered view is a link. On All, tiles
are grouped under a heading per branch, empty branches included, so a site
with nothing installed yet is still visible. On one branch, that branch's
tiles alone. The summary bar counts what is shown.

**Gateway tile.** With several gateways it now reads "1 of 2 online" rather
than "Online", so one dark site is not hidden behind another that is fine.
This holds for any customer with two gateways, branches or not.

Split out of the page: `SensorGrid` (the tiles and their stagger) and
`BranchFilter` (the segmented control writing to the URL). The branch
helpers live in `lib/branches.ts` for the pages that follow.

Flagged, not touched: `dashboard/page.tsx` has the same `Date.now()` in
the component body as the admin page had. Same fix applies.

## 2026-09-24 — Branches, phase 3b: sensor and alert pages

Where a customer lands from an email or a forwarded link, the page now
says which branch it is about, when there is more than one to tell apart.

- **Sensor page:** the branch name under the title, and a Branch row in
  Device Info above Gateway.
- **Alerts list:** a Branch column after Sensor.
- **Alert detail:** the branch name leads the subtitle line for both kinds
  (threshold and no-readings).

Each page loads the branch through the gateway join (`branches (name)`)
and the customer's branch list, and names the branch only when
`hasBranches()` is true. Single-branch customers see no change.

## 2026-09-24 — Branches, phase 3c: reports are per branch

A Monitoring Report is a record for one premises, so with two or more
branches the settings card gains a Branch choice (segmented, no "All")
above the sensor list. The list shows only that branch's sensors, and
choosing another branch starts the selection over with its live sensors,
as the page does on first load. The header, the PDF, the CSV's first line,
the file's share title and the mail text all read "Customer — Branch".
With one branch nothing changes. The address on the header is phase 4.

## 2026-09-25 — Groups, phase 1: one owner login, several accounts

The answer to "a supervisor in a rush prints the wrong branch": each site
is its own account, and the owner gets a **group** login that reads all of
them. Decided over branch mode (a PIN-gated chooser inside one login),
which prevents accidents but not intent, and over sub-accounts, which is
this from the other direction at higher cost. Branches stay as built for
the owner-operator with one login.

**Schema** (`20260927_groups.sql`). `customers.is_group`, and
`customer_group_members (group_id, member_id)`. Guards: only a group has
members, never itself, never another group; an account belongs to at most
one group; a group never owns a gateway; the flag cannot flip under a row
that depends on it. Admin-only to change.

**Access.** One new question, `customer_can_view(customer)`: this login
owns the account, or owns a group it belongs to. `customer_can_view_sensor`
asks it of a sensor. Both SECURITY DEFINER with search_path pinned. Every
SELECT rule that resolved ownership now asks that question: customers,
gateways, sensors, branches, threshold history, alert comments, and (once
their live definitions were captured) alert_configs, readings, alert_logs.
No write rule changed; `customer_owns_sensor()` stays as the write gate,
and the tests prove the owner login can neither rename a member's sensor
nor add a threshold to it.

**Two things found in the live rules on the way.** The duplicates TODO.md
listed (three SELECTs on alert_configs, two on readings) are pruned to one
each. And `alert_logs_select_own` reached an alert only through its
threshold config, so every "stopped reporting" alert was invisible to the
customer under RLS: emailed, then missing from the Alerts page. The
rewritten rule covers both kinds; a test pins it.

**Tests.** `supabase/tests/groups/`, 32 cases, on top of the branches
fixtures: structure, the owner reading everything of its member and
nothing else, a member seeing only itself (now including offline alerts),
an outsider seeing nothing of the group, grants, the definer function.

## 2026-09-25 — Groups, phase 2: the admin side

- **New group account**, its own button beside New customer and its own page,
  sharing the form with New customer (`NewAccountForm`). The create route
  stores `is_group`; everything else about creating a login is unchanged.
- **Group page**: Account card, then a **Members** card in place of the
  device cards (a group owns none and is emailed about nothing). Add
  member picks from accounts that are neither groups nor already in one;
  Remove asks once and says the account itself is untouched. Each member
  links to its own page.
- **Member page**: "Member of X, whose owner login can see this account"
  under the title, linking to the group.
- **Customers list**: groups in their own Groups card above the Customers card,
  with a Members count; members show "in X" under the email. The two tables
  are `GroupsTable` and `CustomersTable`; the Groups card exists only when
  there is a group.
- **Billing** skips groups: they hold no plan, their members are billed.
- Routes `POST /api/customers/[id]/members` and `DELETE …/members/[memberId]`,
  admin-only; the database's guards come back as 409 in their own words.

## 2026-12-28 — Reports flag only sustained breaches

The report judged every reading on its own: a green "OK" or a red "Out of
range" per row, so one 15-minute door swing printed as a red line in a
compliance document, exactly the noise the grace period removed from the
emails a week earlier.

Now the report uses the email's rule. A reading is "Out of range" only when
it belongs to a run of consecutive out-of-range readings that lasted at
least the customer's grace period (`customers.alert_grace_minutes`, carried
per sensor so a group report spans members correctly). A run under way at
the period start is measured from the alert that opened it, which
`alert_logs` holds even when it falls before the period. The "OK" badge is
gone, and so is "No limit set" per row (the Range column already shows a
dash); a row that is not a breach shows its number and nothing else.
Screen, PDF and CSV all take the rule from `lib/report-breaches.ts`, which
has no runtime imports so `report-breaches.check.ts` runs it in plain Node
(eleven cases). `ALERT_GRACE_DEFAULT_MIN` moved to `@senso/status` so both
apps read one value.

## 2026-12-27 — Pre-onboarding review: reliability first, then security, then tidying

Before the next customer goes live, the whole system was read against two
questions the owner put plainly: can a customer fail to get an alert, and
can something show offline when it is not. Five reviews (customer app,
admin app, ingest and sender, marketing site and repo hygiene, then a
dedicated reliability pass over the alert path and the online/offline
logic), every finding verified by hand before anything was changed.

**Alerts that could be lost or doubled (fixed).**
- The sender discarded the errors of its context reads. A dropped
  `customers` read looked like "customer with no recipients" and the whole
  batch was marked sent, unsent. The reads now retry and throw; the run is
  recorded failed and the leases expire.
- Alerts were marked sent only after the loop. A run cut short by the
  platform's timeout re-sent every email that had gone before. Now each
  branch is marked as soon as Resend accepts, and the same email carries an
  idempotency key, so a lost answer cannot become a second copy.
- A run whose sends all failed still reported `ok`, so the watchdog saw a
  healthy sender while nothing left. `ok` is now "nothing failed"; a
  failing Resend key shows up on the card as "late" within half an hour.
- A customer with no recipients anywhere was marked sent in silence; the
  skip is now a `skipped` row in `alert_notifications` and a log line.
- One branch that could not build its email took the whole run down and
  starved every other customer's alerts behind it. Each branch now fails
  alone and releases its own alerts.

**Offline when it is not (fixed).**
- After a platform outage the sweep compared every sensor against the
  35-minute window the moment the pulse returned, and emailed customers
  "sensor offline, check the battery" about Senso's own downtime. The
  sweep now records when it last saw the platform down and opens no
  offline alert until a full window has passed (`down_last_seen_at`).
- Ingest stamped the gateway alive only after a reading was stored, so a
  sensor with an unseated probe took its gateway "dark" with it. The stamp
  now happens for any packet from a known sensor.
- `recorded_at` stays ChirpStack's `time`. A reviewer suspected it was the
  gateway's clock because an October uplink showed `rxInfo.nsTime` three
  hours apart from it; checked against the stored readings on 12-28, `time`
  matched to the millisecond and `nsTime` was the wrong one. A change to
  prefer `nsTime` was made and reverted the same day, before main.
- The customer Settings page still sorted the whole reading history with no
  limit, the query that timed out on 12-18 and showed everything offline.
  It reads the sensor snapshot now, like the dashboard.
- The admin dashboard, customer detail and sensor page ignored read
  errors and rendered every sensor offline on a dropped request. They now
  fail visibly instead.
- Dashboard alert counts were briefly changed to include offline alerts
  and changed back on the owner's call: an offline alert is a connectivity
  event, often a whole site at once, and would swamp the fridge number.

**Database (migrations applied live via the Supabase MCP).**
- Comments on "stopped reporting" alerts could never be saved: the three
  `alert_comments` policies joined through `alert_config_id`, which those
  alerts lack. A helper `alert_log_sensor()` resolves either kind.
- Timezone, recipients, threshold range and sensor-name length are now
  check constraints. The browser holds the session, so a customer could
  write any value with a raw PostgREST call; an unknown timezone would
  have crashed the sender for everyone (`Intl.DateTimeFormat` throws).
- Hygiene from the Supabase advisor: TRUNCATE/REFERENCES/TRIGGER/MAINTAIN
  revoked from the API roles (and from future tables); trigger functions
  not callable over the API; ownership helpers not callable anonymously;
  one function given a pinned search_path; two policies use
  `(select auth.uid())`; seven foreign keys indexed. `senso_support_contact`
  stays anonymous on purpose: the login page shows it before sign-in.

**Security and correctness, smaller.**
- Admin: changing a customer's email now moves the login too (before, the
  customer kept signing in with the old address); a password reset and a
  suspension end existing sessions; a same-origin check on every mutating
  route (both apps); the middleware no longer skips page routes that end
  in an image extension; a customer who lands on the admin login is
  signed out of that site only; stricter uuid check; a failed customer
  read is an error, not a 404.
- Customer: API calls without a session get a 401 instead of a redirect;
  the account route validates its fields and guards its JSON; database
  failures are 500s; sensors carry their gateway's customer id; the
  threshold defaults are named constants in `@senso/thresholds`.
- Ingest: body fields type-checked (400, not a thrown 500); the region
  check no longer passes when the field is missing; rssi/snr/sf coerced.
- Removed: dead Supabase singletons in both apps, Next scaffold images,
  `@senso/mock-data` and `@radix-ui/react-label` dependencies. Added on
  www: Permissions-Policy, robots.txt, sitemap.xml.

**Pre-push verification (12-28).** Production builds of both apps; the
alerting fixture suite extended with seven cases for the recovery hold (40
pass); the groups suite re-run with the new policies and constraints on top
(47 pass); both apps started in production mode and probed: unauthenticated
pages redirect, API calls get 401 JSON, cross-site requests 403, page routes
ending in an image extension are gated, public files and static chunks are
not; the live job ledger shows every sender, sweep and watchdog run green
under the old code since the migrations went in. A separate adversarial read
of the diff found one real blocker: `auth.admin.signOut` takes a session
token, not a user id, so the sign-out after a password reset or suspension
was failing silently. Replaced by `end_customer_sessions()`, a definer
function that deletes the user's rows from `auth.sessions` (refresh tokens
cascade; the auth server refuses a token whose session is gone). Also from
that read: the Resend idempotency key now covers recipients, subject and
body, since Resend refuses a reused key with a different body; a failed
"mark as sent" fails the run instead of counting as emailed; an alert with
no customer is closed rather than re-claimed every run; admin sensor names
share the 60-character limit the database enforces (`SENSOR_NAME_MAX_LENGTH`
in `@senso/status`); the admin dashboard has an error boundary for the new
throws; `timezone_valid()` checks `pg_timezone_names` exactly.

**Limits are optional, by decision.** A sensor with no limits is monitoring
only (no alerts, dashboard says "No limit set"); that is a product choice,
not a gap, so the activation guard added during the review was removed.
Saving only one of the two limits is not yet possible from either site;
see TODO.

**Known and deliberately left.** The grace period restarts when an alert
closes: a fridge out of range for 44 minutes and back for one reading
never emails, however often it repeats. That is the trade the 45-minute
default makes; a factory customer gets a lower number. A stale VPS pulse
holds all alerting with one ops email. Group logins use the member's
recipients, never the group's. Admin edits outside billing are logged to
the console only. Marketing copy still promises humidity, a per-unit
grace period and a signed report. Supabase's leaked-password protection
is a dashboard setting, off.

## 2026-12-27 — Backfill window widened from 48 hours to 7 days

Kamachi's gateway went silent at 16:33 UTC (power or internet at the
restaurant; ChirpStack showed it offline, the VPS and ingest were healthy).
The question came up: how long can a site be down before readings are lost?

The 48-hour window was our own caution, not a hardware limit. The LHT65N
stores about 3,300 readings, roughly 34 days at 15 minutes, so that is the
true ceiling. `BACKFILL_MAX_AGE_MS` is now 7 days: covers a long weekend
plus a slow site, and a replay of a week is about 10 minutes of radio per
sensor. Going further than 7 days wants a deliberate test of a long replay
first; the dedup and clock-slack logic has only ever seen two-day gaps.

## 2026-12-18 — Kamachi's dashboard showed every sensor offline: a query that outgrew its timeout

The customer dashboard said 0 online, 7 offline, no temperatures, while
each sensor's own page said online. The gap: the dashboard fetched the
latest reading per sensor by sorting the customer's whole reading
history newest-first and taking 35, and the readings policy,
`customer_can_view_sensor(sensor_id)`, was a function called once per
row. Measured as the customer: 31,475 rows, 9.2 s, past the 8-second
statement timeout on the authenticated role; Postgres logs confirm the
cancellations. The loader ignored the error and treated "no readings"
as offline. The sensor page asks for one sensor, ten rows, and was fine.
Two months of one customer's data was enough.

Fixed at both ends. The dashboard now reads the per-sensor snapshot
(`last_reading_id/at/temperature`, kept by the ingest trigger since
2026-09-10) and asks `readings` for nothing, so it never grows. And the
readings policy is rewritten as a set membership (`20261218_readings_policy.sql`),
`sensor_id in (select … where customer_can_view(g.customer_id))`, which
Postgres evaluates once and hashes: the same query in 198 ms. Same
meaning as the function, so reports and the sensor page keep their
scope and lose the per-row cost. Applied live through the Supabase MCP
and verified as the customer and as an unknown user.

## 2026-12-18 — Alert emails wait out a grace period, set per customer

Two months of Kamachi showed the email volume was door swings: an alert
opened on the first reading out of range and was emailed within five
minutes, closed on the first reading back in, and every restocking was a
fresh alert and a fresh email. Decided: the alert still opens at once
(dashboard red, excursion in the report), only the first email waits
until the reading has stayed out of range for the customer's grace
period, and an alert that resolves inside it is never emailed. Offline
alerts are untouched; the sweep already waits 35 minutes.

`customers.alert_grace_minutes` (`20261218_alert_grace.sql`), default 45
(three readings), 0 to 240, checked in the database; set on the customer
page's new "Alert emails" card (`POST /api/customers/[id]/alert-grace`,
admin only). `claim_due_alerts` reads it through alert_configs → sensors
→ gateways → customers; a customer it cannot resolve gets 0, not
silence. Reminders now count from the previous email (30 min, then 2 h)
rather than from the opening, or the 30-minute one would have landed
five minutes after a 45-minute first email. Verified on a local
Postgres: a 10-minute kitchen alert is held, a 50-minute one claimed, a
factory at 0 claimed at 3 minutes, an offline alert claimed at once, a
resolved one never, reminders on their new clock.

Factories or pharmacies that want every excursion at once get 0; the
per-sensor override can come when a customer asks for it.

## 2026-10-24 — Page speed: functions moved next to the database, fewer round trips

Every page felt slow. The cause was mostly distance: the Vercel projects
had no region set, so the functions ran in Washington while Supabase is
in Singapore, and a customer page made about ten calls in a row, each
a quarter of a second across the Pacific. Done today:

- **Vercel Function Region → Singapore (sin1)** on the customer and admin
  projects, by hand in the Vercel settings, Washington unticked. The
  marketing site is static and needs nothing.
- **One client, one sign-in check, one customer row, one scope per
  request** in the customer app: `createClient`, `getCustomer` and
  `loadScope` are wrapped in React's `cache`, so the layout, the page and
  the loaders share the answers instead of each asking Supabase again.
  Four calls fewer on every page. `cache` is scoped to one request's
  render and is a plain call in route handlers.
- **Independent queries run together**: the customer dashboard fetches
  an ordinary account's gateways alongside its scope; the admin dashboard
  fetches recent readings and alert configs in one go.

Not changed: pages stay fully dynamic (the CSP nonce needs it), and no
response is cached, so nothing a customer sees can be stale or shared.

## 2026-10-24 — Reports: a sensor linked by mistake and unlinked leaves no trace

S-0118 was linked to the Home account, never activated, and unlinked
again; the Reports picker still listed it, "Retired · Not in service",
unselectable, with a bin. A retired sensor is listed so its history can
still be reported; one that was never commissioned has no history, so
listing it only invites the question. The Reports loader now leaves out
a sensor that is both retired and never commissioned. Nothing is
deleted and no migration: the row and the invariant stay, the page just
stops showing a sensor that has nothing to say. A live sensor that is
not yet in service is still listed as before.

## 2026-10-17 — First real platform outage: Hostinger stopped the VPS for 38 minutes

At 15:15 UTC (18:15 Doha) the VPS shut down cleanly and stayed off
until 15:54 UTC. The cause is in the journal of the previous boot:
`qemu-ga: guest-shutdown called` followed by `systemd-logind: System is
powering down (hypervisor initiated shutdown)`. That is Hostinger's host
telling the virtual machine to power off, not anything on the server:
no reboot was requested from inside, unattended-upgrades does not
reboot, and the machine came back on the kernel that an earlier update
had left waiting (6.8.0-137 → 6.8.0-147). Most likely host maintenance
or a migration; Hostinger's panel showed nothing.

What held up, end to end: the watchdog emailed "platform is DOWN" at
15:30 UTC and "back" after the boot; every container came up on its own
with the host (restart policy); the two Home sensors kept transmitting
through the gap (frame counters 4912–4914 were sent with nobody
listening) and the backfill fetched them afterwards; the Vercel side
(offline sweep, email run) never stopped. Readings resumed at 16:08
UTC.

Lessons: a "gateway offline" on the admin dashboard with the VPS
pulse also stale is the server, not the site; look at the watchdog card
before touching hardware at the customer. The gateway was power-cycled
unnecessarily and the probes were handled, which produced an hour of
warm readings and an out-of-range alert that cleared by itself. Pending:
31 apt updates on the VPS, to be applied after a snapshot on a quiet
day; and find Hostinger's maintenance-notification setting.

## 2026-10-09 — www: no form, every inquiry button is a WhatsApp link

Asked whether the booking form was needed when it only led to WhatsApp.
It was not: five fields on a phone before anything happens, and two
WhatsApp buttons on one page that behaved differently. Dropped it. Every
"Inquire on WhatsApp" button, the pricing buttons and the footer link now
open a chat with the office number and one line pre-filled, "Hi Senso,
I'd like to inquire about temperature monitoring for my business."; the
office asks for the site details in its reply. The dialog, its toast, the
form styles and most of `site.js` went with it; the script is the mobile
menu only. Same day: privacy policy page at `/privacy` from the office's
text (retention at least one year after the subscription ends, no Terms
page), FAQ trimmed and extended, footer contact column simplified, the
WhatsApp glyph on every WhatsApp button, and the header button hidden on
phones where the menu carries it.

## 2026-10-03 — www: the booking form hands over to WhatsApp

The site has no server, so the booking dialog could not send anything;
it closed with "Request received" and nothing was received. Decided
against wiring an email backend: "Continue on WhatsApp" now opens a
chat with the office number with the answers already typed in (name,
business, what to monitor, how many units, and a phone number only if
one was given), and the visitor presses send. A "Send by email" button that opened the
visitor's mail app was tried the same day and dropped by decision:
WhatsApp only. Nothing to host, no secrets, and the visitor sees the
message go. Name is the one required
field; the phone field is optional since the chat carries their number.
The number lives in `site.js` and in the `wa.me` links; the README says
to change both. The contact email is `info@sensoqa.com`, forwarded by
Cloudflare Email Routing on the bare domain (MX records added, the SPF
was already Cloudflare's; Resend's records stay on `send.`).

## 2026-10-03 — Marketing site: `apps/www`, plain HTML for www.sensoqa.com

The home and How-it-works pages arrived as a Claude Design export: two
`.dc.html` files that, on every visit, pulled React, ReactDOM and a 3 MB
Babel from unpkg, compiled the page in the browser, and fetched each
icon from unpkg one by one. Blank if unpkg is slow, and the opposite of
the "few moving parts" rule. Rebuilt as static files in `apps/www`: two
pages, one stylesheet (the design system's tokens plus class rules that
stand in for its Button, Card, Badge, field, Dialog and Toast
components), a 60-line script for the mobile menu and the booking
dialog, and the five images the pages use. Icons are inline SVG from
lucide. Nothing is loaded from a third party except the Google fonts.
The layout keeps the designer's inline styles; this folder is not one
of the Next apps, and the no-inline-styles rule is theirs. Its own
Vercel project, root `apps/www`, `sensoqa.com` redirects to
`www.sensoqa.com` in `vercel.json`, and the app sites are untouched.
Placeholders kept on purpose until the office fills them: the WhatsApp
number, the hello@ address, the Privacy and Terms links, and the
booking form, which closes with a "Request received" toast and sends
nothing anywhere yet. Also unconfirmed copy: humidity, two years of
history, a 20-minute grace period.

## 2026-10-03 — A retired sensor can be taken off the Reports page

Reports is the one customer screen that lists retired sensors, so a
record from before a sensor was replaced can still be produced. Asked
for: a bin on those rows so the customer can clear them. Built as hide,
not delete: `sensors.hidden_at` (`20261003_sensor_hidden.sql`), set by
the customer through `POST /api/sensors/[id]/hide`, drops the sensor
from the Reports picker and nowhere else. The row and every reading
stay, the admin site still sees everything, and a check in the database
keeps the switch to retired sensors, so a live one can never be hidden
and a report never silently shortened. The customer's one update grant
on sensors widens from `name` to `name, hidden_at`; the row rule is
unchanged, so an owner login cannot hide a member's sensor, and the
picker shows no bin to one. By decision, the confirmation tells the
customer there is no undo, and there is none on their side; the office
can clear `hidden_at` by hand if it ever must.

## 2026-10-02 — Test accounts: rehearsal money counts nowhere

The office's own Home account has an issued invoice and a payment from
rehearsing billing, and they were adding to the Billing page's totals.
Decided: a flag rather than a clean-up, so the account keeps its history
and can rehearse again. `customers.is_test` (`20261002_test_accounts.sql`),
set from a switch on the account status card. A test account keeps every
feature; the Billing page lists it with a Test chip and leaves it out of
the annualised figure, total received, overdue amount and count, the
status counts, Needs Action and upcoming renewals, through the same door
the group accounts already use. The customers list and the customer page
carry the chip too. Device counts and alerts are untouched: the hardware
is real.

## 2026-10-02 — Link gateway and Add sensor pick from the registered, not a typed EUI

The customer page's Link gateway and Add sensor forms no longer take an
EUI. Each offers a dropdown of the devices of its kind registered on the
network server and linked to no one (`lib/network/available.ts`), shown
as network name and EUI. The order of work is now built into the screens: register on
the Devices page, wake the sensor, then pick it here. With nothing
waiting the form says to register one first; with the network server
not answering it says so and offers nothing, since linking already
refuses an unverified EUI.

## 2026-10-02 — Devices page: how complete each sensor's record has been

A column per sensor: readings received live over the last seven days as
a share of the 672 expected at one every 15 minutes, with the number
recovered by backfill beside it, red under 95 percent. It is the state
between fine and offline: a sensor slipping from 100 to 90 is placed
badly, running down, or sharing a room with something new, and it says
so weeks before a customer gets an email. One SQL function
(`20261002_sensor_reading_rates.sql`) counts from the readings already
on record, so nothing is asked of the network server; a sensor
commissioned inside the window is judged from its commissioning, so a
day-old install does not read as 14 percent. By decision: admin site
only, no alert, no email.

## 2026-10-02 — Network names are derived, not typed

Two names per device were inevitable: the one on the network server is
ours, the one in Senso is the customer's to change, and they would have
drifted. So they get different jobs. The network name is now a fixed
office label derived from the EUI, `G-0088` or `S-011e`, the last four
characters, unique in practice and readable off the device label; it
never needs updating when the unit moves. The Senso name says what the
fridge is. The register forms lose their Name field and show the derived
name as the EUI is typed. The three existing devices are renamed by hand
in ChirpStack to match.

## 2026-10-02 — Devices page: register and remove on the network server

The front half from 26 September now sends. Through ChirpStack's REST
API (the route and key set up for backfill, plus three ids naming the
one tenant, application and profile):

- **Register a gateway** creates it under the tenant.
- **Register a sensor** creates the device, sets its AppKey (as the
  LoRaWAN 1.0 network key, which is what ChirpStack's own screen does),
  and queues the 15-minute interval command for its first uplink. If the
  key cannot be set the device is deleted again, so nothing half-made is
  left. The key passes through our server once and is kept only there.
- **The table** lists everything the network server knows, with when it
  was last heard and the customer and branch it is linked to in our
  records, unlinked first. Each sensor row can resend the interval.
- **Remove** deletes a device from the network server, only while no
  customer has it; a linked one says so and points at the customer page.
  Unlinking on the customer page never deletes here, so a sensor coming
  back from one customer can go to another without its key retyped.
- **Linking** on the customer page now checks the network server knows
  the EUI first and refuses one it does not, so a typo can never make a
  sensor that "never comes online". Unconfigured: the check is skipped
  as before; unreachable: the link is refused, since an unverified link
  is the mistake this exists to prevent.

A network server that gives no usable answer is a 502 with one fixed
sentence; a refusal the office can act on (already registered, not
found, still linked) is a 409 in words. Checked locally against
stand-ins: the two forms, each refusal, the removal rules, the interval
bytes, and the linking check both ways.

## 2026-10-02 — Backfill: a gap in the record is filled from the sensor's memory

Sensor 2 missed a run of readings on 1 October with a strong, clean
signal and the other sensor fine. The readings were never lost: an
LHT65N keeps everything it takes. Asked by hand for the gap (downlink
`31` + start + end + `05` on port 1), it returned all seven in one frame,
on fPort 2, not the 3 our notes assumed, with the probe temperature,
humidity and the time it took each. ChirpStack's decoder renders that as
a `DATALOG` string; ingest reads the raw bytes instead, since the string
formats the time in the server's zone and names nothing
(UPLINK-FORMAT.md §4 has the layout; `lib/ingest/datalog.check.ts`
checks the parser against the captured frame).

**What ingest does now.** A frame whose status byte carries the poll bit
is an answer from memory: its readings are filed with the sensor's own
times and `backfilled = true` (`20261002_reading_backfill.sql`). A live
reading that arrives more than twenty minutes after the previous one
reveals a gap; ingest then queues the poll for that gap through
ChirpStack's REST API (`lib/chirpstack.ts`, two new environment
variables), and the answer comes back through the first path. Both are
best effort around the live reading, which is stored first and
regardless. Alerts are untouched: the readings trigger already ignores
anything older than the sensor's latest, so a recovered reading can
neither open nor close one.

**Decided today.** Stored readings up to 48 hours old are accepted (two
days covers a weekend). The customer sees recovered readings as ordinary
readings; the admin sensor page shows a count of them for the last week,
because a sensor that keeps needing recovery has a radio problem worth a
visit.

**The sensor's clock is its own.** Sensor 2 stamps its stored readings
about six minutes ahead of when they are received, so a recovered
reading is matched to the record by proximity (ten minutes), not
equality, and the poll window is widened ten minutes each side. Checked
locally against stand-ins: the captured frame files six readings and
drops the one that duplicates a live reading; a live reading an hour
after the previous one queues `31 <start> <end> 05` with the right
times; one fifteen minutes after queues nothing. The drift itself is a
network-server check, noted in the README.

**To switch on**, on the VPS and in Vercel: route `/api/` to the REST
container in Caddy, create an API key, set `CHIRPSTACK_API_URL` and
`CHIRPSTACK_API_TOKEN`; and run the migration. Until then every live
reading is stored exactly as before and a datalog frame is filed if one
arrives.

## 2026-09-26 — Devices page: the register forms, without the send

Decided today: new hardware will be registered on the network server
from the admin site instead of the ChirpStack screen, under one tenant
and one application (network-server/README.md §8). This is the front
half only, by request; the send is not built.

The Devices page, a placeholder until now, has two cards. **Register a
gateway**: EUI and name. **Register a sensor**: DevEUI, AppKey and name;
the device profile and the 15-minute interval are stated in the card,
not chosen, since every sensor is the same. The identifier checks are
the ones the customer-page forms already use, plus a new AppKey check
(32 hex characters) beside the DevEUI one in `lib/deveui.ts`. A valid
form currently ends at "Network registration is not connected yet.
Nothing was sent." The AppKey is typed here, will go to the network
server once, and is never stored on our side.

Next, when wanted: one API token from ChirpStack in an environment
variable, a small file with the four calls (create gateway, create
device, set its key, queue the interval downlink), and the two forms
posting to a route that makes them.

## 2026-09-26 — Dependencies pinned

Every package the apps take from the registry was listed as "any
version" (`*`) or "any newer minor" (`^`). The lock file kept deploys
stable, but a regenerated lock or a plain install would have pulled
whatever was newest that day. Each entry now names the exact version
installed and running on the live sites, in the root, both apps and
`packages/ui`. The workspace packages (`@senso/*`) keep `*`, since they
are local, not from the registry. Nothing installed changed: the lock
file diff is only the version strings, and both apps build as before.
From now on a version moves only when someone bumps it, builds, tests
and deploys.

`npm audit` on the pinned set reports three advisories, all inside Next
16.2.11 and the two libraries it bundles (postcss, sharp): fixed in Next
16.3.6. One is Windows-only (Vercel is Linux); one is in the image
optimiser when fed AVIF files, which the sites never expose to outside
input. Raised for a decision rather than upgraded in passing, since a
Next version change deserves its own build and test round.

## 2026-09-26 — The older admin routes join the shared helpers

Second fix from the security review. Eight admin handlers predated the
billing helpers and each did its own thing: its own admin check, a body
read that threw on malformed JSON, no type checks (a number where a name
was expected was a 500), and in seven places the database's or the auth
service's own error text sent to the browser, constraint names and all.
Now every admin route runs the same way: `requireAdmin`, `readJson`, the
validators in `lib/billing/validate.ts`, and `failureResponse`, which
answers bad input with a 400 in words, a database rule with a 409, and
anything else with a logged generic 500. Ids in the URL are checked as
UUIDs before they reach a query. Account creation gained the server-side
rules it never had: name, email, password length and the group flag.

Two rules that lived in several copies now live once. Email and password
length: `EMAIL_RE` and `PASSWORD_MIN_LENGTH` in the admin app, used by the
forms and the routes alike. Temperature limits: a new `packages/thresholds`
holds the bounds and `validateThresholds`, used by the customer sensor
route, the admin sensor route (which used to accept `Number('abc')`), and
ingest's sanity bounds.

Checked against a stand-in for Supabase with twenty-one calls: signed out,
malformed JSON, each missing or wrong field, each unknown id. Every answer
is the intended status with a plain reason and nothing from the database.

Flagged, not touched: the customer app's `/api/account` and
`/api/branches/[id]` still read their body unguarded, so malformed JSON
is a 500 there; and `EmailRecipientsEditor` keeps its own email test
rather than `@senso/recipients`.

## 2026-09-26 — Sign in stuck on "Signing in…" from an error page

Reported right after the fix below: a non-admin signing in on the admin
site was left on "Signing in…" with no message. Reproduced locally
against a stand-in for Supabase, with the real headers, and the headers
were not the cause. The form sent the browser to the dashboard as a
client-side route change; the server bounced it back to `/login?error=
not_admin`; and the form only reads that reason when the URL changes.
The second attempt starts on that very URL, so the bounce changes
nothing, the reason is never read, and the button never resets. The
first attempt from a plain `/login` always worked, which is why it
had not shown up before. The customer site's form had the same shape,
and a suspended customer trying again from the locked page would have
frozen the same way.

Both forms now do a full page load of the dashboard after a successful
sign in. The server's answer, whatever it is, arrives as a fresh page
that reads its reason on mount. Checked locally from the error URL and
from the plain one: both end on the login page with the message and
the button reset. Left as it was: the `set-state-in-effect` lint note
on both forms, older than this change.

## 2026-09-26 — The headers' first casualty: pages built ahead of time

The admin login page came up with a title and no form within an hour of
the headers going live; the customer site's root redirect would have hung
the same way. The policy refuses any script without this request's
nonce, and Next stamps the nonce in only while rendering the page for a
request. Both login-side pages were prerendered at build time, when there
is no request and so no nonce, and the browser then refused every script
on them; the form and the redirect are drawn by the browser, so nothing
appeared. Every other page already rendered per request (cookies,
search params) and was fine.

The fix is one line in each app's root layout: every page renders per
request, never at build time. The build now lists only the two icon
files as static. Checked by serving the admin build and reading `/login`:
sixteen script tags, all carrying the header's nonce, none without.

## 2026-09-26 — Security headers, and two input fixes from the review

**Headers.** A new `packages/security` holds them once for both sites.
The fixed ones (HSTS for two years, X-Frame-Options DENY, nosniff,
Referrer-Policy, Permissions-Policy) go on every response from
`next.config.ts`. The Content-Security-Policy is built per request in
each `proxy.ts` with a nonce, the way the Next guide does it: scripts
must carry this request's nonce or be loaded by one that does, so an
injected script is refused; styles allow inline attributes (tiles set an
animation delay, the billing bar sets widths); connections go to the site
and to Supabase; a generated PDF may open in a frame as a data: URL;
nothing may frame the site. To let a page load something new from
outside, add the origin to the matching line in `packages/security` and
nothing else. A missing one shows at once as that thing not loading.

**Thresholds** (`/api/sensors/[id]`): both limits must be real numbers
within the sensor's range and min below max, checked before anything is
written, so a bad request can no longer rename the sensor and then be
refused. `Number('abc')` used to pass the comparison and be stored as no
limit. The rules live in `lib/thresholds.ts` beside the other threshold
logic; a malformed body is a 400, not a 500.

**CSV export**: every cell goes through `lib/csv.ts`, which doubles
quotes and puts an apostrophe before anything a spreadsheet would read as
a formula. A sensor named `=HYPERLINK(...)` opens as text.

## 2026-09-26 — Security review, and the first fix: what a customer may write

Two read-only audits of both apps (admin and customer plus infra). Clean:
route protection, data scoping, secrets and history, XSS, the service
key. Open: no rate limiting, no security headers, no CSRF check, raw
database errors from the older admin routes, and one critical item in the
database itself. Also confirmed against the live project that none of
the server-only functions (invoicing, alert claiming) is callable by a
customer or a visitor.

**The critical item.** The hand-written rule on `customers` let a
customer update any column of their own row, `status` included, so a
suspended customer could sign in and, in the moment before the app signed
them out, set themselves back to active from a browser console. The same
shape on `alert_configs` let any value into any column, skipping the
app's checks.

**`20261001_customer_write_scope.sql`** adds column grants: on
`customers`, only contact_name, phone, alert_recipients and timezone (what
Settings offers); on `alert_configs`, insert of sensor_id, type,
threshold and update of threshold. Every write rule is re-created `TO
authenticated`, and the wide, `TO public` `customers_update_own_sensors`
rule, which the column-scoped rename rule had been OR'd with, is dropped.
The app already wrote only these columns, so nothing changes on screen.
The groups suite grows to 47 cases: a customer can change their contact
details, add and change thresholds and rename a sensor, and nothing else;
the owner login cannot change a member's details; no write rule is open
to anyone.

Next from the review: security headers on both apps, the threshold and
CSV input fixes, rate limiting, the older admin routes onto the shared
validators, and the VPS port check.

## 2026-09-26 — Suspend and reactivate from the customer page too

An **Account status** card under Account info on the admin customer page:
the status badge, "suspended since" or "they can sign in", a link to the
billing page, and the Suspend / Reactivate button. The confirmation step
with its reason moved out of the billing header into `SuspensionPanel`,
which both pages use, so the words and the call are one. Same route,
same change-log entry either way.

## 2026-09-26 — Billing step 5: suspension locks the customer app

Until now Suspend was a label on admin. Now it is a consequence.

**The lock.** The customer app's layout reads the account's status before
any page renders. A suspended account is signed out on the spot and sent
to the login page, which shows a light-red notice: the account is locked,
contact the Senso team, with Senso's phone and email. Someone already
signed in is thrown out on their next page load, and the dashboard
refreshes itself, so within a minute. Signing in again passes the
password step and is bounced straight back to the notice. Reactivate on
admin lets the next sign-in through. (First built as an in-app lock
screen over a blurred stand-in; replaced the same day by the sign-out,
which is simpler and leaves nothing of the app on screen.)

**Server side.** The four routes the app writes through go through
`requireActiveCustomer()`, which answers 403 for a suspended account, so
a saved request cannot change thresholds or recipients while locked.

**What continues.** Readings are recorded and alert emails go out as
before. Stopping ingest would put a hole in a compliance record that
cannot be refilled; stopping alerts would mean withholding a safety
warning over an invoice. The app is the lever, not the record.

**Groups.** A suspended member is withheld from its owner too:
`loadScope()` leaves it out of the accounts it loads, and the dashboard
shows its name with an "Account suspended" badge over blurred, empty tiles
(`SuspendedSite`). Its sensors, alerts and reports do not exist to the
owner until it is reactivated. A suspended group login is locked like any
account.

**Contact details.** `20260929_support_contact.sql`: a definer function
returning `billing_settings.phone` and `billing_email`, and nothing else
from that table; `20260930_support_contact_anon.sql` grants it to `anon`
too, since the notice is shown after the session has ended.

Also: the logout logic moved from the shell into `hooks/useLogout.ts`;
the dashboard skeleton moved into a component so the suspended-member
tiles can use it.

## 2026-09-25 — The customer pages stop reading the clock in render

The dashboard and settings pages now load through `lib/dashboard/load.ts`
and `lib/settings/load.ts`, which take the clock once and return it, the
shape the admin customer page and the billing loaders already have; the
pages are thin and pure. The report client pins its clock to the instant
Generate is pressed (`generatedAt`), so the period label and the
"generated" stamp can no longer drift from the data that was fetched as
the page re-renders, which they could before. The React compiler's
purity rule is satisfied on all three. Still flagged, untouched: the
`setState` in an effect in `TemperatureChart`.

## 2026-09-25 — Two security items from TODO.md

- `PATCH /api/customers/[id]` now validates `alertRecipients` through
  `@senso/recipients` and stores the normalised list. Before, one non-string
  entry entered by admin would throw inside the alert run and leave every
  alert in that batch unsent until its lease expired.
- `20260928_pin_owns_sensor_search_path.sql` recreates
  `customer_owns_sensor()` with `search_path = public`, body unchanged. A
  SECURITY DEFINER function without a pinned path can be pointed at a
  look-alike table. The groups suite asserts the pin (33 cases).

## 2026-09-25 — Groups, phase 3: the owner's view

One word, **site**, does the work. `lib/scope.ts` gives every page a
`ViewScope`: the accounts this login reads (itself, or its members),
whether it is read-only, and the sites to group by (branches for an
ordinary login, member accounts for a group), keyed by the matching
gateway column. The branch helpers and `BranchFilter` now take any
site-shaped list, so the dashboard, alerts list and report picker built
for branches serve an owner login unchanged in shape.

For a group login:
- **Dashboard**: every member's sensors under a heading per account, an
  "All accounts" filter, no Add device button. The summary bar counts what
  is shown.
- **Sensor page**: readable; the account name under the title; the
  Settings card says "Changed in this account's own login" where Edit was.
  Recipients shown are the member's effective list.
- **Alerts**: an Account column; the detail page readable; the comment
  card read-only, with a line saying the account's own login can add one.
- **Reports**: the site choice reads Account / All accounts; each sensor's
  section names its member account and prints the member's first branch
  address, the way a branch report names its branch.
- **Settings**: account info, timezone and password only.

Reads are gated by the database (phase 1); `canView()` turns a row RLS
withheld into a plain 404. Writes are refused by the database for a
group whatever the page shows; hiding the controls is courtesy, not
security. A member's own login is unchanged.

Built against the branch UI as redesigned in the other session the same
day (dropdown filter, headings with counts, all-branches reports); the
owner view inherits all of it.

Groups is complete across its three phases.

## 2026-09-24 — Branches, phase 4: recipients and address per branch

The last piece, and the only one after the schema that touches delivery.

**Recipients.** `branches.alert_recipients` (`20260926_branch_recipients.sql`),
empty by default. The rule is replacement, never union: a branch with a
list is emailed there and nowhere else; a branch without one uses the
account list. So a customer who never touches branches is emailed exactly
as before, head office stays on the account list and hears about every
site, and a branch manager put on their branch hears about their fridges
only. The customer may edit this one column of their own branches
(column grant plus an update policy); admin edits it on the branch form.

**The alert job** groups claimed alerts by branch rather than by customer.
Each group resolves its list from the branch row alone, so recipients can
never depend on what else broke in the same five-minute run, which was
the property the 2026-09 collapse to one list bought and this keeps. Two
branches on the account list still get separate emails, each naming its
site. The subject reads "Fridge 2 at Lusail out of range" and the header
"Customer · Branch", only when the customer has more than one branch.
The ledger row is unchanged (`customer_id`, recipients, outcome).

**Address.** Typed on admin since phase 2, now printed under the customer
and branch name on the report preview and the PDF, whenever the branch
has one, single branch or not.

**Elsewhere.** The customer's Settings recipients card gains a section per
branch under the account list, each saving through `PATCH /api/branches/[id]`
as the signed-in user so RLS decides. The sensor page's "Alert recipients"
shows the list that would actually be used. The recipients validator moved
from the customer app to `packages/recipients` so both apps check with the
same rules (TODO.md wanted this); the admin branch routes use it.

**Tests.** `supabase/tests/branches/` is 26 cases: the column grant, the
update policy as a signed-in customer, and that another customer's row is
untouchable.

Flagged, not touched: `PATCH /api/customers/[id]` still writes the account
list after only an `Array.isArray` check (TODO.md). One line now that the
package exists.

## 2026-09-24 — Branches, phase 3d: Settings, and phase 3 closes

The Sensors and Gateways cards on the customer's Settings page list their
rows under a heading per branch once there is more than one, an empty
branch included ("No sensors at this branch."). `BranchGroups` does the
splitting for both cards; a single unnamed group draws no heading, so a
single-branch customer's page is unchanged. The Gateways description
reads "at each branch" for a multi-branch customer.

Phase 3 is complete: dashboard, sensor page, alerts list and detail,
reports, settings. Everything is gated on `hasBranches()`; no SQL was
needed beyond phase 1. Phase 4 (per-branch alert recipients and the
address on the report header) is the remaining piece and needs a
migration.

Still flagged, not touched: `Date.now()` in the body of the customer
dashboard, settings and reports pages, and `setState` in an effect in
`TemperatureChart`. All predate branches.

---

## 2026-09-19 — Billing: data model and the top-level page

Manual invoicing, as SENSO.md has always said: no gateway, no card. The admin
creates plans, issues invoices, records payments and decides suspensions. One
rule shaped every column: **the system calculates and suggests, it never
blocks.** Every price, date and count is a stored value the admin can overwrite
per customer; the defaults live in `billing_settings` and the arithmetic in the
app, not in constraints.

### Step 1 — `supabase/migrations/20260919_billing.sql` (applied live)

- `billing_settings` (one row: company, bank, tax rate, terms, pricing defaults),
  `subscriptions` (several per customer, tier, sensor and add-on counts, 6 or 12
  month term, stored monthly rate and term total, anniversary dates), `invoices`
  + `invoice_lines`, `invoice_sequences`, `payments`, `billing_notes`,
  `billing_events` (append-only change log). All service-role only, RLS on.
- Invoice states: draft → sent → paid, or → void. Overdue is derived wherever it
  is shown, never stored. A draft is editable and deletable; anything numbered
  is frozen by trigger (void and reissue). `issue_invoice()` assigns
  `BT-YYYY-NNNN` under a row lock, resets per year, and a voided number is never
  reused. `payments` settle an invoice when they cover its total.
- `customers.status` pinned to `active | suspended`; `suspended_at` added.
- `customer_billing_summary` view: one row per customer with status precedence
  (suspended > overdue > active), outstanding, days overdue, suspension
  candidate at the threshold, and whether a renewal inside the notice window
  still needs an invoice.
- 61 fixture cases in `supabase/tests/billing/` prove all of it; two bugs found
  and fixed before commit (cascade-delete of a draft tripped the freeze guard;
  annualised carried repeating decimals).

### Step 2 — `/billing` in the admin app

Summary strip (annualised revenue, outstanding, overdue with customer count,
renewals in the next 30 days with value, count by status), a Needs Action card
(suspension candidates, overdue invoices, renewals with no invoice yet,
onboarding invoices awaiting first payment, sent-not-yet-due), and the customer
table filtered by `?status=`. Everything reads from the view and two direct
queries in `lib/billing/overview.ts`; a failed read throws rather than showing
zero. `/billing/[id]` is the landing point for every row; its blocks come next.

### Step 3 — `/billing/[id]`, the customer billing detail

- **Plan and term** (`SubscriptionsSection`, `SubscriptionCard`,
  `SubscriptionForm`): one card per plan, several per customer. The form shows
  the proposed monthly rate, add-on rate, term total and renewal date next to
  each field; a blank field takes the proposal, anything typed is the admin's
  figure. Every figure that differs from the proposal is logged as an
  `override` event with the optional reason. Editing a plan mid-term returns
  the suggested adjustment (monthly difference × whole months left); a banner
  offers to draft it as an adjustment invoice. Ending a plan is logged.
- **Invoices** (`InvoicesSection`, `NewInvoiceForm`, `InvoiceRow`,
  `InvoiceDraftEditor`): onboarding and renewal drafts propose their lines from
  the plan; adjustment (one-off) starts empty. Drafts: free-text lines with an
  overridable amount, discount as amount or percent with a printed label, due
  date, internal notes; Issue saves then calls `issue_invoice()`. Issued: void
  with a required reason. Draft: discard. Overdue is derived per row.
- **Record payment**: against one open invoice, amount defaulting to what is
  still owed, date, method, reference. **Notes**: dated, append-only.
- **Suspend / Reactivate** (`SuspensionControl`): confirmation that says what
  suspension means, reason required, `status_change` event written.
- **Change log** (`BillingEventsSection`): every event in plain words.
- Routes under `app/api/billing/`, all through `requireAdmin()` in
  `lib/billing/route-helpers.ts`. Input is allowlisted in
  `lib/billing/validate.ts`; a rule the database refuses (frozen invoice, paid
  cannot be voided) comes back as 409 in the migration's own words; anything
  else is a generic 500 with the detail in the server log.
- Arithmetic lives in `lib/billing/pricing.ts`, pure and asserted against the
  price list (Starter 2,700 / 4,950; Standard 4,920 / 9,020; add-on 720 /
  1,320; month-end clamping on renewal dates; whole-months-remaining).

### Step 4 — invoice PDF and email

- `lib/billing/invoice-pdf.ts` builds the PDF on the server with jsPDF (the
  library the customer app already uses for reports; now also a dependency of
  the admin app). Header with company, CR, address, phone, billing email and
  tax registration when set; number, type, issued and due; bill-to; lines;
  subtotal, discount with its label, tax when the rate is non-zero, total,
  paid and balance; payment details printing whichever of IBAN and Fawran is
  filled in. DRAFT, PAID and VOID are stamped diagonally.
- `GET /api/billing/invoices/[id]/pdf` streams it (admin only, never cached).
  `POST /api/billing/invoices/[id]/send` emails it through Resend with the PDF
  attached, recipients defaulting to the customer's account email, reply-to the
  billing email from settings; refuses drafts and voids; records `sent_at` /
  `sent_to` and an `invoice_sent` event only after the provider accepts.
  `lib/email/send.ts` gained optional `replyTo` and `attachments`.
- Every invoice row has a PDF download; issued ones have Send (Resend once
  sent) with an editable recipient list. Settings gained Fawran and the
  payment terms (issue date + N days, default 15) that the draft editor uses.

### Loosening pass (2026-09-22) — a tool, not an enforcer

After walking the flow end to end: the money stays frozen, the words do not.

- **No type gate.** New invoice opens an empty draft at once. Inside it, one
  button per live plan ("Term from plan") proposes the term lines, plus
  Installation, Hardware and Blank line. The type (onboarding on a plan's first
  billed term, renewal after) and the plan are inferred and stored for the
  summary view; neither is shown, and the Type column and PDF row are gone.
- **Issued invoices can be reworded.** Migration `20260922_billing_soft_edits`
  narrows the freeze: line descriptions, due date and discount label may
  change after issue; amounts, totals, number, type and issue date cannot.
  Edit on an issued row opens a light editor for exactly those. 4 new fixture
  cases (65 total).
- **Void reason optional.** Kept if given.
- **Mark paid is one click**: balance, today, bank transfer. "Payment
  details…" opens the panel with amount (part payment when smaller), date,
  method and reference. Payments are listed under the invoice row.
- Internal notes dropped from the draft; the customer notes card covers it.

### Simplification pass (2026-09-23)

- Terms are named Annual / Semi-Annual; a term total is monthly × months
  with no "months charged" discount logic, the discount being the admin's on
  the invoice. The add-on rate field left the plan form (rate from Settings).
- The renewal date fills in from term start and term; the plan card shows
  Monthly with the list figure only when the customer is below it.
- Draft editor: Blank line only; the quick-fill buttons and the type
  inference behind them are gone, and with them the "renewal needs invoice"
  and "awaiting first payment" items.
- `customer_billing_summary` (migration `20260923`) reports balances owed,
  not invoice totals, so a part-paid invoice counts for what is left.
- The summary strip shows Total paid (every payment recorded) in place of
  Outstanding; Outstanding stays per customer.

Still to build: suspension enforcement in the customer app (step 5).

---

## 2026-09-13 — An hour of one sensor's readings lost inside ingest

Sensor 2 was reported offline for an hour while sensor 1, on the same gateway,
was fine. The alert itself was correct: `alert_logs` showed it opening at the
last stored reading (09:12:59 UTC) and closing on the first sweep after the
next one (10:27:58). Five readings out of six in that hour never reached the
database.

### Where they went

`readings` had sensor 1 every fifteen minutes through the hour, so nothing on
the shared path was down. ChirpStack's device dashboard showed sensor 2's
"Received" count flat at four per hour across the whole day, including the
missing hour, and the frame counters either side were consecutive — so the
sensor transmitted, the gateway heard it, and ChirpStack received every frame.
The readings were lost between ChirpStack and the database.

The mechanism was in `/api/ingest`: the sensor lookup discarded its error.

```ts
const { data: sensor } = await admin.from('sensors')…   // error dropped
if (!sensor) return 200 { ignored: 'unknown_device' }
```

When the Vercel → Supabase path dropped the request, `sensor` came back empty,
the route answered ChirpStack with a 200 "unknown device", and ChirpStack —
whose HTTP integration never retries — moved on. The reading was gone with a
log line saying the device was not registered. Same shape as 9 September:
a failed lookup and a true negative arriving as the same value. The 12
September DEVLOG entry swept the sender for it and missed this one.

### Change

- The sensor lookup, the reading upsert and the gateway stamp in ingest go
  through `retry()`. All three are safe to repeat; the two unique indexes on
  `readings` make a re-sent insert a no-op.
- A lookup or insert that still fails after retries answers **503**, not 200,
  and writes a `job_runs` row under `ingest` with the step, the DevEUI and the
  error — the only time ingest writes to the ledger. ChirpStack will still not
  re-send, so the reading is still lost, but it is lost honestly and visibly
  rather than as a fake "unknown device".
- The other twelve discarded-error reads in the API routes were reviewed. All
  are interactive: a dropped read becomes a "not found" to a person who can try
  again, not a wrong row in the record. Two can create a duplicate
  `alert_configs` row on a dropped lookup; noted in TODO, not fixed here.

### Not resolved

Why the Vercel → Supabase path drops requests at all. Every retry that fires
now leaves `retried: n` or a `cause` in `job_runs`, which is the evidence to
take to Supabase or to a region change.

---

## 2026-09-12 — The 9 September failure, seen again, and harmless this time

Overnight the watchdog emailed "platform is late" and "recovered" several
times. `job_runs` for the sender showed why: about four runs in ten between
01:00 and 05:00 UTC failed with `status_unreadable` or `claim_failed` — the
sender on Vercel asked Supabase's API a question and got no usable answer.
That is the same dropped-request failure that on 9 September made the old
sweep think the fleet had gone silent and email a customer four times.

This time nothing reached a customer. Detection runs inside Postgres and never
saw it; the sender held and recorded the failure; the only cost was emails a
few minutes late and a noisy inbox for us. The redesign did what it was for.

### Change

- `lib/retry.ts`: three attempts with a short pause, for calls that are safe
  to repeat. Applied to the sender's status read and claim, to
  `mark_alerts_notified` and `release_alert_claims` (a lost mark would let the
  next run re-claim and re-send the same email), and to the watchdog's status
  read. At the observed drop rate this takes a run's failure chance from ~40 %
  to under 1 %.
- Ledger rows now carry `cause` — the error's code and message — so the next
  `job_runs` query shows *why*, not only *that*. Runs that needed a retry
  record `retried: n`, so the drop rate stays visible after the retries have
  hidden its cost.
- The sender's "late" threshold is now 30 minutes (`SENDER_RUN_STALE_MS`);
  the SQL sweep keeps 15. Delivery crossing a flaky network deserves a wider
  bar than detection that does not.

### Still unknown

What is dropping the requests. Candidates: Supabase's free-tier pooler under
load, or Vercel and Supabase being in distant regions. The `cause` field will
say on the next occurrence.

---

## 2026-09-10 — Alerting v2, phase 4: the database decides

After this, no alert is opened or closed outside PostgreSQL. Phase 3 (a shadow
week) was skipped on purpose: there are no real customers yet, so the live
system is the test bench, and the cases that a shadow week would have caught
were run against a real PostgreSQL 16 before shipping instead.

### `20260910_alerting_v2_cutover.sql`

- **The trigger judges the reading.** `readings_after_insert()` now stamps the
  sensor (as in phase 1), sets `status = 'online'`, and — only if the reading
  was newer than the stamp and the sensor is in service — evaluates every
  *active* `alert_configs` row: breach → `insert … on conflict do nothing`
  against the partial unique index; in range → resolve with `resolved_at`.
  Three things this fixes that the TypeScript version had: a backdated in-range
  reading can no longer resolve an open breach (it never reaches the
  evaluation), `is_active` is honoured (it was ignored), and the reading and
  its verdict commit together or not at all.
- **`platform_is_down()`**: the card's two direct signals, in SQL, same
  thresholds as `constants.ts`.
- **`sweep_offline_sensors()`**: four statements on `sensors` and `alert_logs`.
  Holds while the platform is down. Opens where `last_reading_at` (or
  `commissioned_at` if never heard) is past the 35-minute window, with
  `triggered_at` = the true start of the silence rather than "now − 35 min".
  Closes on a fresh stamp or on leaving service. Also closes a retired or
  uncommissioned sensor's stranded *threshold* alert, which closes the
  2026-09-09 TODO item. Writes its own `job_runs` row and platform stamp.
  Scheduled by pg_cron at `1-59/5`, one minute off the sender.
- **`readings.dedup_id`** with a partial unique index, from ChirpStack's
  `deduplicationId`.

The migration comment in 20260829_alert_notifications.sql said `ON CONFLICT`
cannot infer a partial index. It can, when the `WHERE` clause matches the
index predicate exactly — both the trigger and the sweep rely on it, and the
fixture proves it.

### Application

- `/api/ingest` is a writer: the threshold block and the `status` update are
  gone; it gains the six-hour lower bound on `time` (`MAX_READING_AGE_MS`,
  answered with a 200 `stale_reading` because retrying cannot make it younger)
  and passes `dedup_id`, treating a 23505 as the duplicate it is.
- `/api/cron/alerts` is a sender: `sweepForSilence` and `openAlert` deleted,
  ~170 lines. It reads `platform_status` first and holds while the platform is
  down, so a threshold alert opened seconds before an outage is not the
  customer's first news of it. The `sweep` job name in `job_runs` is now
  written by the SQL function.

### Proven against PostgreSQL 16

`supabase/tests/alerting-v2/` — a fixture of the live schema (from the
`information_schema` dump taken today) and 33 asserting cases: snapshot stamps
and the never-backwards guard; breach open / continue / resolve / backdated
guard; inactive limit ignored; uncommissioned stored-not-alerted; dedup
refused; platform-down hold on stale pulse and on `chirpstack_ok = false`;
sweep opens 36-min-silent and never-heard, not 34-min-silent, not
uncommissioned; closes retired; closes stranded threshold; idempotent; recovery
stamps `resolved_at`. All pass. README in that directory says how to re-run.

### Order of operations on the live project

1. Apply the migration, blocks 1–5. From block 5 the SQL sweep runs beside the
   TypeScript one; both are idempotent through the unique indexes.
2. Deploy. The TypeScript sweep is gone; ingest stops judging. Any reading that
   arrived between the two steps was judged by the trigger *and* by ingest,
   which agree.
3. For two days, this is the shadow week compressed: every open offline alert
   should have a stale stamp behind it, and every stale stamp an alert.
   ```sql
   select s.name, s.last_reading_at, a.id as open_alert
     from sensors s
     left join alert_logs a on a.sensor_id = s.id and a.kind = 'sensor_offline' and not a.is_resolved
    where s.decommissioned_at is null and s.commissioned_at is not null
      and ((s.last_reading_at < now() - interval '35 minutes') <> (a.id is not null));
   ```
   Expect zero rows.

### Deferred, by decision

Phase 5 (delivery triggered from the database; VPS alert crontab removed;
`job_heartbeats` dropped; health check reads `platform_status`) and phase 6
(pages read `last_reading_at`). Decided 2026-09-10: alerting correctness is
finished and both remaining phases are tidy-ups. One residual worth knowing: if
pg_cron stops, the sweep and the watchdog stop together and only the dashboard
card shows it, because the daily health check still reads `job_heartbeats`.
Accepted for now; pointing the health check at `platform_status` is ~30 lines
whenever it is wanted.

### Applied and live, 2026-09-10

All five blocks applied on the live project, each verified. The first manual run
of `sweep_offline_sensors()` closed one stranded threshold alert on a retired
sensor. `sweep-offline` scheduled at `1-59/5`. Merged to main and deployed.

---

## 2026-09-10 — Alerting v2, phases 1 and 2: facts on rows, a pulse, and ledgers

Groundwork for moving alert decisions into the database (design: "Senso
Alerting v2"). Nothing about how alerts are raised changes in this session; the
system gains the columns and records the later phases build on, and the admin
dashboard gains a card that answers "is our own infrastructure alive" before any
other number on the page is trusted.

### Phase 1 — `20260910_sensor_snapshot.sql`

`sensors.last_reading_at`, `last_reading_id`, `last_temperature`, kept by an
after-insert trigger on `readings` in the same transaction as the insert. The
guard `last_reading_at < new.recorded_at` means a late-arriving older reading can
never move a sensor backwards. Backfilled from history; the verification query
returns any sensor whose snapshot disagrees with its readings, and should return
nothing, now and forever. Nothing reads the columns yet — that is phase 4.

### Phase 2 — `20260910_platform_status_and_ledgers.sql` and code

- **`platform_status`**, one row of last-seen stamps: `vps_last_seen_at` and
  `chirpstack_ok` from a new `POST /api/platform/pulse` the VPS calls once a
  minute; `last_uplink_at` from ingest, stamped on *every* authenticated
  ChirpStack event before the fPort filter; `sweep_last_ok_at`,
  `sender_last_ok_at`, `last_customer_email_at` from the alert route.
- **`job_runs`**, appended per job per run — the sweep and the sender are now two
  jobs with two rows, and a throw in one is recorded and does not stop the
  other. This is the durable record the single `job_heartbeats` row could not
  be; that row is still written until the health check moves off it in phase 5.
- **`alert_notifications`**, one row per email attempt to a customer, with the
  recipient list and Resend's id or error. The product can now answer "when
  were you told".
- **VPS watchdog card**, first tile on the admin dashboard. Status pill and the
  six stamps as "N minutes ago". Rules in `lib/platform-status.ts`, exercised
  against representative timestamps before shipping.

### One change from the design page, worth recording

The design proposed marking the platform *down* when the uplink stamp was ten
minutes old. With one sensor reporting every fifteen minutes that would trip on
every healthy cycle. So the uplink stamp is informational: shown, turned amber
past the 35-minute sensor window, but never a "down" signal on its own. Down is
decided by the two direct signals from the box itself — the pulse stopping, or
the pulse saying ChirpStack is not answering. The pulse crontab runs a local
health request against ChirpStack in the same line, so "box up, service down"
is visible without inferring it from the fleet.

### Phase 2b — `20260910_platform_watchdog.sql` and the ops email

The card can now speak. Every five minutes `pg_cron` inside Supabase calls
`POST /api/platform/watchdog` through `pg_net`, authenticating with the
`CRON_SECRET` held in Supabase Vault. The endpoint runs the same
`assessPlatform` the card runs, compares the level with `platform_status.ops_level`
(what it last reported), and on a change sends one email to `OPS_ALERT_EMAIL`:
"Senso platform is DOWN", "is late", or "has recovered", with the reason and
every stamp. Same level, no email. A provider failure leaves the level
unrecorded so the transition is retried five minutes later rather than lost.
Every run is a `job_runs` row under `watchdog`.

It runs from the database rather than the VPS because the VPS dying is the
first thing it exists to report. Customers are not in the path at all: the
email has no customer, no sensor, and one fixed address.

`formatCheck` moved into `lib/platform-status.ts` so the card and the email
render a row identically; `plainTextEmailHtml` is shared with the daily health
check, which previously inlined the same escaping.

### Deployed and verified 2026-09-10

Phases 1, 2 and 2b migrations applied by hand, block by block, all verifications
as expected. Merged to main. The pulse crontab is installed on the VPS; the
card went from "The VPS has never pulsed" to Healthy within two minutes, with
the sweep and sender stamps landing on the alert job's next run.

### Not done here

Phase 3 onwards. The VPS alert crontab is unchanged; the pulse line sits beside
it. The daily health check still reads `job_heartbeats` and does not yet know
about the watchdog job — a stopped `pg_cron` is the one silence nothing reports
until phase 5 points the health check at `platform_status` and `job_runs`.

---

## 2026-09-10 — False offline alerts: inferring silence from a failed query

Four emails over ten hours saying `sensor 1 has stopped reporting`, while the
sensor was reporting **every fifteen minutes to within 50 milliseconds**, without
missing one.

### Reading it from the timestamps

Each email's "Since" was exactly 35 minutes before the email itself — 21:55/22:30,
00:25/01:00, 03:25/04:00. That timestamp is stamped when an alert is *created*,
so if these had been reminders on one alert it would have been frozen at the
original value. It moved, so each was a **new** alert — which means the previous
one had resolved, which means readings were arriving.

The initial theory was that the sensor was reporting every three hours, matching
the gaps between emails. The readings said otherwise: a flat 14:59.8 between every
pair, for ten hours. So the sensor was never the problem.

### The cause

```js
const { data: fresh } = await admin.from('readings')…   // error discarded
const reportingRecently = new Set((fresh ?? []).map(…));
```

Staleness is inferred from **absence**: a sensor is silent because no row came
back for it. So a failed query is indistinguishable from a fleet that has gone
completely quiet — and with the error dropped, `data` is null, the set is empty,
and *every commissioned sensor* is raised offline at once. The next run succeeds
and they all resolve. Hours later it happens again.

The comment sitting above that line had the risk backwards. It warned about
failing open — "a sweep that finds nothing stale looks exactly like a healthy
fleet" — when the actual failure is the opposite and worse.

### The fix, and the principle

When freshness cannot be established, **raise nothing**. A missed detection is
recoverable: the next run is five minutes later. A false alarm across the whole
fleet is not — it is how people learn to ignore the emails, and then a real
fridge failure goes unread. Same treatment for the sensors query above it.

Both now log loudly and return a `sweepSkipped` reason, which lands in
`job_heartbeats.detail` — so the next occurrence is visible rather than silent,
and the underlying cause (a transient failure against Supabase) can be seen
rather than guessed at.

The other three discarded errors in this route were checked and left: each fails
in the safe direction, delaying an email rather than sending a wrong one.

**The general shape, worth remembering:** anywhere a conclusion is drawn from
*not finding* something, a failed lookup and a true negative are the same value.
Those are the places the error has to be checked.

---

## 2026-09-08 — Getting to MVP: a watchdog, and the phone

Preparing to put three sensors and a gateway into a real restaurant. The work
divided into "things that would have stopped the install" and "things that would
have hurt later".

### Watching the thing that watches the fridges

The alert sender runs every five minutes from a crontab on the ChirpStack VPS,
and **nothing checked it**. If the VPS rebooted badly, the crontab was wiped, or
`CRON_SECRET` drifted, breaches were still recorded but no email went out and
nothing anywhere said so. You would find out by opening a fridge.

`job_heartbeats` plus `/api/cron/health`: the sender stamps a row on every
completed run, and a daily Vercel cron reads that stamp and emails
`OPS_ALERT_EMAIL` when it is more than 30 minutes old.

- **The checker runs on Vercel, not the VPS.** A watchdog on the machine it is
  watching tells you nothing when that machine is what died.
- **The stamp is written last, and only on the way out**, so it means "a run
  completed", not "a run started". A run that throws leaves it stale — which is
  what makes a broken sender indistinguishable from a stopped one, and that is
  the right answer for both.
- **It is stamped even when there was nothing to do.** An idle sweep is still
  proof of life, and that is the entire signal.
- **A failed stamp logs rather than failing the run.** Turning a monitoring
  problem into an alerting outage would be exactly backwards.
- **Thirty minutes is six missed runs**, so a slow run or a single blip cannot
  trip it.
- **Daily is the Hobby plan's floor** — the same limit that pushed the sender
  onto the VPS in the first place — so detection is up to 24 hours behind. The
  external dead-man's-switch that brings that down to minutes is still open in
  `TODO.md`; this is the backstop that keeps working if that lapses.

Verified against a real PostgreSQL 16, then confirmed live: the stamp appeared
within five minutes of deploy with an age of five seconds.

### The device-swap trap — found by testing, not by reading

Moving the sensor and gateway from the founder's own account to the restaurant's
looked like a two-minute job. It would have failed, and the reason was not the
one expected.

`sensors.hardware_id` and `gateways.mac_address` each had a **plain unique
constraint** (`sensors_hardware_id_key`, `gateways_mac_address_key`). Retiring a
device is a soft delete, so the old row keeps the identifier — meaning
"retire from one customer, register under another" was refused outright with
*already registered*. Standing in a kitchen is a bad place to learn that.

The opposite hazard sat next to it: with **no** constraint, two live rows can
hold the same DevEUI, and `/api/ingest` looks a sensor up among live rows with
`maybeSingle()`. Two rows make that call error, the code reads the error as "no
sensor", and the reading is **silently dropped** while the log says
`unregistered or retired DevEUI` — which is not what happened.

`20260907_one_live_row_per_device.sql` replaces both with partial unique indexes
scoped to `decommissioned_at is null`: registration is blocked only while another
*live* row holds the identifier. The migration drops whichever plain form is
present first, handling both a bare index and one owned by a constraint — an
index created by `add constraint` cannot be dropped directly, which the first
version of the migration got wrong and a real-PostgreSQL test caught.

Block 1 is read-only and reports what exists plus any duplicates, because the
index cannot be created over them.

### Phones

Both sites are used on a phone during an install, and both had layout bugs that
only appear there. Diagnosed by measuring in Chromium at 390px and 360px rather
than by eye.

- **Reports slid sideways.** The four time-range buttons total 427px in a 390px
  screen with no wrapping. `flex-wrap`, and the 53px of drift goes to zero.
  Two suspects were cleared by the same measurement: the readings table already
  scrolls inside its own container, and `w-fit` on the sensor picker caps at the
  available width rather than growing to its content.
- **The Link Gateway button could not be tapped.** Its row came to 465px, so the
  button's right edge landed at 502px — 112px past the screen. Stacks below `sm`
  now. This is the form used standing in a kitchen, so it was the worst one to
  have.
- **The admin dashboard was cut off**, because adding the "Sites dark" tile had
  made the stat row `grid-cols-4`. Two columns below `sm`. Separators moved from
  `divide-x` to a 1px gap over a tinted background: `divide-x` draws a left
  border on every item after the first, which is right in one row and wrong the
  moment the grid wraps.

### Telling the two sites apart

Both apps shipped the same wordmark, so `admin.sensoqa.com` and
`app.sensoqa.com` looked identical at the top — easy to act on the wrong one,
and admin is where the destructive actions live. Admin now serves its own
lockup with an ADMIN badge, supplied as artwork.

Built first from markup, then replaced with the real file. The reasoning for
markup was that the wordmark is outlined paths, so a `<text>` node inside it
could not use the brand font — an SVG referenced by `<img>` cannot reach
external fonts. That argument did not survive the artwork actually arriving: at
1151×126 against a 28px display height it is a ~4.5× asset, sharp on a 3× screen,
and 13KB. `Logo` takes a `src` now, so the apps differ by which file they point
at rather than by assembled parts.

The header's right-hand "Admin" label went with it — the wider lockup squeezed it
to "Ad…", and it was saying what the logo now says.

**Known trade:** the black is baked into the PNG, so it will not invert if dark
mode is ever switched on. Light-only today; worth remembering on that day.

### Also

- The customer "Add Device" page said *"Sensor and gateway setup coming soon"*,
  implying self-service was on its way. It is not — a sensor has to be
  registered on the network and physically mounted — so it now points at us.
- The admin dashboard's Customers card carried its own heading directly above a
  table whose first column is "Customer". The heading moved onto the page.

### Left open, deliberately

- **No backups.** Supabase's free tier has none — no daily, no point-in-time.
  For a product whose entire value is the record, this is the largest remaining
  risk and the only unrecoverable one. Pro is $25/month.
- **The fast half of the watchdog**, i.e. the external dead-man's-switch.
- **Gateway commissioning**, closed as not-an-issue: the half that mattered went
  away when customers stopped being emailed about gateways.

---

## 2026-09-02 — Stop alerting customers about gateways; show offline sensors in the app

Three changes to the same problem: the customer was being told about the wrong
things, and not shown the right ones.

### Gateway alerts are gone

`gateways.last_seen_at` is stamped by `/api/ingest` on every reading, so
"gateway offline" was never an independent health signal — it meant *no readings
from this site in 35 minutes*, which is exactly what the sensor sweep already
measures. The same fact arrived twice by two routes, and with one sensor per
gateway it was literally the same event fired twice.

It also put our infrastructure into the customer's inbox. They bought fridge
monitoring; "Gateway1 is offline" is a Senso problem in Senso's vocabulary.

**The rollup it provided turned out to be unnecessary.** It existed so a dead
gateway did not send ten emails — but the sender already groups one email per
customer listing everything open. A dark site now sends one email naming each
silent sensor, which is more useful than one naming a box the customer never
sees. So the suppression logic went too, and `sweepForSilence()` is now just
"which sensors have gone quiet".

`alert_kind` keeps its `gateway_offline` value: past rows are history and
protected by `RESTRICT` like every other history row. Nothing raises it.
`20260902_retire_gateway_alerts.sql` closes the ones already open — they used to
be resolved by the same loop that raised them, so without it they would have sat
as "Active" forever and held a partial-unique-index slot against a gateway that
can never alert again.

### A dark site now shows on admin

Not deleted, moved. The dashboard gains a **Sites dark** tile, and an offline
gateway in the customer table went from the grey `offline` tone to the alert
tone — a dead site and a retired one were rendering the same shade.

Deliberately not emailing ourselves either: that belongs with the standing
"nothing watches the VPS" item, as one ops-alerting mechanism rather than two.

### Offline sensors are visible to customers at last

The find that reframed this whole change: the Alerts page filters on
`alert_config_id`, and **both** offline kinds have that as null. So a customer
could receive an email saying a sensor had stopped reporting, open the app to
look into it, and find nothing — the alert existed only in their inbox.

- The list now runs two queries, because the kinds reach a sensor by different
  columns, and merges them with a **Type** column: *Out of range* / *No
  readings*.
- `/alerts/[id]` branches on kind. An offline alert resolves its sensor through
  `sensor_id` instead of the config, and shows **the last readings before the
  gap** rather than a chart of nothing — the shape a fridge was in just before
  its sensor went quiet is the first thing anyone asks.
- Both kinds carry the Comments section. An offline incident is exactly what a
  supervisor wants to annotate: *battery replaced*.

Reports are untouched. The Comment column maps a reading to an alert by which
bound it broke, and an offline alert has no bound and no breaching readings, so
its note correctly never appears — there is nothing to annotate.

### Still open

Both of the pinned alerting bugs survive this and now bite `sensor_offline`
alone, which after this change is the only kind with no `alert_config_id`:

- **Recipients depend on batch composition.** Per-sensor recipients are merged in
  only for alerts that have a config, so an offline alert gets account-level
  recipients — unless some other alert for the same customer happens to be
  claimed in the same five-minute run. A customer with per-sensor recipients and
  an empty account list may be emailed by nobody, and the code counts that as
  sent.
- **The reminder schedule compresses.** `triggered_at` is back-dated to when
  contact was lost and is also the schedule anchor, so the "+30 min" reminder is
  already due when the alert is created. The second email arrives about five
  minutes after the first.

---

## 2026-09-02 — Comments: letting a supervisor explain an incident

A report showing 18 °C for two hours is a failing fridge. The same report
annotated *"cleaning the fridge, doors open"* is a well-run kitchen. There was
nowhere to say which, so every excursion read as the first kind.

`alert_comments` holds one note per alert, written on the alert page and
repeated against every out-of-range reading of that incident in a report.

### Decisions worth knowing

- **This is the safe half of the service-window idea**, and probably replaces
  it. A comment explains a breach; it does not suppress the alert or exclude a
  reading. Nothing here can hide anything — the readings, the breach and the
  alert all stand exactly as recorded.
- **No revision history.** Considered and dropped: auditors here trust the
  restaurant, and the machinery was not worth it. `updated_at` still moves, so
  the page can show "edited", but previous text is not kept.
- **Reports are generated live, never stored.** So a PDF printed before a
  comment was written keeps what it had, and regenerating picks up the current
  text. That is already how the Range column behaves — there is no snapshot to
  go stale.
- **One note per alert**, enforced by a unique constraint on `alert_log_id`. It
  makes "add" and "edit" one upsert instead of a race between two supervisors
  both adding a first comment.
- **Which alert a reading belongs to is derived, not stored.** `alert_logs`
  records when an alert opened but not when it closed. It does not need to: an
  episode is a contiguous run of breaching readings after a trigger, so a
  breaching reading takes the most recent note *of the same bound* at or before
  it. Two consecutive episodes resolve correctly because the second trigger is
  nearer, and in-range readings match nothing — there is no incident to explain.
- **`author_id` defaults to `auth.uid()`** rather than being sent by the client,
  and the column grants let a customer write only `alert_log_id` and `body`.
  Without that, a client could attribute a note to another user or back-date
  `updated_at` so an edit did not show as one.
- **No delete policy.** A note explaining an incident is part of that incident's
  record; removing it would leave the breach standing with its explanation gone.
  Editing to correct a mistake is enough.
- **A failed comment load does not block the report.** Readings, limits and
  verdicts must be right or the report must not exist — that refusal already
  exists. A missing note only costs context, and refusing to produce a
  compliance record because an explanatory comment would not load gets the
  priority backwards.

### Comments are not in the CSV

Deliberate. The CSV is a data extract for filtering and pivoting, and repeating
a sentence of free text across every row of a 118-reading episode makes it worse
at that job. It is also the one place customer-typed text could carry a
spreadsheet formula — `TODO.md` still carries the unfixed CSV escaping item, and
keeping comments out means this change does not make it any more exploitable.

The PDF is the compliance document and carries them, capped at two lines per row
with the full text on the alert page.

### Verified

Against a real PostgreSQL 16: a supervisor can add and edit a note; a second
note on the same alert is rejected; an empty one and one over 500 characters are
rejected; forging `author_id` on insert, back-dating `updated_at` to hide an
edit, reassigning authorship, and deleting the note are all **refused at the
database**. `created_at` does not move on an edit.

Plus 20 cases on the mapping: the trigger boundary, a reading before the
trigger, in-range readings, two consecutive episodes, min and max notes not
crossing over, an alert with no note not falling back to an older one, and
unparseable timestamps yielding nothing rather than a wrong answer.

One thing found while writing the tests: a policy's `exists (…)` subquery is
evaluated as the **caller**, so it needs the caller's own SELECT grants on
`alert_logs` and `alert_configs`. Production has them (customers read the alerts
page); a fixture without them fails in a way that looks like a broken policy.

### The bug the tests missed

Every comment save failed in production with "Could not save the comment."

`supabase.upsert()` compiles to `on conflict do update set alert_log_id = …,
body = …`, and PostgreSQL checks UPDATE privilege on **every column named in
that clause** whether or not the conflict path is taken. The grants give this
role UPDATE on `body` alone — deliberately, so a client cannot move a note onto
a different incident — so the statement was refused even when inserting a first
comment, on a table with no rows in it.

The tests exercised INSERT and UPDATE separately and both passed. Neither is the
statement the app sends. **Testing the policies is not the same as testing the
query**, and the gap between them is exactly where a column-scoped grant will
bite: the privilege model and the client library disagree about what one write
is.

Now a read followed by an insert or an update. One extra round trip, column
scope intact. The unique constraint still settles two supervisors racing to add
a first note — the loser gets a 23505 and retries as an edit.

---

## 2026-09-02 — Sensors are not in the record until someone says they are installed

### The problem

A sensor is registered in the admin app during office prep, then powered on for
the bench test — and from that moment its readings were attributed to the
customer exactly as if it were already in their fridge. It is sitting on a desk
in Doha reading 25 °C. Those readings reached their dashboard, alerted them, and
landed in their compliance report as a documented excursion that never happened.

An inspector reading that report sees a two-hour failure. The customer cannot
disprove it. And it is entirely our doing — the wrong data got there because of
how *we* commission hardware, not because of anything they did.

`ONBOARDING.md` step 7 has always said "mark the sensor active". That step had
never been built.

### The fix

`sensors.commissioned_at`, the mirror of `decommissioned_at` at the other end of
a sensor's life. Null means not in service. Readings are still stored — the bench
test depends on watching one arrive — but they raise no alerts and appear in no
report until a technician marks the sensor installed.

- `apps/customer/lib/commissioning.ts` — `inServiceReadings()` and
  `commissionedNote()`, the two rules that decide what counts.
- `POST .../sensors/[sensorId]/commission` — admin-only, both directions.
- `CommissioningPanel.tsx` — kept out of `SensorSettingsClient`, which is already
  over the 150-line guidance and edits how a sensor *behaves*; this changes what
  its history *means* and should not sit behind the same Save button as a rename.

### Decisions worth knowing

- **Backfill sets `commissioned_at = created_at` for every existing sensor**,
  retired ones included, so the migration changes no existing report by a single
  row. A migration that retroactively removed readings from a compliance record
  would be the exact failure this feature exists to prevent.
- **The default is out of service, and that fails in the right direction.** If a
  technician forgets to commission, the customer sees *no data* — loud, obvious,
  someone rings within the day. The old behaviour failed the other way: wrong
  data that looks entirely fine until an inspector reads it. Silent-wrong is far
  more dangerous than visibly-missing.
- **Uncommissioned sensors stay visible on the customer dashboard**, badged
  `Not in service`. Onboarding step 5 has the technician confirm a reading
  arrives while logged in as the customer, so hiding them would break the bench
  test.
- **Reports say what they excluded.** A sensor put into service mid-period prints
  *"Sensor put into service … — readings before this were taken before
  installation and are excluded"* on screen, in the PDF and in the CSV. A
  silently short report is exactly the kind of gap an inspector is entitled to
  ask about; the answer should already be on the page.
- **A never-commissioned sensor cannot be selected in the report picker at all**
  — it has no service history, only bench readings. It is still *listed*, greyed
  and labelled, because silently omitting a sensor the customer can see on their
  dashboard raises a different question.
- **`not-in-service` outranks `offline`** in `sensorState()`. A sensor still in
  its box is not offline in any sense worth showing as a fault.
- **Commissioning is one-way, and the UI offers no reverse.** It shipped with a
  "Take out of service" button and that was wrong. Two verbs for leaving service
  is one too many: **Unlink** already retires a sensor that really was in service
  and keeps its history in reports tagged "Retired". Un-commissioning means
  something else — *it was never in service, withdraw the record* — which is a
  correction for a mis-commission, not a lifecycle step, and rare enough that it
  does not belong on a button beside a rename.

  Removing it also removed two defects it had: a round trip lost the original
  commissioning date (re-commissioning stamps *now*, and the audit row recorded
  no previous value), and ingest's early return for an out-of-service sensor sits
  above the branch that resolves alerts, so an alert open at that moment would
  have stayed open indefinitely.

  The lifecycle is now **register → commission → retire**. A genuine
  mis-commission is an office-side SQL correction; `sensor_commissioning_events`
  still accepts an `uncommissioned` action, with its reason, so that correction
  can be recorded when it happens.
- **Ingest returns `notInService: true`** rather than pretending nothing
  happened, so a bench sensor's suppressed alerting is visible in the logs.

### The prerequisite that was not optional

`customers_update_own_sensors` is row-scoped but **not** column-scoped — a
customer could already write any column of their own sensor straight from
devtools (a standing item in `TODO.md`). Adding `commissioned_at` to that table
without fixing it would have handed every customer a switch that erases readings
from their own compliance report: set it forward a month and last month is gone.

That would have been strictly worse than shipping nothing, so the migration also
revokes table-wide UPDATE from `anon`/`authenticated` and grants only
`UPDATE (name)` — the one column the rename feature needs.

### Verification

Applied to a real PostgreSQL 16 against a fixture of the live schema:

- Backfill leaves zero uncommissioned sensors, retired ones included.
- A customer renaming their own sensor still **succeeds**.
- The same role writing `commissioned_at`, `decommissioned_at` or `hardware_id`
  is **refused** — permission denied, at the database, not in application code.
- The ordering constraint rejects a sensor retired before it was installed.
- The audit table rejects an un-commissioning with no reason, and a
  commissioning with no timestamp. (Both still enforced — the office-side
  correction writes through the same table.)
- A sensor with commissioning history cannot be hard-deleted.

Plus 18 cases against the real modules covering the boundary reading (`>=`, not
`>`), a never-commissioned sensor yielding nothing, unparseable timestamps
failing *closed* rather than admitting everything, the note appearing only when
readings were actually excluded and rendering in the customer's timezone, and
`not-in-service` outranking both offline and a live breach.

### Left undone, deliberately

**Gateways have the same gap.** A bench gateway assigned to a customer will still
be swept as offline and emailed about. The column and the sweep filter are nearly
identical; the UI is not, which is why it is in `TODO.md` rather than bundled
into a change that is already wide.

---

## 2026-08-29 — Alert charts show the episode, not a fixed window

The alert detail chart had three separate problems, all found by reading it on a
real alert.

**It drew only the bound that fired.** A "too low" alert showed the minimum line
and nothing else, so there was no way to see the safe band the reading had left.
Both bounds are passed now, with a tinted safe-range area between them; the
breached one is drawn in the alert tone and the other in the ok tone.

**Then the y-axis broke.** With both bounds in the scale, an alert on a sensor
configured 6–10 °C stretched the axis from −0.7 to 11.8 to fit a maximum the
readings never approached, flattening every reading into a band at the bottom.
Only the breached bound scales the chart now. The other is drawn when it happens
to land inside that scale and left out when it does not — a labelled reference
line silently clipped to nothing is what made the maximum look "missing" in the
first place.

**And the window was a fixed ±12 hours around the trigger** — about 96 readings,
nearly all unrelated, and a hard cut for any breach that outlasted it, with
nothing on screen saying so. `apps/customer/lib/alert-episode.ts` now trims the
series to the episode: the run of out-of-range readings plus two in-range
readings either side.

### Decisions worth knowing

- **Breaches are judged against the range in force when the alert fired**, not
  today's range and not per-reading history. That is the same pair the chart
  draws, so what trimmed the series and what the eye reads off it always agree.
- **Context stops at another breach**, not just at the end of the series. Two
  readings either side can otherwise reach into a *separate* episode: a sensor
  that dips, recovers for one reading and dips again would draw the next breach
  onto this alert's chart and count it in the "N readings out of range" line. At
  one reading either side this could not happen; at two it can.
- **Capped at 120 points** (30 hours at the 15-minute cadence). An open breach
  has no end — a week of one is 672 readings, a smear on the chart and a payload
  to match. The cap keeps the *onset*, never drops points from inside the range
  shown (so it cannot hide a spike), and the chart says when it has cut the rest
  short and points at Reports. A compliance chart that quietly omits a reading
  would be worse than one that is hard to read.
- The two constants — `ALERT_EPISODE_CONTEXT_READINGS`, `ALERT_EPISODE_MAX_POINTS`
  — are in `lib/constants.ts`, so changing either is one line.

Verified by running the real module (via `jiti`) over single-reading blips, long
runs, still-open breaches, a neighbouring breach in both directions, max-side
breaches, the cap, a series starting mid-breach, and an in-range trigger.

### The thing that looked like a bug and was not

An alert's chart read `Min: 6.0 / Max: 10.0` while the sensor card read
`1.0 – 3.0`, which looked badly wrong. It was correct: the threshold history had
a 6/10 version whose window covered the trigger instant, and the alert's own
subtitle ("Too low · 3.5 °C") could only be true against a minimum above 3.5.

The confusion was **UTC versus display time**. `alert_threshold_history` stores
`timestamptz`, so the SQL editor shows UTC; every screen renders `Asia/Qatar`,
three hours ahead. The alert's `19:54` on screen is `16:54` in the history table.
Worth remembering before concluding history has resolved wrongly — subtract three
hours from what the UI shows.

---

## 2026-08-29 — One rule for a sensor's state

The dashboard card showed "Alert" while the sensor's own page showed "Online",
for the same sensor at the same moment. Two views were each deriving state from a
different mix of `sensors.status`, the latest reading and open `alert_logs`, so a
breach that had recovered but whose alert row was still open landed differently
in each.

`apps/customer/lib/alert-state.ts` now holds the single rule, in priority order:

```
offline  →  breaching  →  alert-open  →  ok
```

`alert-open` is deliberately its own state rather than being folded into
`breaching`: the reading is back in range but the incident has not been closed
out, and flattening that to "ok" would hide an unresolved alert.

---

## 2026-08-29 — Email alerting, end to end

Breaches were recorded but nobody was told. `supabase/migrations/20260829_alert_notifications.sql`
plus `apps/admin/app/api/cron/alerts/route.ts` close that.

**When it fires.** Two jobs run on one endpoint. A sweep raises alerts for
silence — a sensor that has stopped reporting, or a gateway that has — which
threshold evaluation can never catch, because a dead sensor sends nothing and no
code runs. A sender then emails whatever is due.

**The schedule is immediate, +30 minutes, +2 hours, then quiet** until the alert
resolves. No all-clear email and no quiet hours, both by decision: an operations
inbox does not need a "nothing is wrong now" message, and a fridge failing at
3 a.m. is exactly when someone must be woken.

### Decisions worth knowing

- **`notifying_at` is a lease, not a flag.** A sender claims a row by stamping
  it and clears it only once the send succeeded; a run that dies mid-send leaves
  a stale lease that becomes claimable again after five minutes. Incrementing
  the count up front would have been simpler but would burn a reminder slot on a
  failed send — for a fridge alert a missed notification is worse than a
  duplicate.
- **Double-send is prevented in the database, not the application.**
  `claim_due_alerts()` uses `for update skip locked`, so two overlapping cron
  runs skip each other's rows instead of both sending. PostgREST cannot express
  row locking, which is why claiming is a `SECURITY DEFINER` function rather
  than a query.
- **One row per incident.** Partial unique indexes enforce one open alert per
  config / per offline sensor / per offline gateway. Previously a persistent
  breach resolved and re-opened every 30 minutes, so a six-hour problem became
  twelve rows in the history — and would have become twelve emails.
- **A gateway going offline suppresses its sensors' individual alerts.** One
  site-level email, not one per fridge.
- **`emailConfigured()` releases every claim rather than counting sends.** With
  no API key the alerts stay due instead of being marked as notified, so
  mis-configuration delays alerting rather than silently swallowing it.
- **Customer timezone is stored, never inferred.** `customers.timezone` is
  passed into the email renderer as a required argument with no default, so a
  server in UTC cannot quietly render Qatar times three hours off. Verified:
  `11:41Z` → `14:41` Asia/Qatar, `07:41` America/New_York.
- **Resend over a thin `fetch` wrapper**, not the SDK — one POST, no dependency,
  10-second timeout so a hung provider cannot hold the run open until the
  platform kills it and strands every claimed lease.
- Failures log server-side only; Resend's error body can echo recipient
  addresses.

### Applying it

The same partial-apply trap as the threshold migration: pasted whole, the three
`$$`-quoted functions silently did not create, with no error. Run it in blocks
and verify explicitly:

```sql
select proname from pg_proc
 where proname in ('claim_due_alerts','mark_alerts_notified','release_alert_claims');
```

Three rows, or the sender will claim nothing and send nothing while looking
healthy.

### Verification

The migration was applied to a real local PostgreSQL 16 and six scenarios were
run against it: it applies clean, both unique indexes reject duplicates, the
kind constraint rejects mismatched references, two concurrent claimers overlap
on nothing, the `[immediate, +30 min, +2 h]` schedule sends exactly three times
and then stops, and an expired lease makes an alert claimable again without
counting a send.

Then proven in production — a real breach produced a real email.

---

## 2026-08-29 — Production domains, and the scheduler moved to the VPS

**`app.sensoqa.com`** (customer) and **`admin.sensoqa.com`** (admin) are live on
Vercel with DNS at Cloudflare. Docs and the forwarder point at them rather than
at `*.vercel.app` deployment URLs.

Supabase's URL configuration had to change with them — Site URL and the redirect
allowlist. Two entries there were typo'd onto domains we do not own; an auth
redirect allowlist pointing at someone else's domain is an open-redirect handoff
of a session, so they were corrected before anything else.

**Alert cron runs from the ChirpStack VPS, not Vercel Cron.** Vercel's Hobby
plan caps cron at once per day, which is meaningless for a fridge alert — and
worse, the rejected `*/5` schedule *failed the build*, so production stayed
pinned to an older deployment and `/api/cron/alerts` returned 404 while existing
in the source. The crontab entry and its root-only secret file are documented in
`network-server/README.md`.

The endpoint only checks its bearer token and does not care who calls it, so
moving back to Vercel Cron later is a `vercel.json` entry and deleting one
crontab line.

**This makes the VPS load-bearing for alerting as well as ingest.** If it goes
down, breaches are still recorded but nobody is told.

---

## 2026-08-29 — Editable sensor names, and a device ID that outlives them

Customers can rename their own sensors. That immediately raises a compliance
problem: a report identifying a fridge only by a name the customer can change is
not traceable — rename it and last month's record now refers to something that,
on paper, no longer exists.

So reports and the sensor page also carry the **device ID**: the DevEUI, the
LoRaWAN identity assigned at manufacture and fixed for the life of the hardware,
displayed in groups of four.

### Decisions worth knowing

- **The DevEUI is an identifier, not a credential.** Joining the network needs
  the AppKey (on the device label's QR code, never in this system) and posting a
  reading needs the ingest secret. Showing it grants nothing.
- **It identifies the *device*, not the monitoring point.** Replacing a failed
  sensor starts a new identity in the record. That is the honest outcome —
  those readings did come from a different instrument.
- **Name validation is an allowlist, not a blocklist**, and shared between the
  field and the API so the client copy is convenience while the server stays the
  authority. It permits any script (Arabic included — these are Qatar sites) and
  the punctuation of real equipment names, plus typographic quotes, because iOS
  autocorrect turns "Chef's fridge" into a curly apostrophe and rejecting that
  would be baffling.

---

## 2026-08-29 — The Senso design system, applied to both apps

Both apps ran a default shadcn-style theme with no relationship to the brand, and
**104 hardcoded palette classes** (`text-red-600`, `bg-green-500`, `bg-zinc-400`
…) that bypassed tokens entirely — carrying exactly the states operations staff
read at a glance. Plan in `.claude/plans/cuddly-crunching-sundae.md`.

- **`packages/tokens`** — the design system's CSS vendored verbatim, so a future
  export can be diffed rather than re-merged by hand.
- **`packages/ui`** — the app shell (`AppShell`, `Sidebar`, `Header`, `Logo`,
  `nav`, `cn`, `Spinner`, `Skeleton`), previously duplicated in both apps and
  already drifting.
- Status colours became the five-tone vocabulary: `ok`, `warn`, `alert`, `cold`,
  `offline`, each with `-500 / -soft / -border / -text`.
- Fonts come from `next/font` (Poppins, Plus Jakarta Sans, JetBrains Mono), not
  the design system's render-blocking Google Fonts `@import`.
- Components were ported to Tailwind utilities rather than dropped in, because
  the design system ships inline `style={{}}` objects and `CLAUDE.md` forbids
  them. Accepted cost: a future export needs re-porting.

### Gotchas worth not rediscovering

- **Unlayered CSS beats layered CSS regardless of specificity.** Left unlayered,
  the design system's `input:focus-visible { box-shadow }` outranked
  `focus-visible:shadow-none`, and its `a { color }` would have done the same to
  every text utility. Importing the tokens with `layer(base)` makes them
  defaults that utilities can override, which is what they should be.
- **Tailwind v4 wants `h-(--var)`, not `h-[--var]`** — the bracket form silently
  generates no CSS. Caught by grepping the built stylesheet, not the source.
- **Order longest-first when bulk-replacing class names.** `bg-green-50` ran
  before `bg-green-500` and produced `bg-ok-soft0` on nine status dots.
- `@source "../../../packages/ui"` is required or classes used only inside the
  shared package never generate. Verified by planting a package-only class and
  confirming it reached the built CSS.
- Static assets 307-redirected to `/login` until `proxy.ts`'s matcher excluded
  image extensions.

Also in this pass: temperatures fixed to one decimal everywhere including
reports, chart axis ticks left as plain numbers, the sidebar sized by the
viewport, and the logo cropped **at the source SVG** — its `viewBox` was
`0 0 1877 1783` while the artwork occupied 1159×210 of it, so it rendered ~3 px
tall. Fixed in the file rather than compensated for in CSS.

---

## 2026-08-29 — Effective-Dated Alert Thresholds

### The bug

Changing a sensor's minimum from 1°C to 1.5°C and regenerating a report marked
*past* readings as "Out of range" — readings that never alerted and that nobody
was ever notified about. `alert_configs.threshold` was edited in place, and the
report recomputed all history against the current value.

The reverse direction was the more serious one: raising a threshold back up made
genuine past violations disappear from every future report, with no trace. For a
compliance product that is a one-click way to erase evidence, and nothing in the
UI would reveal it had happened.

The same root cause hit `alerts/[id]`: an old alert resolved its threshold
through `alert_config_id`, so it reported today's number as the one that fired it.

### The fix

`supabase/migrations/20260829_threshold_history.sql` adds
`alert_threshold_history` (effective-dated versions, one open row per config)
maintained by an `after insert or update of threshold` trigger on
`alert_configs`. A trigger rather than app code because thresholds are written
from three places — the customer API, the admin API, and the SQL console — and
only the database sees all three.

`alert_configs.threshold` stays as the current value, so ingest, the dashboard
and the admin views are untouched. Only the report and the alert page resolve
history.

- `apps/customer/lib/thresholds.ts` — resolves the version covering a reading's
  `recorded_at`.
- The report drops its `alert_configs` fetch entirely and loads history in
  `generate()`, so no path remains where it can read today's number.
- New **Range** column in all three outputs (screen, PDF, CSV), showing the
  limits that applied to each row.
- Header line reads `Threshold: changed during this period — see Range column`
  when it changed mid-period, instead of stating one value that is wrong for
  part of the range.

### Decisions worth knowing

- **Backfill uses `-infinity`**, so pre-migration readings are judged by today's
  threshold — the exact behaviour being removed, accepted once because those are
  test runs. From the migration forward it cannot recur.
- **No covering version now yields "No limit set"**, not a verdict. Previously
  the report fell back to a hardcoded 2–8°C, which put a fabricated limit into a
  compliance record for sensors that had no config at the time.
- **Half-open windows** — the instant a version is replaced belongs to its
  successor, so contiguous versions never both match.
- `clock_timestamp()`, not `now()`: `now()` is fixed per transaction, so two
  edits in one transaction would produce a zero-width window and trip the check
  constraint.
- Postgres serialises `-infinity` as a string that `new Date()` reads as
  `Invalid Date`, silently matching no version. `lib/thresholds.ts` maps it
  explicitly.
- RLS reuses the existing `customer_owns_sensor()` helper rather than
  re-deriving the sensor → gateway → customer chain.

### Applying it — read this before running the migration anywhere else

Pasting the whole file into the Supabase SQL editor ran only as far as the table
and indexes. Everything after it — the trigger function, the trigger, the
backfill, RLS and the grant — silently did not apply, with no error surfaced.
The likely cause is the `$$`-quoted function body: a client that splits
statements on `;` mangles it, and the rest of the script goes with it.

Run it in blocks: (1) table + indexes, (2) function, (3) trigger, (4) backfill,
(5) RLS + policy, (6) grant. Then verify rather than assume:

```sql
select to_regclass('public.alert_threshold_history');                    -- table
select count(*) from alert_threshold_history;                            -- = count(alert_configs)
select tgname, tgenabled from pg_trigger
  where tgname = 'alert_configs_threshold_history';                      -- one row, tgenabled = O
select policyname from pg_policies
  where tablename = 'alert_threshold_history';                           -- the select policy
select grantee, privilege_type from information_schema.role_table_grants
  where table_name = 'alert_threshold_history' and privilege_type = 'SELECT';
```

The partial apply was hard to spot from the UI: with no SELECT grant the report
showed "No limit set" on every row rather than failing, because `generate()`
discarded the query error. Fixed in `1c48863` — a failed load, or an
`alert_config` with no versions, now refuses to generate and says so. A report
built from a failed query is worse than no report.

A working install shows one open version per config. Rows staying at
`-infinity` with `effective_to` null after a threshold edit means the trigger
did not install — the report still looks entirely normal in that state, so it
is worth checking explicitly rather than inferring from the UI.

---

## 2026-08-27 — LoRaWAN migration (Phases 0–3, 5) + stopping deletion from destroying history

Two threads: finishing the hardware pivot onto off-the-shelf LoRaWAN, and a critical
data-integrity fix found along the way. Full migration tracker in `MIGRATION.md`.

### The pivot — raw LoRa → LoRaWAN
The end product moves off the ESP32/Pi prototype onto **SenseCAP M2 gateway + Dragino
LHT65N-E3 sensors (EU868)**. The structural change: the gateway is now a dumb radio bridge
and a **LoRaWAN Network Server sits in the middle**, so our integration point moves from
"the Pi forwarder POSTs to us" to "ChirpStack delivers decoded uplinks to us." The whole
web platform is backend-agnostic and carried over untouched.

- **Network server: self-hosted ChirpStack** on a Hostinger VPS (Mumbai, Ubuntu 24.04),
  Docker, fronted by Caddy with Let's Encrypt at **lns.sensoqa.com**. Ruled out free TTN
  (no SLA/control) and The Things Stack Cloud (~$200/mo). Managed ChirpStack (~€35/mo flat)
  stays an easy fallback — same software, no rebuild. Ops doc: `network-server/README.md`.
- **Gateway online** — SenseCAP M2, EUI `2cf7f11081400088`, packet-forwarder mode → port
  1700. *Field learning:* configuring its WiFi over its own hotspot always fails (you're
  reconfiguring the link you're using); connect on Ethernet first. Technicians should carry
  a cable even for WiFi-only sites.
- **First sensor joined and decoding** — `sensor0`, DevEUI `a840419edb62011c`, OTAA, EU868,
  official Dragino **ChirpStack v4** decoder (v3 decoders throw `UPLINK_CODEC` errors).
  Ice-water accuracy check passed.
- **ADR matters more than interval for battery** — the device moved DR0/SF12 → DR5/SF7
  within three uplinks. SF12 burns far more per transmit than SF7, so **gateway placement
  affects battery life more than reporting cadence.** Added to the technician checklist.
- **15-minute interval, standard on every sensor** (the earlier 20/15/10 per-customer tier
  idea was dropped). Devices ship at 20 min and are moved by downlink `01000384` on fPort 1
  during office prep — verified working: 20:00 spacing until the `txack`, then 15:02.
- **Schema ready (Phase 5)** — `readings` gained `humidity`, `battery_v`, `rssi`, `snr`,
  `spreading_factor`. Two checklist items needed no DDL at all: `gateways.mac_address` was
  already EUI-native, and `hardware_id` is a text column so DevEUI is just different text.
  Battery had to go on `readings`, not `sensors.battery_level` — that field is a snapshot in
  0–100 *percent* while `BatV` is *volts*, so it could neither hold the value nor give
  history.
- **Phase 4 (ingest rewrite) is the only step left.** Payload contract captured in
  `network-server/UPLINK-FORMAT.md`.

### 🔴 Fixed: deleting a sensor destroyed its entire history
Found while checking whether the retired ESP32 test sensor could be deleted safely.
`readings_sensor_id_fkey` was **ON DELETE CASCADE**, and the admin app hard-deleted
sensors — including *every sensor on a gateway* when a gateway was unlinked. One click
permanently erased all readings for those sensors, with no warning about readings and no
undo. The FK audit then found the same exposure on `alert_logs` (via both `alert_configs`
and `readings`) — which would have destroyed the proof a customer *was notified* when a
fridge failed.

**Rule established: history tables (`readings`, `alert_logs`) never cascade-delete;
structure/config tables (`gateways`, `sensors`, `alert_configs`) may.** Enforced in the
database, not just app code.

- All three history FKs → `RESTRICT`.
- `decommissioned_at` on `sensors` + `gateways`; both admin delete routes now soft-delete.
- Every live read path filters retired devices (both dashboards, sensor detail, settings,
  alerts, sensors API); ingest and heartbeat reject retired hardware.
- **Reports deliberately still list retired sensors**, tagged "Retired" and unselected by
  default, with the retirement date on screen/PDF/CSV. Hiding them everywhere had preserved
  the history but made it unreachable — which defeats the point.

### Decisions recorded
- **Tenancy:** ChirpStack **tenant = customer, application = branch**. Implies a future
  `sites` table (`customers → sites → gateways/sensors`).
- **Alert confirmation (designed, not built):** don't alert on one bad reading. Preferred
  model is a **sustained-breach rolling window** (≥2 bad readings, not cleared by a run of
  good ones) rather than "any good reading resets" — the latter misses a fridge flickering
  in and out of range. Confirmation comes from the base interval, *not* an on-demand
  downlink: Class A downlinks aren't guaranteed and cost battery.
- **Battery: measure, don't trust the spec.** Track `BatV` per uplink and derive real fleet
  life rather than quoting Dragino's best-case 8–10 years. Replace threshold ≈ **2.6 V**.
- **Data retention: deliberately deferred.** A 5-month auto-delete was proposed and
  rejected — food-safety regimes generally require 1–2 years, so it risked *causing* the
  compliance failure the product prevents. Storage isn't the pressure (~2 MB/sensor/year).
  It's a pure backend job, shippable any time, and keeping data is reversible while
  deleting it is not. Design notes in `TODO.md`.

### SQL run this session (Supabase)
- `readings`: added `humidity`, `battery_v`, `rssi`, `snr`, `spreading_factor`
  (`supabase/migrations/20260827_lorawan_readings.sql`).
- `readings_sensor_id_fkey` → `RESTRICT`; `decommissioned_at` on `sensors` + `gateways`;
  partial active-device indexes (`..._sensor_soft_delete.sql`).
- `alert_logs_alert_config_id_fkey` and `alert_logs_reading_id_fkey` → `RESTRICT`
  (`..._protect_alert_history.sql`).
- Verified `readings_sensor_time_uniq` already existed — not re-created.

### Carried forward
CRA type approval for EU868 in Qatar · the Docker-bypasses-ufw audit on the VPS ·
resilience gaps (DB backups, VPS snapshots, uptime monitor) · Qatar trademark clearance ·
RLS verification (still 🔴 in `TODO.md`) · the retention job, which **must delete a
period's `alert_logs` before its `readings`** or the new RESTRICT will block it.

---

## 2026-07-04 — Live pipeline: timezones, offline detection, and a production-grade gateway

Big session. Took the platform from "mock/early-live" to a secure, self-healing, gap-free hardware-to-dashboard pipeline, and built a reusable gateway provisioning kit.

### Customer app (`apps/customer`)
- **Customer-selectable timezone.** New `lib/timezones.ts` (curated Gulf list, default `Asia/Qatar`). Settings gets a `TimezoneSection.tsx` dropdown that auto-saves via `/api/account` → stored on `customers.timezone`. Every timestamp now renders in the chosen zone — dashboard, sensor detail (incl. chart), alerts, gateway "last seen", and reports (with an explicit "All times shown in …" stamp on screen/PDF/CSV/email). `formatReadingTime` / new `formatDateTimeLong` in `lib/temperature.ts` take a timezone and are null-safe. Replaced the old inconsistent mix (UTC report headers vs browser-local rows).
- **Recent Readings chart** on the sensor detail page (recharts) — last 5 readings below the current reading, with dashed min/max threshold lines. (Fixed the initial bug where colors used `hsl(var(--primary))` but the app's tokens are oklch → invisible; now uses the CSS vars directly.)
- **Auto-refresh** — `components/auto-refresh.tsx` re-fetches every 5 min + on tab focus (dashboard + sensor detail) so live data stays current without a manual reload.
- **Freshness-based offline detection** — `lib/status.ts`: gateway Offline after **5 min** of silence (`GATEWAY_STALE_MS`), sensor after **35 min** (`SENSOR_STALE_MS`), derived from `last_seen_at` / latest-reading time rather than the `is_online`/`status` flags (a silently-dead device never updates those). Applied across dashboard, sensor detail, settings.
- **Error boundaries** — added `app/(dashboard)/error.tsx` + `not-found.tsx` (branded) so a server throw degrades gracefully instead of the bare Next.js page.
- **`requireCustomer()`** in `lib/supabase/get-customer.ts` — replaces the duplicated `getCustomer() + redirect('/login')` across the 6 dashboard pages; redirects to `/login?error=session` (error param) so a failed customer lookup can't infinite-loop against the middleware.

### Backend / ingest pipeline (`apps/admin`)
- **Idempotent ingest** — `/api/ingest` now upserts readings `onConflict: sensor_id,recorded_at` + `ignoreDuplicates`, and skips alert re-eval on a duplicate re-send. Backed by a `UNIQUE(sensor_id, recorded_at)` index. Makes store-and-forward re-sends safe and eliminates duplicate rows. (Also fixed a double-count bug where `accepted` reported `2` for one reading — a leftover `accepted++`.)
- **Heartbeat endpoint** — `/api/heartbeat`: lightweight liveness pulse that stamps `gateways.is_online` + `last_seen_at`, decoupled from the (slower) temperature cadence.
- **Per-gateway secret auth** — `lib/gateway-auth.ts` (constant-time Bearer check). `/api/ingest` and `/api/heartbeat` require `Authorization: Bearer <secret>` verified against `gateways.secret`. Rollout-safe: enforced only when a secret is set (missing column/null → not enforced). **Go-live TODO: make strict + ensure every gateway has one.**
- **EUI identifier support** — shared `lib/gateway-id.ts`: accepts the 16-hex LoRa concentrator EUI as the primary gateway id, plus legacy colon-MAC.

### Gateway provisioning kit — NEW `gateway/` folder (version-controlled; one `sudo ./setup.sh`)
Runs on a Raspberry Pi + NetworkManager. Installs:
- `wifi-powersave-off.conf` — disable Wi-Fi power-save (top Pi Zero 2W drop cause)
- Wi-Fi autoconnect with unlimited retries (nmcli, in setup.sh)
- `net-watchdog.sh` + `.timer` — ping-based network watchdog (force-reconnect → restart NetworkManager → reboot)
- `heartbeat.sh` + `senso-heartbeat.timer` — 60s liveness pulse (sends the secret)
- `senso_forwarder.py` + `senso-forwarder.service` (`Restart=always`) — Semtech UDP packet-forwarder listener with **store-and-forward**: durable SQLite queue (`/var/lib/senso/queue.db`), decoupled receive/sender threads, content-window dedup of the concentrator's multi-channel double-reports, flush-on-reconnect with original timestamps (no report gaps), and 401 = keep-and-retry (never drops on an auth error). Sends the secret.
- `watchdog.conf` + `dtparam=watchdog=on` — hardware watchdog; resets a fully-frozen Pi (the one case the software watchdog can't)
- `gateway.env.example` → `/etc/senso/gateway.env` — per-gateway config (`GATEWAY_MAC` EUI, `API_BASE`, `GATEWAY_SECRET`); setup.sh auto-generates the secret and prints the SQL to register it
- `README.md` — install / verify / tune

### Firmware (ESP32 — not in this repo)
- Fixed: the sketch read temperature once in `setup()` and retransmitted a frozen value. Moved the sensor read + payload build inside the transmit loop so every reading is live.

### SQL run this session (Supabase)
- `ALTER TABLE customers ADD COLUMN IF NOT EXISTS timezone text NOT NULL DEFAULT 'Asia/Qatar';`
- Readings RLS: `GRANT SELECT ON readings TO authenticated;` + `CREATE POLICY customers_select_own_readings ON readings FOR SELECT TO authenticated USING (customer_owns_sensor(sensor_id));` + `GRANT SELECT ON alert_logs TO authenticated;`
- Dedup + `CREATE UNIQUE INDEX readings_sensor_time_uniq ON readings(sensor_id, recorded_at);`
- `ALTER TABLE gateways ADD COLUMN IF NOT EXISTS secret text;` + per-gateway `UPDATE gateways SET secret='<64-hex>' WHERE mac_address='<EUI>';`

### Debugging war stories (so we don't re-chase them)
- **Null timezone → crash / redirect loop.** Adding `customers.timezone` without a backfilled `NOT NULL DEFAULT` fed `null` into `Intl.DateTimeFormat` (crash), then a missing column made `getCustomer()` return null (login↔dashboard redirect loop). Fixed by the coercion + `requireCustomer()`, and the correct one-line migration.
- **"Duplicate readings"** was two separate things: real dup rows from the concentrator's multi-channel reports (fixed by content-dedup + unique index) and a phantom `accepted: 2` from a double-count bug (fixed). Data was never actually duplicated.
- **Secret-mismatch saga.** The env file predated the auth feature so it had no `GATEWAY_SECRET` line; a `sed -i` can't append a missing line. Store-and-forward held every reading through ~20 min of 401s and backfilled them once the env + DB secret matched — a real-world proof of the buffering.

### Net result
Secure (per-gateway secret) · self-healing (network + hardware watchdogs, autoconnect, `Restart=always`) · gap-free (store-and-forward) · duplicate-free (dedup + unique index) · live UI (auto-refresh, freshness-based offline, timezone-correct timestamps). Open pre-launch items tracked in `TODO.md`.

---

## 2026-05-31 — Ingest API + Gateway Simulator

### What was built

**`apps/admin/app/api/ingest/route.ts`** — new public POST endpoint  
The Raspberry Pi (or simulator) posts readings here. No user auth; devices authenticate by MAC address.

- Reads batch: marks gateway online, inserts readings, updates sensor status, runs alert logic
- Offline signal: marks gateway + its sensors offline
- Alert logic: creates an `alert_logs` row on threshold breach; 30-minute cooldown before creating a repeat alert for the same sensor/config; auto-resolves alert when temperature returns to range
- Returns `{ accepted: N, skipped: N }` (skipped = hardware_id not registered)

**`scripts/simulate.mjs`** — dev tool script (no new dependencies)  
Mimics a Raspberry Pi gateway sending readings to the ingest API.

```bash
npm run simulate              # continuous, every 10s
npm run simulate -- --once    # one shot and exit
npm run simulate -- --offline # send offline signal and exit
npm run simulate -- --spike 0 # sensor 0 sends baseTemp+10 (triggers max alert)
npm run simulate -- --drop 0  # sensor 0 sends baseTemp-10 (triggers min alert)
```

Config block at top of the file — edit `GATEWAY_MAC` and `SENSORS` to match what's registered in the admin UI. Overridable via env vars (`INGEST_URL`, `GATEWAY_MAC`, `INTERVAL_MS`).

**`apps/admin/proxy.ts`** — middleware matcher fix  
The auth middleware was catching all routes including `/api/*`, causing the ingest API to return HTTP 307 "Redirecting..." for unauthenticated requests. Fixed by adding `api/` to the exclusion pattern:
```
matcher: ['/((?!_next/static|_next/image|favicon.ico|api/).*)']
```
All admin API routes (`/api/customers`, etc.) already do their own auth checks, so excluding them from the middleware is safe.

**`TODO.md`** — added pre-launch security note  
Ingest API currently authenticates by MAC address alone. Before go-live: replace with HMAC-signed payloads or a per-gateway shared secret header.

### SQL run by user (Supabase)

Readings RLS — lets customers read their own sensor data:
```sql
GRANT SELECT ON TABLE readings TO authenticated;

CREATE POLICY customers_select_own_readings ON readings
  FOR SELECT TO authenticated
  USING (customer_owns_sensor(sensor_id));

GRANT SELECT ON TABLE alert_logs TO authenticated;
```

### How to use the simulator end-to-end

1. Admin UI: create customer → link gateway (enter MAC) → add sensors (enter hardware IDs)
2. Run: `npm run simulate` from repo root
3. Customer dashboard shows live temperature + Online badge
4. Run `npm run simulate -- --spike 0` → alert appears in `/alerts`, dashboard count rises
5. Switch back to normal → alert auto-resolves
6. Run `npm run simulate -- --offline` → dashboard shows Offline badge

---

## 2026-05-30 — RLS Fix + Admin Cleanup

### What was fixed

**`alert_configs` permission denied error**  
Customers couldn't save threshold changes. Root cause: the `customer_owns_sensor` SECURITY DEFINER function existed but the `authenticated` role had no GRANT on `alert_configs` or execute permission on the function.

SQL run to fix:
```sql
GRANT SELECT, INSERT, UPDATE ON TABLE alert_configs TO authenticated;
GRANT EXECUTE ON FUNCTION customer_owns_sensor(uuid) TO authenticated;
```

### What was removed

**"Alert Thresholds" card from admin customer detail page**  
Removed from `apps/admin/app/(dashboard)/customers/[id]/CustomerDetailClient.tsx` and the corresponding query from `page.tsx`. The card added no useful information for admin ops staff.

---

## Pre-Launch Checklist (from TODO.md)

- [ ] **Secure ingest API** — replace MAC-only auth with HMAC or per-gateway shared secret
- [ ] **Rate limit `/api/ingest`** — no rate limiting today; could be spammed
- [ ] **Add temperature range validation on ingest** — reject obviously invalid values (e.g. 9999°C)
- [ ] **Tighten `customers_update_own_record` RLS** — restrict to only `contact_name`, `phone`, `alert_recipients` columns
