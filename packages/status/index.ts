// Freshness-based online/offline detection. A gateway or sensor that goes
// silent (loses power, hangs, drops network) never sends an explicit offline
// signal, so we treat stale data as offline based on how long it's been quiet.

// Sensors transmit every 15 min; 35 min of silence (a whole missed reading plus
// margin) means offline.
export const SENSOR_STALE_MS = 35 * 60 * 1000;

// Gateways are stamped alive by the uplinks they relay, so their liveness rides
// on the same 15-min cadence and needs the same tolerance.
//
// This was 5 min when the Pi ran `heartbeat.sh` every 60s. LoRaWAN gateways don't
// run our software — they only forward packets — so that dedicated pulse is gone.
// Leaving the threshold at 5 min would flag every gateway offline between uplinks.
//
// The cost is honest: a genuinely dead gateway now takes ~35 min to show up
// instead of ~5. The better fix is to read gateway state from ChirpStack's own
// gateway API (it tracks its own stats interval, currently 30s) rather than
// inferring it from uplinks — see MIGRATION.md.
export const GATEWAY_STALE_MS = SENSOR_STALE_MS;

export function isGatewayOnline(
  isOnline: boolean,
  lastSeenAt: string | null,
  now: number = Date.now(),
): boolean {
  if (!isOnline || !lastSeenAt) return false;
  return now - new Date(lastSeenAt).getTime() <= GATEWAY_STALE_MS;
}

export function isSensorOnline(
  status: string,
  lastReadingAt: string | null | undefined,
  now: number = Date.now(),
): boolean {
  if (status === "offline" || !lastReadingAt) return false;
  return now - new Date(lastReadingAt).getTime() <= SENSOR_STALE_MS;
}

// ── Battery ────────────────────────────────────────────────────────────────
//
// Reported as volts (`BatV`) on every uplink — not as a percentage, and
// deliberately not converted into one. The LHT65N runs a CR17450 Li-MnO2 cell,
// whose discharge curve is nearly flat: it sits close to its nominal voltage for
// most of its life and then falls away quickly near the end. A linear
// volts-to-percent mapping would therefore read ~100% for a year or more and
// then collapse within weeks — a number precise enough to be trusted and wrong
// enough to plan swap visits around.
//
// Three coarse tiers are honest about what the voltage can actually tell us.
// Thresholds are from Dragino's guidance (~2.6 V is their replace point); revisit
// them once we have months of real discharge curves from our own fleet.

export const BATTERY_GOOD_V = 3.0;
export const BATTERY_LOW_V = 2.7;

export type BatteryTier = "good" | "low" | "critical";

export function batteryTier(volts: number | null | undefined): BatteryTier | null {
  if (volts === null || volts === undefined || !Number.isFinite(volts)) return null;
  if (volts >= BATTERY_GOOD_V) return "good";
  if (volts >= BATTERY_LOW_V) return "low";
  return "critical";
}

// ── Reading freshness ──────────────────────────────────────────────────────
//
// Sensors report every 15 minutes. A reading older than two intervals means
// one has been missed: not yet offline (see SENSOR_STALE_MS), but worth a
// second look, and the dashboard tints the "updated" line to say so.
export const SENSOR_REPORT_INTERVAL_MS = 15 * 60 * 1000;
export const READING_STALE_WARN_MS = 2 * SENSOR_REPORT_INTERVAL_MS;

/** "40 seconds ago", "6 minutes ago", "3 hours ago", "2 days ago", or "never". */
export function formatAgo(at: string | null | undefined, now: number = Date.now()): string {
  if (!at) return "never";
  const t = new Date(at).getTime();
  if (!Number.isFinite(t)) return "never";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return `${s} second${s === 1 ? "" : "s"} ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"} ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} hour${h === 1 ? "" : "s"} ago`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? "" : "s"} ago`;
}

// ── Network name ───────────────────────────────────────────────────────────
//
// The name a device carries on the network server, and the ID the office
// and the customer read off it: a fixed label for the physical unit, for
// its whole life and every customer it serves. Mechanical on purpose: the
// last four characters of the EUI, readable off the label, unique in
// practice, and never in need of an update when the device moves. Upper
// case, as labels print it. What the fridge *is* ("Walk-in fridge") is the
// Senso-side name, chosen at install and the customer's to change.
// Decided 2026-10-02.

const EUI_TAIL = 4;

export function networkName(kind: "gateway" | "sensor", eui: string): string {
  return `${kind === "gateway" ? "G" : "S"}-${eui.slice(-EUI_TAIL).toUpperCase()}`;
}

/** One day, for "last 24 hours" windows. */
export const DAY_MS = 24 * 60 * 60 * 1000;

/** The longest sensor name either site accepts; the database enforces the
 *  same (sensors_name_length, 20261227_customer_write_guards.sql). */
export const SENSOR_NAME_MAX_LENGTH = 60;

/** How long a threshold breach must last before the first email and before
 *  a report calls it a breach: three reporting intervals. Per customer in
 *  `customers.alert_grace_minutes`; this is the default and the fallback. */
export const ALERT_GRACE_DEFAULT_MIN = 3 * (SENSOR_REPORT_INTERVAL_MS / 60_000);
