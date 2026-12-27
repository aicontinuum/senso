# Senso Network Server — Self-Hosted ChirpStack

The LoRaWAN Network Server sitting between customer-site gateways and our backend.
**Live since 2026-08-22.** See `MIGRATION.md` at the repo root for the overall
Pi → LoRaWAN migration context.

This is an **as-built** record of what is actually deployed — not a plan.
For the uplink JSON this server emits to our backend, see **`UPLINK-FORMAT.md`**.

> Repo is private. This file names hosts, paths, and ports (no credentials — those live in
> the password manager). Scrub before the repo ever goes public; same caveat as the
> corresponding item in `TODO.md`.

---

## 1. What's deployed

| | |
|---|---|
| Provider | Hostinger KVM, **Mumbai** |
| OS | Ubuntu 24.04.4 LTS |
| Hostname | `srv1922115` |
| Public IP | `187.127.218.61` |
| Access | `ssh root@187.127.218.61` — key-based (ed25519 `senso-vps`, passphrase). Root password in the password manager as a Hostinger-console fallback if SSH ever breaks. |
| Stack dir | `/opt/senso/chirpstack-docker/` |
| Dashboard | **https://lns.sensoqa.com** — user `admin`, password changed from the default ✓ |

Mumbai is ~2,000 km from Doha — closer than the European regions originally considered.

## 2. Install method — Docker (not native apt/systemd)

Deployed from the official **`github.com/chirpstack/chirpstack-docker`** into
`/opt/senso/chirpstack-docker/`. Docker 29.7.2 / Compose v5.5.0, pre-installed on the
Hostinger image. Edited files have local backups alongside them
(`docker-compose.yml.bak`, `chirpstack.toml.bak`).

**8 containers:**

| Container | Role |
|---|---|
| `chirpstack` | Network + application server (v4 single binary); UI/API on :8080 |
| `chirpstack-gateway-bridge` | Semtech UDP packet-forwarder listener (**UDP 1700**) — what the M2 talks to |
| `chirpstack-gateway-bridge-basicstation` | Basics Station listener — unused today, future upgrade path |
| `chirpstack-rest-api` | REST wrapper over the gRPC API |
| `postgres` (14-alpine) | Device / gateway / join state — **not** sensor readings |
| `redis` (7-alpine) | Cache |
| `mosquitto` (eclipse-mosquitto:2) | Internal MQTT bus |
| `caddy` (caddy:2) | Reverse proxy + automatic HTTPS (hand-added as the 8th service) |

## 3. TLS + DNS

Caddy fronts ChirpStack so port 8080 is never exposed directly.
`/opt/senso/chirpstack-docker/Caddyfile`:

```
lns.sensoqa.com {
    reverse_proxy chirpstack:8080
}
```

Let's Encrypt certificate issued and auto-renewing.

**DNS (Cloudflare):** `lns.sensoqa.com` → A → `187.127.218.61`, **grey cloud (DNS only)**.

> ⚠️ **Keep it grey.** Switching to orange (proxied) collides with Caddy's certificate
> handling and breaks HTTPS unless Caddy is reconfigured for that first.

Harmless log noise, safe to ignore: `Caddyfile is not formatted` (cosmetic) and
`failed to increase receive buffer size` (UDP buffer note).

## 4. ⚠️ Region rule — register every Qatar device as `eu868`

`configuration/chirpstack/chirpstack.toml` has **all regions enabled**, deliberately, to
keep future expansion open. That removes the config-level guardrail, so the safeguard
moves to registration time:

**Every device and gateway registered for Qatar must have `eu868` selected explicitly.**
Both the SenseCAP M2 and the Dragino LHT65N-E3 are EU868 hardware; anything registered
under the wrong region will not work correctly.

## 5. Firewall (ufw)

Active, enabled on boot. Default **deny incoming / allow outgoing**. Open: `22/tcp`,
`80/tcp`, `443/tcp` (IPv4 + IPv6).

> ⚠️ **Known gap — deferred, not yet audited.** Docker writes its own iptables rules that
> **bypass ufw**, so any port published in `docker-compose.yml` is reachable from the
> internet regardless of what ufw says. That is how UDP 1700 reaches the gateway-bridge
> despite not appearing in the ufw allow-list — and it means ufw is **not** a second layer
> in front of Postgres/Redis. If those are published in the compose file, they are
> internet-exposed on whatever credentials they carry.
>
> To audit, on the box:
> ```bash
> cd /opt/senso/chirpstack-docker
> docker compose ps                      # look for 0.0.0.0: bindings in PORTS
> ss -tulnp | grep -E '5432|6379'
> ```
> From another machine: `nc -zv 187.127.218.61 5432`. Fix if exposed: remove those
> `ports:` entries — containers still reach each other over the internal Docker network
> without them.

## 6. Common operations

```bash
cd /opt/senso/chirpstack-docker

docker compose ps                              # what's running + published ports
docker compose logs -f chirpstack              # follow one service's logs
docker compose restart <service>
docker compose pull && docker compose up -d    # update images
```

## 7. Resilience checklist

- [x] **Auto-restart** — the upstream compose file sets restart policies on its services.
      **Still verify the hand-added `caddy` service has one** — without it, a Caddy crash
      takes the dashboard and HTTPS down and they stay down.
- [ ] **Automated database backups** — scheduled `pg_dump` of the `postgres` container,
      stored off the VPS. *(The `.bak` files in the stack dir are config backups only —
      they are not database backups.)*
- [ ] **VPS snapshots** — Hostinger-level scheduled snapshots, so a dead server is a
      restore rather than a rebuild.
- [ ] **External uptime monitor** — UptimeRobot / Healthchecks.io hitting
      `https://lns.sensoqa.com` every minute and alerting on failure. This is what makes
      an outage *loud* rather than a silent gap in the compliance record.
- [ ] **Backend consumer resilience** — Phase 4 work: the ingest path must not silently
      drop uplinks during its own restarts or deploys.

Our 15-min reading cadence and 35-min sensor-staleness threshold already absorb a short
NS blip with no customer-visible effect. The goal is "recovers well inside that window,
and pages someone if it doesn't" — not literal zero downtime, which nobody has.

## 8. Tenancy model

ChirpStack has two grouping levels:

- **Tenant** — an organisation that logs in to ChirpStack and sees only its own devices.
- **Application** — a device group inside a tenant.

**Decision (2026-09-26): flat.** One tenant, one application, every gateway and sensor
in it. Only Senso logs in to ChirpStack; customers only ever see senso.com, and the
separation they need lives in our database (`customers → branches → gateways → sensors`,
enforced by row-level rules, with groups on top). Tenants per customer would be a second
copy of that separation, protecting nobody and kept in step by hand.

Gateways are radio relays, not owners: a gateway forwards every packet it hears and
ChirpStack identifies the sender from the device's own identity, not from which gateway
heard it. So gateways need no separating either, and flat is better for coverage — a
sensor near another customer's gateway is relayed by it, invisibly to both. Our ingest
stores the reading against the sensor and stamps whichever gateways relayed it as alive,
whatever their owner. Leave the tenant's **private gateways** setting off (the default).

## 9. Registered objects (test)

All under the one tenant, renamed `Senso` on 2026-10-02 (`ae2e1b59-bf1e-420f-a733-bfbf08eb8aca`),
which is the one tenant everything stays in (§8).

| Object | Name | ID |
|---|---|---|
| Application | `Senso Devices` (was `senso-test`) | `635fda7b-0428-495e-812f-027490bcaf9d` |
| Device profile | `Dragino LHT65N` | `bc0b05d1-d5ec-4126-9451-42403f143a9f` |
| Device | `sensor0` | DevEUI `a840419edb62011c` · DevAddr `01087309` · Class A |
| Gateway | `gateway1` | EUI `2cf7f11081400088` |

**Device profile:** EU868 · LoRaWAN 1.0.3 · regional params A (RP001 1.0.3) · OTAA ·
expected uplink interval 900 s (matches the 15-min cadence) · payload
codec = official Dragino **ChirpStack 4.0** decoder
(`github.com/dragino/dragino-end-node-decoder`).

> ⚠️ Use the **v4** decoder. v3-era decoders throw `UPLINK_CODEC` errors on ChirpStack v4.

**Reporting interval: 15 min, standard on every sensor — set by downlink at provisioning.**

Devices ship at a 20-min default. Enqueue command `0x01` + 3 bytes of seconds on
**fPort 1** — 15 min = 900 s = HEX **`01000384`** — under Device → Queue (HEX). Class A
devices only listen right after an uplink, so the command sits pending until the next
one; that's normal, not a failure.

Verified on `sensor0` (2026-08-27): 20:00 uplink spacing until the `txack`, then 15:02 to
the following uplink. Do this once per sensor during office prep — no physical access or
AT commands required.

Device AppKeys are **not** stored in this repo — they live in the founder's password
manager.

## 10. Migration flexibility (for later)

Self-host now; move to managed hosting (e.g. chirphost) later if upkeep gets old — same
ChirpStack software either direction, no rebuild. Moving means: re-register devices and
gateways (scriptable via the ChirpStack API, or manual re-entry at small scale — we hold
every DevEUI/AppKey ourselves as a fallback), re-point each physical gateway's server
address, and re-point our backend integration. Effort scales with the number of gateways
deployed at the time.

Because gateways point at **`lns.sensoqa.com`** rather than a raw IP, moving the server
itself is a DNS change rather than a visit to every gateway.

---

## Alert scheduler

The alert sweep and email sender live at `https://admin.sensoqa.com/api/cron/alerts`
and need calling every five minutes. This VPS drives that, not Vercel Cron: the
Hobby plan caps cron at once per day, which is meaningless for a fridge alert.

The endpoint only checks the bearer token, so the caller is interchangeable —
moving this to Vercel Cron later is a `vercel.json` entry and deleting this
crontab line.

Secret lives in a root-only file rather than inline in the crontab, where it
would be readable by anyone who can run `crontab -l` or read `/var/log/syslog`:

```bash
printf 'CRON_SECRET=<the same value set in Vercel>\n' > /etc/senso/alerts.env
chmod 600 /etc/senso/alerts.env
```

```cron
*/5 * * * * . /etc/senso/alerts.env && curl -fsS --max-time 30 \
  -H "Authorization: Bearer $CRON_SECRET" \
  https://admin.sensoqa.com/api/cron/alerts >> /var/log/senso-alerts.log 2>&1
```

`-f` makes curl exit non-zero on an HTTP error, so a 401 or 500 shows up in the
log rather than being silently swallowed.

**This makes the VPS load-bearing for alerting as well as ingest.** If it goes
down, breaches are still recorded but nobody is told. The pulse below is how the
admin dashboard notices; Alerting v2 phase 5 moves the schedule itself off this
box so that only the pulse remains.

## Registering hardware from the admin site

Since 2026-10-02 the admin site's **Devices** page registers gateways and sensors
on ChirpStack and removes them, through the same REST route and API key as the
backfill below, plus three ids in Vercel naming where new devices go
(`CHIRPSTACK_TENANT_ID`, `CHIRPSTACK_APPLICATION_ID`, `CHIRPSTACK_DEVICE_PROFILE_ID`;
the values are in §9). What it does, so nobody has to do it here by hand:

- **Names.** A device's name here is a fixed office label for the physical unit, derived
  from its EUI by the admin site: `G-0088` for a gateway, `S-011E` for a sensor (the last
  four characters). It never changes when the device moves between customers. What the
  fridge *is* ("Walk-in fridge") is the Senso-side name, set at install and the
  customer's to change. Decided 2026-10-02; devices registered before then were renamed
  by hand to match.
- **Register a gateway**: creates it under the tenant with its EUI and derived name.
- **Register a sensor**: creates the device under the application with the LHT65N
  profile, sets its AppKey (sent as the LoRaWAN 1.0 network key, as this screen does),
  and queues the 15-minute interval command (`01 000384` on fPort 1) for its first
  uplink. If the key cannot be set the device is deleted again, so nothing half-made
  is left.
- **Remove**: deletes a device from ChirpStack, only while no customer is linked to it
  in our records. Unlinking a device on a customer's page does **not** delete it here,
  so a sensor coming back from one customer can be relinked to another without its
  AppKey being typed again.
- **Linking** a device to a customer on the customer's page first checks it exists
  here; an EUI ChirpStack does not know is refused with "register it on the Devices
  page first".

The page also lists everything ChirpStack knows, with last-heard and the customer each
device is linked to. The dashboard here is still the place for anything else: device
profiles, frames, events, the queue.

## Backfill from the sensor's memory

An LHT65N keeps every reading it takes. When a sensor's readings resume after a
gap, `/api/ingest` asks it for the ones it stored meanwhile and files them with
the times the sensor took them, so the customer's record has no hole
(`apps/admin/lib/ingest/backfill.ts`; frame layout in UPLINK-FORMAT.md §4).
Decided 2026-10-02, widened 2026-12-27: readings up to 7 days old are accepted
(the sensor itself holds about 34 days, so that is the hard ceiling), alerts are
untouched, the customer sees nothing different, the admin sensor page shows a
count.

The ask is a downlink the admin app queues through ChirpStack's REST API, which
needs two things on this box, once:

**1. Route the REST API through Caddy.** The `chirpstack-rest-api` container
listens on 8090. ChirpStack's own UI never uses paths under `/api/` (its calls
are `/api.ServiceName/...`, with a dot), so a path route is enough and no new
hostname is needed. In `/opt/senso/chirpstack-docker/Caddyfile`:

```
lns.sensoqa.com {
    handle /api/* {
        reverse_proxy chirpstack-rest-api:8090
    }
    handle {
        reverse_proxy chirpstack:8080
    }
}
```

Then `docker compose restart caddy`. Check: `curl -s https://lns.sensoqa.com/api/devices`
should answer `401`-ish JSON (unauthenticated), not the dashboard's HTML.

> ⚠️ While there, check `docker-compose.yml` for a published `8090:8090` port on the
> REST service. The stock compose file publishes it, and published ports bypass ufw
> (§5), so it is reachable from the internet in plain HTTP. Remove the `ports:` lines
> from that service; Caddy reaches it on the internal network either way.

**2. An API key.** ChirpStack dashboard → **API keys** (left menu, under the
tenant or global) → **Add API key**, named `admin-app`. Copy the token when shown; it
is shown once. In Vercel, on the admin project, set `CHIRPSTACK_API_URL` to
`https://lns.sensoqa.com` and `CHIRPSTACK_API_TOKEN` to the token, then redeploy.
With either unset, backfill is skipped and live readings are stored exactly as before.

**The poll by hand**, for a test or a one-off: device → Queue → Enqueue, FPort `1`,
unconfirmed, HEX `31` + start + end as 8-hex-digit unix seconds + `05` (seconds between
the frames of the answer). Verified on sensor 2, 2026-10-02: seven stored readings came
back in one fPort 2 frame.

**Known: the sensor's clock drifts.** Sensor 2's stored readings were stamped about six
minutes ahead of when they were received. These sensors set their clock from the
network at join and every ten days; six minutes in three weeks says that is not
happening, so check that the device profile allows the time request (ChirpStack answers
`DeviceTimeReq` by default) and watch the next datalog answer after a rejoin. Ingest
tolerates the drift (readings are matched by proximity), but a correct clock is better.

## Platform pulse

Once a minute the VPS tells Senso it is alive, and whether ChirpStack is
answering. The admin dashboard's **VPS watchdog** card turns red after ten
silent minutes. Same secret file as the alert scheduler; secret stays off the
command line by being read from the file inside the shell.

```cron
* * * * * . /etc/senso/alerts.env && \
  if curl -fsS --max-time 5 http://localhost:8080/ >/dev/null 2>&1; then CS=true; else CS=false; fi && \
  curl -fsS --max-time 15 -X POST \
    -H "Authorization: Bearer $CRON_SECRET" -H 'Content-Type: application/json' \
    -d "{\"chirpstack_ok\":$CS}" \
    https://admin.sensoqa.com/api/platform/pulse >/dev/null 2>&1
```

`localhost:8080` is the ChirpStack UI the Caddy proxy fronts; if it answers, the
container is up. The pulse is sent either way, with `chirpstack_ok` saying which,
so the card can tell "box down" from "ChirpStack down".

Verify after installing: the card on `admin.sensoqa.com/dashboard` should read
"VPS pulse: under a minute ago" and "ChirpStack: answering" within two minutes.

### The watchdog email

Nothing on this box sends it. Every five minutes `pg_cron` inside Supabase calls
`admin.sensoqa.com/api/platform/watchdog`, which reads the same stamps as the
card and emails `OPS_ALERT_EMAIL` **only when the level changes**: once when the
platform goes down or late, once when it recovers. Never a customer.

To test it end to end, silence the pulse for a quarter of an hour:

1. `crontab -e`, put a `#` in front of the pulse line, save.
2. Wait about fifteen minutes. The card turns red at ten; the watchdog notices
   on its next five-minute run. Exactly one email, subject
   "Senso platform is DOWN", should arrive.
3. Remove the `#`, save. Within ten minutes, one more email:
   "Senso platform has recovered".

If no email arrives, check in order: `OPS_ALERT_EMAIL` and the Resend variables
are set in Vercel; `select * from cron.job_run_details order by start_time desc
limit 5` shows the job running; `select status_code from net._http_response
order by created desc limit 5` is 200, not 401 (a 401 means the Vault
`cron_secret` does not match Vercel's `CRON_SECRET`).
