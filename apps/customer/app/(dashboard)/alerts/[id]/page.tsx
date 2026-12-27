import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { Badge, Button, Card } from "@senso/ui";
import { createClient } from "@/lib/supabase/server";
import { rangeAt, DEFAULT_MIN_TEMP_C, DEFAULT_MAX_TEMP_C, type ThresholdVersion } from "@/lib/thresholds";
import { requireCustomer } from "@/lib/supabase/get-customer";
import { formatDateTimeLong, formatTemp } from "@/lib/temperature";
import { alertEpisode } from "@/lib/alert-episode";
import {
  ALERT_EPISODE_LEAD_MS,
  ALERT_EPISODE_MAX_POINTS,
  ALERT_EPISODE_FETCH_SLACK,
  ALERT_EPISODE_CONTEXT_READINGS,
} from "@/lib/constants";
import { TemperatureChart } from "@/components/alerts/TemperatureChart";
import { AlertComment } from "@/components/alerts/AlertComment";
import { OfflineAlertDetail } from "@/components/alerts/OfflineAlertDetail";
import { OFFLINE_ALERT_LAST_READINGS } from "@/lib/constants";
import { hasBranches } from "@/lib/branches";
import { canView, loadScope, siteOfGateway } from "@/lib/scope";

export default async function AlertDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const customer = await requireCustomer();

  const supabase = await createClient();

  const { data: alertLog } = await supabase
    .from("alert_logs")
    .select("id, kind, alert_config_id, sensor_id, triggered_at, is_resolved")
    .eq("id", id)
    .single();

  if (!alertLog) notFound();

  // The two kinds reach their sensor by different columns: a threshold alert
  // through its alert_config, an offline alert directly.
  const { data: alertConfig } = alertLog.alert_config_id
    ? await supabase
        .from("alert_configs")
        .select("id, sensor_id, type, threshold")
        .eq("id", alertLog.alert_config_id)
        .single()
    : { data: null };

  const sensorId = alertConfig?.sensor_id ?? alertLog.sensor_id;
  if (!sensorId) notFound();

  // Verify ownership: sensor must belong to a gateway owned by this customer
  const [{ data: sensor }, scope] = await Promise.all([
    supabase
      .from("sensors")
      .select("id, name, gateway_id, gateways!inner (customer_id, branch_id)")
      .eq("id", sensorId)
      .is("decommissioned_at", null)
      .single(),
    loadScope(supabase, customer),
  ]);

  const gw = sensor?.gateways as unknown as { customer_id: string; branch_id: string } | undefined;
  if (!sensor || !gw || !canView(scope, gw.customer_id)) notFound();

  // Named only when there is more than one site to tell apart.
  const site = scope.sites.find((s) => s.id === siteOfGateway(scope, gw));
  const branchName = hasBranches(scope.sites) ? site?.name ?? null : null;
  // For an owner login the site is the member account whose supervisor
  // writes the note; the comment card names it whatever the count.
  const readOnlyFor = scope.readOnly ? site?.name ?? null : null;

  // Shared by both kinds: the supervisor's note on this incident. An offline
  // sensor is exactly the sort of thing worth annotating — "battery replaced".
  const { data: comment } = await supabase
    .from("alert_comments")
    .select("body, created_at, updated_at")
    .eq("alert_log_id", id)
    .maybeSingle();

  const commentSection = (
    <AlertComment
      alertId={id}
      initialBody={comment?.body ?? null}
      createdAt={comment?.created_at ?? null}
      updatedAt={comment?.updated_at ?? null}
      timezone={customer.timezone}
      readOnlyFor={readOnlyFor}
    />
  );

  const backLink = (
    <Button asChild variant="ghost" size="sm" className="-ml-2">
      <Link href="/alerts">
        <ChevronLeft className="size-4" />
        Alerts
      </Link>
    </Button>
  );

  if (alertLog.kind === "sensor_offline") {
    // The readings that did arrive before the silence, newest first from the
    // database and reversed for display so the last one sits at the bottom.
    const { data: before } = await supabase
      .from("readings")
      .select("id, temperature, recorded_at")
      .eq("sensor_id", sensorId)
      .lte("recorded_at", alertLog.triggered_at)
      .order("recorded_at", { ascending: false })
      .limit(OFFLINE_ALERT_LAST_READINGS);

    return (
      <div>
        {backLink}
        <OfflineAlertDetail
          sensorName={sensor.name}
          branchName={branchName}
          since={alertLog.triggered_at}
          isResolved={alertLog.is_resolved}
          lastReadings={(before ?? [])
            .map((r) => ({ id: r.id, temperature: r.temperature, recordedAt: r.recorded_at }))
            .reverse()}
          timezone={customer.timezone}
        />
        {commentSection}
      </div>
    );
  }

  if (!alertConfig) notFound();

  // Both min and max thresholds for the chart, resolved to the versions that were
  // in force when the alert fired rather than to today's values — otherwise a
  // later threshold edit rewrites what this alert says triggered it.
  const { data: allConfigs } = await supabase
    .from("alert_configs")
    .select("type, threshold, alert_threshold_history (threshold, effective_from, effective_to)")
    .eq("sensor_id", alertConfig.sensor_id);

  const versions: ThresholdVersion[] = (allConfigs ?? []).flatMap((c) =>
    ((c.alert_threshold_history ?? []) as {
      threshold: number; effective_from: string; effective_to: string | null;
    }[]).map((v) => ({
      type: c.type as "min" | "max",
      threshold: v.threshold,
      effectiveFrom: v.effective_from,
      effectiveTo: v.effective_to,
    })),
  );

  const applied = rangeAt(versions, alertLog.triggered_at);
  const belowMin = (allConfigs ?? []).find((c) => c.type === "min");
  const aboveMax = (allConfigs ?? []).find((c) => c.type === "max");
  // Falls back to the current value only where no version covers the trigger
  // instant, which can only happen for alerts predating the history backfill.
  const minTemp = applied.min ?? belowMin?.threshold ?? DEFAULT_MIN_TEMP_C;
  const maxTemp = applied.max ?? aboveMax?.threshold ?? DEFAULT_MAX_TEMP_C;

  // Readings from a little before the alert onwards. Ascending with a limit
  // takes the start of the episode rather than an arbitrary slice of it, and
  // bounds the query for a breach that is still open and has no end yet.
  const alertTime = new Date(alertLog.triggered_at).getTime();
  const fetchFrom = new Date(alertTime - ALERT_EPISODE_LEAD_MS).toISOString();

  const { data: readings } = await supabase
    .from("readings")
    .select("id, temperature, recorded_at")
    .eq("sensor_id", alertConfig.sensor_id)
    .gte("recorded_at", fetchFrom)
    .order("recorded_at", { ascending: true })
    .limit(ALERT_EPISODE_MAX_POINTS + ALERT_EPISODE_FETCH_SLACK);

  const alertType: "max" | "min" =
    alertConfig.type === "max" ? "max" : "min";

  // Trim to the episode: the breaching run, plus a couple of in-range readings
  // either side of it. A fixed window showed twelve hours of unrelated readings
  // around a two-reading blip, and cut off any breach that outlasted it.
  const episode = alertEpisode(
    (readings ?? []).map((r) => ({ temperature: r.temperature, recordedAt: r.recorded_at })),
    alertLog.triggered_at,
    { min: minTemp, max: maxTemp },
    ALERT_EPISODE_CONTEXT_READINGS,
    ALERT_EPISODE_MAX_POINTS,
  );

  const nearestToTrigger = episode.readings.reduce<{ temperature: number; recordedAt: string } | null>(
    (best, r) => {
      if (!best) return r;
      const here = Math.abs(new Date(r.recordedAt).getTime() - alertTime);
      const bestGap = Math.abs(new Date(best.recordedAt).getTime() - alertTime);
      return here < bestGap ? r : best;
    },
    null,
  );
  const triggeringTemp = nearestToTrigger?.temperature;

  // Short "DD/MM, HH:MM" chart labels rendered in the customer's timezone
  const chartLabelFmt = new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: customer.timezone,
  });
  const chartData = episode.readings.map((r) => ({
    time: chartLabelFmt.format(new Date(r.recordedAt)),
    temp: r.temperature,
  }));

  return (
    <div>
      {backLink}

      <div className="mb-6 mt-4 flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">{sensor.name}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {branchName && <>{branchName}{" · "}</>}
            {alertType === "max" ? "Too high" : "Too low"}
            {triggeringTemp !== undefined && <> · {formatTemp(triggeringTemp)}</>}
            {" · "}{formatDateTimeLong(alertLog.triggered_at, customer.timezone)}
          </p>
        </div>
        {alertLog.is_resolved ? (
          <Badge variant="offline" dot className="shrink-0">Resolved</Badge>
        ) : (
          <Badge variant="alert" dot className="shrink-0">Active</Badge>
        )}
      </div>

      {chartData.length > 0 ? (
        <Card className="p-5">
          <p className="mb-4 text-sm font-medium text-muted-foreground">
            {episode.breachCount === 1
              ? "1 reading out of range"
              : `${episode.breachCount} readings out of range`}
            {" · "}
            {chartData.length} shown
          </p>
          <TemperatureChart
            data={chartData}
            minTemp={minTemp}
            maxTemp={maxTemp}
            alertType={alertType}
          />
          {episode.truncated && (
            <p className="mt-3 text-xs text-muted-foreground">
              The breach continues past the last reading shown. Reports carry the
              full series.
            </p>
          )}
        </Card>
      ) : (
        <div className="rounded-card border border-dashed px-6 py-10 text-center text-sm text-muted-foreground">
          No readings recorded around this alert.
        </div>
      )}

      {commentSection}
    </div>
  );
}
