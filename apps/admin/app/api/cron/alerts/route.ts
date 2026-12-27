import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { isValidRecipient } from '@senso/recipients';
import { createAdminClient } from '@/lib/supabase/admin';
import { cronSecretOk } from '@/lib/cron-auth';
import { ALERTS_JOB_KEY, JOB_SENDER } from '@/lib/constants';
import { formatDevEui } from '@/lib/deveui-format';
import {
  assessPlatform,
  stampPlatform,
  PLATFORM_STATUS_COLUMNS,
  type PlatformStatusRow,
} from '@/lib/platform-status';
import { sendEmail, emailConfigured, type SendResult } from '@/lib/email/send';
import { retry, describeError } from '@/lib/retry';
import {
  alertEmailSubject,
  alertEmailText,
  alertEmailHtml,
  type AlertLine,
} from '@/lib/email/alert-email';

// The sender. Runs every 5 minutes and does one thing: delivers what the
// database says is due.
//
// It decides nothing. Threshold breaches are judged by the trigger that stores
// the reading; silent sensors are found by `sweep_offline_sensors()` on a
// pg_cron schedule inside Postgres (20260910_alerting_v2_cutover.sql). Both
// happen whether or not this route ever runs. Until 2026-09-10 the sweep lived
// here and inferred silence from a readings query whose failure looked exactly
// like a silent fleet; that is why it moved.
//
// Delivery deliberately does not live in ingest: that is the hot path writing
// the compliance record, and if Resend is slow or down, readings would slow or
// fail with it. Storing a reading must never depend on an email going out.
//
// Driven by cron on the ChirpStack VPS rather than Vercel Cron, which on the
// Hobby plan cannot run more often than once a day. The endpoint authenticates
// by bearer token and does not care who calls it; phase 5 moves the schedule
// into the database. See network-server/README.md for the crontab entry.

/** Not a user-facing route; never prerender it. */
export const dynamic = 'force-dynamic';

/** How many alerts one run will send for, so a backlog cannot run past the
 *  platform's function timeout and leave every claim on a stale lease. */
const MAX_ALERTS_PER_RUN = 100;

type ClaimedAlert = {
  id: string;
  // Only these two can be claimed. `gateway_offline` still exists in the enum
  // for history, but nothing raises it and the open ones were closed by
  // 20260902_retire_gateway_alerts.sql, so none can reach the sender.
  kind: 'threshold' | 'sensor_offline';
  alert_config_id: string | null;
  reading_id: string | null;
  sensor_id: string | null;
  triggered_at: string;
  notify_count: number;
};

export async function GET(request: Request) {
  if (!cronSecretOk(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const admin = createAdminClient();

  // One job, one row in job_runs. A throw is recorded rather than surfaced, so
  // the heartbeat below still stamps and the watchdog sees a completed run
  // with ok = false rather than a missing one.
  const result = await runJob(admin, JOB_SENDER, () => sendDueAlerts(admin));

  // Stamped last, and only on the way out, so it means "a run completed" rather
  // than "a run started". A run that throws never reaches this line, which is
  // what lets the watchdog tell a stopped scheduler from a broken one — both
  // leave the stamp stale.
  //
  // Deliberately stamped even when there was nothing to do: an idle sweep is
  // still proof the scheduler is alive, and that is the whole signal.
  //
  // Kept through phase 4: the daily health check still reads this row. The
  // durable record is job_runs, written above.
  const { error: heartbeatError } = await admin
    .from('job_heartbeats')
    .upsert(
      { job: ALERTS_JOB_KEY, last_run_at: new Date().toISOString(), detail: result },
      { onConflict: 'job' },
    );

  // Logged, not fatal. Failing the run because the bookkeeping failed would turn
  // a monitoring problem into an alerting outage, which is backwards.
  if (heartbeatError) {
    console.error('[alerts] heartbeat write failed', heartbeatError);
  }

  return NextResponse.json(result);
}

// ── Bookkeeping ─────────────────────────────────────────────────────────────

/** What a job hands back: its counts, and whether it did what it set out to. */
type JobOutcome = Record<string, unknown> & { ok: boolean };

/**
 * Runs one job and appends the outcome to job_runs, then stamps
 * platform_status if it went well. A job that throws is recorded as failed
 * with the message, and the throw is swallowed.
 *
 * The record is written after the run rather than opened before it, so one
 * insert covers it. The cost is that a run killed by the platform's timeout
 * leaves no row; the stale platform_status stamp is what shows that case.
 */
async function runJob(
  admin: ReturnType<typeof createAdminClient>,
  job: typeof JOB_SENDER,
  run: () => Promise<JobOutcome>,
): Promise<Record<string, unknown>> {
  const startedAt = new Date().toISOString();
  let outcome: JobOutcome;
  try {
    outcome = await run();
  } catch (error) {
    console.error(`[alerts] ${job} threw`, error);
    outcome = { ok: false, error: error instanceof Error ? error.message : String(error) };
  }

  const { ok, ...detail } = outcome;
  const finishedAt = new Date().toISOString();

  const { error: runError } = await admin
    .from('job_runs')
    .insert({ job, started_at: startedAt, finished_at: finishedAt, ok, detail });
  if (runError) console.error(`[alerts] could not record ${job} run`, runError);

  if (ok) {
    await stampPlatform(admin, { sender_last_ok_at: finishedAt });
  }

  return detail;
}

// ── Send what is due ────────────────────────────────────────────────────────

async function sendDueAlerts(admin: ReturnType<typeof createAdminClient>): Promise<JobOutcome> {
  // Hold while the platform is down. Every alert open at that moment is either
  // about to be closed by readings resuming, or a real problem that has been
  // masked by ours — and either way it must not be the customer's first news of
  // an outage on Senso's side. The same rule the SQL sweep applies, read from
  // the same row. A run that holds is still a completed run: ok, nothing sent,
  // and it says why.
  //
  // Retried: the Vercel → Supabase path drops a request now and then, and a
  // dropped read must cost one retry, not a whole run.
  const { data: status, error: statusError, attempts: statusAttempts } = await retry(
    'platform_status read',
    () => admin.from('platform_status').select(PLATFORM_STATUS_COLUMNS).eq('id', true).maybeSingle(),
  );
  if (statusError) {
    // Cannot tell up from down. Holding is the safe direction: a late email is
    // recoverable, an email about our own outage is not.
    return { ok: false, claimed: 0, emailed: 0, failed: 0, error: 'status_unreadable', cause: describeError(statusError) };
  }
  if (assessPlatform((status as PlatformStatusRow | null) ?? null).level === 'down') {
    return { ok: true, claimed: 0, emailed: 0, failed: 0, held: 'platform_down' };
  }

  // Claiming is a database function because PostgREST cannot express row
  // locking, and `for update skip locked` is what stops two overlapping runs
  // sending the same alert twice. Safe to retry: a claim that succeeded on the
  // server but whose answer was lost simply leaves a lease that expires.
  const { data: claimed, error: claimError, attempts: claimAttempts } = await retry(
    'claim_due_alerts',
    () => admin.rpc('claim_due_alerts', { p_limit: MAX_ALERTS_PER_RUN, p_lease_seconds: 300 }),
  );

  if (claimError) {
    return { ok: false, claimed: 0, emailed: 0, failed: 0, error: 'claim_failed', cause: describeError(claimError) };
  }

  // Worth a line in the ledger when a request had to be repeated: it is how the
  // drop rate stays visible after the retries have hidden its cost.
  const retried = Math.max(statusAttempts, claimAttempts) - 1;

  const alerts = (claimed ?? []) as ClaimedAlert[];
  if (alerts.length === 0) return { ok: true, claimed: 0, emailed: 0, failed: 0, ...(retried ? { retried } : {}) };

  // Nothing can be delivered, so release every claim rather than counting sends
  // that never happened. The run itself did not do its job, and says so.
  if (!emailConfigured()) {
    console.error('[alerts] email is not configured; releasing claims');
    await admin.rpc('release_alert_claims', { p_ids: alerts.map((a) => a.id) });
    return { ok: false, claimed: alerts.length, emailed: 0, failed: alerts.length, error: 'email_not_configured' };
  }

  // A context read that fails throws: the run is recorded as failed, every
  // claim's lease expires, and the next run tries again. Before 2026-12-27
  // the errors were discarded, so a dropped `customers` read looked like
  // customers with no recipients and the batch was marked sent unsent.
  const context = await loadContext(admin, alerts);

  // One email per customer per branch, listing everything open there. This is
  // what makes gateway rollup unnecessary: a dark site raises one alert per
  // silent sensor and they arrive as a single email naming each of them. A
  // branch with its own recipients is told alone; one without shares the
  // account list, and two such branches still get separate emails, each
  // naming its site.
  const byBranch = new Map<string, ClaimedAlert[]>();
  const unresolved: string[] = [];
  for (const alert of alerts) {
    const branchId = context.branchIdByAlert.get(alert.id);
    if (!branchId) {
      unresolved.push(alert.id);
      continue;
    }
    byBranch.set(branchId, [...(byBranch.get(branchId) ?? []), alert]);
  }
  // An alert whose sensor or config is gone cannot be delivered; it is
  // closed at the end of the run (see below), with the ids logged here.
  if (unresolved.length > 0) {
    console.error('[alerts] alerts with no sensor to attribute them to; closing', { ids: unresolved });
  }

  const sentIds: string[] = [];
  const failedIds: string[] = [];

  // Each branch's alerts are marked as soon as its email is accepted, not at
  // the end of the loop: a run cut short by the platform's timeout then
  // loses at most the one email in flight, rather than re-sending every
  // email that went before it when the leases expire.
  // A mark that fails after its retries leaves a sent alert on a lease that
  // expires; the run is reported failed so the watchdog sees it, and the
  // next attempt carries the same idempotency key, so Resend answers with
  // the first result rather than a second email.
  let markFailed = false;
  const markSent = async (ids: string[]) => {
    const { error } = await retry('mark_alerts_notified', () => admin.rpc('mark_alerts_notified', { p_ids: ids }));
    if (error) {
      markFailed = true;
      return;
    }
    sentIds.push(...ids);
  };

  for (const [branchId, customerAlerts] of byBranch) {
    const alertIds = customerAlerts.map((a) => a.id);
    const branch = context.branches.get(branchId);
    const customerId = branch?.customer_id;
    const customer = customerId ? context.customers.get(customerId) : undefined;
    // The lists are constrained in the database; the filter is the sender's
    // own guarantee that nothing but a plain address ever reaches Resend.
    const recipients = (context.recipientsByBranch.get(branchId) ?? []).filter(isValidRecipient);

    // A branch whose customer row is missing cannot be attributed to anyone;
    // it joins the unresolved set below rather than being counted as sent.
    if (!customer || !customerId) {
      unresolved.push(...alertIds);
      continue;
    }

    // No recipients is a configuration state, not a failure. Counting the send
    // stops it being retried every five minutes forever — but it is written
    // down: a customer nobody is emailing about a breach must be findable.
    if (recipients.length === 0) {
      console.error('[alerts] no recipients configured; alert counted as sent', { customerId, branchId, alerts: alertIds.length });
      const { error: ledgerError } = await admin.from('alert_notifications').insert({
        customer_id: customerId,
        alert_ids: alertIds,
        recipients: [],
        attempted_at: new Date().toISOString(),
        status: 'skipped',
        error: 'no_recipients',
      });
      if (ledgerError) console.error('[alerts] could not record the skipped notification', ledgerError);
      await markSent(alertIds);
      continue;
    }

    // One branch's failure must not stop the others: an email that cannot be
    // built or sent releases its own alerts and the loop goes on.
    let result: SendResult;
    try {
      const lines: AlertLine[] = customerAlerts.map((alert) => ({
        kind: alert.kind,
        subject: context.subjectByAlert.get(alert.id) ?? 'Sensor',
        deviceId: formatDevEui(context.hardwareIdByAlert.get(alert.id)),
        reading: context.readingByAlert.get(alert.id) ?? null,
        range: context.rangeByAlert.get(alert.id) ?? null,
        triggeredAt: alert.triggered_at,
        notifyCount: alert.notify_count,
      }));

      const payload = {
        customerName: customer.name,
        // Named only when the customer has more than one branch to tell apart.
        branchName: context.branchNameByAlert.get(customerAlerts[0].id) ?? null,
        // Explicit, from the customer's own row. This process runs in UTC.
        timezone: customer.timezone,
        alerts: lines,
        appUrl: process.env.CUSTOMER_APP_URL ?? 'https://sensoqa.com',
      };

      const subject = alertEmailSubject(lines, customer.name, payload.branchName);
      const text = alertEmailText(payload);
      result = await sendEmail({
        to: recipients,
        subject,
        text,
        html: alertEmailHtml(payload),
        // The same alerts at the same reminder step with the same words are
        // the same email: if Resend accepted it but the answer was lost, the
        // retry is a no-op on their side instead of a second copy. The words
        // are part of the key because Resend refuses a reused key with a
        // different body, and a renamed sensor changes the body.
        idempotencyKey: notificationKey(customerAlerts, recipients, subject, text),
      });
    } catch (error) {
      console.error('[alerts] could not build the email for a branch', { branchId, error: describeError(error as Error) });
      result = { ok: false, error: 'build_failed' };
    }

    if (result.ok) {
      await markSent(alertIds);
    } else {
      failedIds.push(...alertIds);
    }

    // The compliance record of the attempt: who was told, at which addresses,
    // and whether the provider took it. Written whether or not it went, and its
    // own failure is logged rather than allowed to undo a send that happened.
    const attemptedAt = new Date().toISOString();
    const { error: ledgerError } = await admin.from('alert_notifications').insert({
      customer_id: customerId,
      alert_ids: alertIds,
      recipients,
      attempted_at: attemptedAt,
      status: result.ok ? 'sent' : 'failed',
      provider_id: result.ok ? result.id ?? null : null,
      error: result.ok ? null : result.error ?? null,
    });
    if (ledgerError) console.error('[alerts] could not record notification', ledgerError);
    if (result.ok) await stampPlatform(admin, { last_customer_email_at: attemptedAt });
  }

  // Only successful sends advance the schedule. Failures release their lease so
  // the next run retries, rather than silently consuming a reminder.
  if (failedIds.length > 0) {
    await retry('release_alert_claims', () => admin.rpc('release_alert_claims', { p_ids: failedIds }));
  }

  // An alert that cannot be attributed to a sensor and customer can never be
  // delivered; releasing it would only re-claim it every run. It is closed,
  // with the ids in the log for whoever wants to know why.
  if (unresolved.length > 0) {
    const { error: closeError } = await retry('close unresolved alerts', () =>
      admin.from('alert_logs').update({ is_resolved: true, resolved_at: new Date().toISOString() }).in('id', unresolved));
    if (closeError) console.error('[alerts] could not close unresolved alerts', closeError);
  }

  // A run with failed sends did not do its job, and says so: `ok` is what
  // stamps sender_last_ok_at, and that stamp going stale is how the watchdog
  // learns that emails are not leaving. A run that sends nothing because
  // nothing was due is fine; a run that could not send what was due is not.
  return {
    ok: failedIds.length === 0 && !markFailed, claimed: alerts.length, emailed: sentIds.length, failed: failedIds.length,
    ...(markFailed ? { markFailed: true } : {}),
    ...(unresolved.length ? { unresolved: unresolved.length } : {}),
    ...(retried ? { retried } : {}),
  };
}

/** The identity of one email: which alerts at which reminder step, to whom,
 *  saying what. A repeat with all four the same is the same send, and the
 *  provider answers it with the first result. */
function notificationKey(alerts: ClaimedAlert[], recipients: string[], subject: string, text: string): string {
  const parts = alerts.map((a) => `${a.id}:${a.notify_count}`).sort().join('|');
  return createHash('sha256').update(parts).update('\n').update(recipients.join(',')).update('\n').update(subject).update('\n').update(text).digest('hex');
}

// ── Context lookup ──────────────────────────────────────────────────────────
//
// Resolves each claimed alert to the branch and customer it belongs to and the
// details the email needs. Batched by id rather than queried per alert.

async function loadContext(
  admin: ReturnType<typeof createAdminClient>,
  alerts: ClaimedAlert[],
) {
  const configIds = alerts.map((a) => a.alert_config_id).filter(Boolean) as string[];
  const readingIds = alerts.map((a) => a.reading_id).filter(Boolean) as string[];
  const directSensorIds = alerts.map((a) => a.sensor_id).filter(Boolean) as string[];

  // Every lookup is retried, and a lookup that still fails throws: the maps
  // below must be complete or absent, never silently partial.
  const configsRes = configIds.length
    ? await retry('alert_configs read', () =>
        admin.from('alert_configs').select('id, sensor_id, type, threshold').in('id', configIds))
    : { data: [], error: null };
  if (configsRes.error) throw new Error(`alert_configs read: ${describeError(configsRes.error)}`);
  const readingsRes = readingIds.length
    ? await retry('readings read', () =>
        admin.from('readings').select('id, temperature').in('id', readingIds))
    : { data: [], error: null };
  if (readingsRes.error) throw new Error(`readings read: ${describeError(readingsRes.error)}`);

  const configs = new Map(
    ((configsRes.data ?? []) as { id: string; sensor_id: string; type: string; threshold: number }[])
      .map((c) => [c.id, c]),
  );
  const readings = new Map(
    ((readingsRes.data ?? []) as { id: string; temperature: number }[]).map((r) => [r.id, r]),
  );
  const sensorIds = [
    ...new Set([...directSensorIds, ...[...configs.values()].map((c) => c.sensor_id)]),
  ];
  const sensorsRes = sensorIds.length
    ? await retry('sensors read', () =>
        admin
          .from('sensors')
          .select('id, name, hardware_id, gateway_id, gateways!inner (customer_id, branch_id)')
          .in('id', sensorIds))
    : { data: [], error: null };
  if (sensorsRes.error) throw new Error(`sensors read: ${describeError(sensorsRes.error)}`);

  const sensors = new Map(
    ((sensorsRes.data ?? []) as unknown as {
      id: string; name: string; hardware_id: string | null;
      gateways: { customer_id: string; branch_id: string };
    }[]).map((s) => [s.id, s]),
  );

  const customerIds = [...new Set([...sensors.values()].map((s) => s.gateways.customer_id))];

  // Every branch of every customer involved, not only the ones with alerts:
  // whether a branch is named in the email depends on how many the customer has.
  const customersRes = customerIds.length
    ? await retry('customers read', () =>
        admin.from('customers').select('id, name, timezone, alert_recipients').in('id', customerIds))
    : { data: [], error: null };
  if (customersRes.error) throw new Error(`customers read: ${describeError(customersRes.error)}`);
  const branchesRes = customerIds.length
    ? await retry('branches read', () =>
        admin.from('branches').select('id, customer_id, name, alert_recipients').in('customer_id', customerIds))
    : { data: [], error: null };
  if (branchesRes.error) throw new Error(`branches read: ${describeError(branchesRes.error)}`);
  const customerRows = customersRes.data;
  const branchRows = branchesRes.data;

  const customers = new Map(
    ((customerRows ?? []) as {
      id: string; name: string; timezone: string; alert_recipients: unknown;
    }[]).map((c) => [c.id, c]),
  );
  const branches = new Map(
    ((branchRows ?? []) as {
      id: string; customer_id: string; name: string; alert_recipients: unknown;
    }[]).map((b) => [b.id, b]),
  );
  const branchCountByCustomer = new Map<string, number>();
  for (const b of branches.values()) {
    branchCountByCustomer.set(b.customer_id, (branchCountByCustomer.get(b.customer_id) ?? 0) + 1);
  }

  // One list per customer: `customers.alert_recipients`.
  //
  // There used to be a second, per-sensor list unioned into this one. It promised
  // per-fridge routing it could not deliver — a union can only add people, never
  // narrow, and one email covers every alert open for a customer, so anyone added
  // to one sensor received the others anyway.
  //
  // It also made recipients depend on timing. Per-sensor lists were loaded only
  // for alerts carrying an alert_config_id, so an offline alert (which has none)
  // reached the account list alone — unless a threshold alert for the same
  // customer happened to be claimed in the same five-minute run, which pulled
  // that sensor's list in too. Same alert, different recipients, decided by what
  // else broke at that moment. Worst case, a customer with addresses only on
  // sensors and none on the account was emailed by nobody, and the send counted
  // as done.
  //
  // A single list resolved per customer cannot vary with batch composition, so
  // collapsing the two *is* the fix, not a step towards it.
  //
  // Branches (2026-09-24) add one level, and keep that property: the list
  // for a branch is the account list plus the branch's own, both resolved
  // from their rows alone. An "all branches" address hears about every
  // branch; a branch address hears about its branch; nothing depends on what
  // else is open. A customer who never touches branches is emailed exactly
  // as before.
  const asList = (value: unknown): string[] =>
    Array.isArray(value) ? [...new Set((value as string[]).map((e) => e.toLowerCase()))] : [];
  const recipientsByBranch = new Map<string, string[]>();
  for (const [id, branch] of branches) {
    recipientsByBranch.set(id, [...new Set([
      ...asList(customers.get(branch.customer_id)?.alert_recipients),
      ...asList(branch.alert_recipients),
    ])]);
  }

  const branchIdByAlert = new Map<string, string>();
  const branchNameByAlert = new Map<string, string>();
  const subjectByAlert = new Map<string, string>();
  const hardwareIdByAlert = new Map<string, string | null>();
  const readingByAlert = new Map<string, string | null>();
  const rangeByAlert = new Map<string, string | null>();

  for (const alert of alerts) {
    const sensorId =
      alert.sensor_id ??
      (alert.alert_config_id ? configs.get(alert.alert_config_id)?.sensor_id : undefined);
    if (!sensorId) continue;
    const sensor = sensors.get(sensorId);
    if (!sensor) continue;

    branchIdByAlert.set(alert.id, sensor.gateways.branch_id);
    const branch = branches.get(sensor.gateways.branch_id);
    if (branch && (branchCountByCustomer.get(branch.customer_id) ?? 0) > 1) {
      branchNameByAlert.set(alert.id, branch.name);
    }
    subjectByAlert.set(alert.id, sensor.name);
    hardwareIdByAlert.set(alert.id, sensor.hardware_id);

    if (alert.kind === 'threshold' && alert.reading_id) {
      const reading = readings.get(alert.reading_id);
      if (reading) readingByAlert.set(alert.id, `${reading.temperature.toFixed(1)}°C`);

      // Both bounds for the sensor, so the email says what range was broken and
      // not merely which single limit fired.
      const bounds = [...configs.values()].filter((c) => c.sensor_id === sensorId);
      const min = bounds.find((c) => c.type === 'min')?.threshold;
      const max = bounds.find((c) => c.type === 'max')?.threshold;
      if (min !== undefined && max !== undefined) {
        rangeByAlert.set(alert.id, `${min.toFixed(1)}°C – ${max.toFixed(1)}°C`);
      }
    }
  }

  return {
    customers,
    branches,
    recipientsByBranch,
    branchIdByAlert,
    branchNameByAlert,
    subjectByAlert,
    hardwareIdByAlert,
    readingByAlert,
    rangeByAlert,
  };
}
