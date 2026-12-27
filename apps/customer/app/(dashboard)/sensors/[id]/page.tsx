import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { requireCustomer } from "@/lib/supabase/get-customer";
import { SensorDetailClient } from "./SensorDetailClient";
import { AutoRefresh } from "@/components/auto-refresh";
import { isGatewayOnline, isSensorOnline } from "@senso/status";
import { effectiveRecipients, hasBranches, loadBranches } from "@/lib/branches";
import { canView, loadScope, siteOfGateway } from "@/lib/scope";
import type { Sensor, AlertConfig, Gateway, Reading } from "@senso/types";
import { DEFAULT_MIN_TEMP_C, DEFAULT_MAX_TEMP_C } from "@/lib/thresholds";

export default async function SensorDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const customer = await requireCustomer();

  const supabase = await createClient();

  const [{ data: sensorRow }, scope] = await Promise.all([
    supabase
      .from("sensors")
      .select("id, name, status, battery_level, hardware_id, commissioned_at, gateway_id, gateways!inner (id, name, is_online, firmware_version, last_seen_at, customer_id, branch_id)")
      .eq("id", id)
      .is("decommissioned_at", null)
      .single(),
    loadScope(supabase, customer),
  ]);

  if (!sensorRow) notFound();

  const gw = sensorRow.gateways as unknown as {
    id: string; name: string | null; is_online: boolean;
    firmware_version: string | null; last_seen_at: string | null; customer_id: string;
    branch_id: string;
  };

  if (!canView(scope, gw.customer_id)) notFound();

  // Named only when there is more than one site to tell apart: a branch, or
  // for an owner login the member account.
  const site = scope.sites.find((s) => s.id === siteOfGateway(scope, gw));
  const branchName = hasBranches(scope.sites) ? site?.name ?? null : null;
  // For an owner login the site is the member account, and the one that
  // manages this sensor: named on the read-only settings whatever the count.
  const managedBy = scope.readOnly ? site?.name ?? null : null;
  // The branch's own recipients apply whichever login is looking.
  const branches = await loadBranches(supabase, gw.customer_id);

  const [{ data: configRows }, { data: readingRows }, { data: customerData }] = await Promise.all([
    supabase.from("alert_configs").select("id, sensor_id, type, threshold, email_recipients").eq("sensor_id", id),
    supabase.from("readings").select("id, temperature, recorded_at, battery_v").eq("sensor_id", id).order("recorded_at", { ascending: false }).limit(10),
    supabase.from("customers").select("alert_recipients").eq("id", gw.customer_id).single(),
  ]);

  // Whether an alert raised for this sensor is still open. The detail page used
  // to judge purely on the current reading, so a recovered-but-unacknowledged
  // incident showed as a clean "Online" here while the dashboard said "Alert".
  const configIds = (configRows ?? []).map((c) => c.id);
  const { data: openAlerts } = configIds.length > 0
    ? await supabase
        .from("alert_logs")
        .select("id")
        .in("alert_config_id", configIds)
        .eq("is_resolved", false)
        .limit(1)
    : { data: [] as { id: string }[] };
  const hasOpenAlert = (openAlerts ?? []).length > 0;

  const belowMin = (configRows ?? []).find((c) => c.type === "min");
  const aboveMax = (configRows ?? []).find((c) => c.type === "max");

  const sensor: Sensor = {
    id: sensorRow.id,
    gatewayId: sensorRow.gateway_id,
    customerId: gw.customer_id,
    name: sensorRow.name,
    status: isSensorOnline(sensorRow.status, readingRows?.[0]?.recorded_at) ? "online" : "offline",
    batteryLevel: sensorRow.battery_level ?? undefined,
    commissionedAt: sensorRow.commissioned_at,
    hardwareId: sensorRow.hardware_id,
    lastReading: readingRows?.[0]
      ? { id: readingRows[0].id, sensorId: id, temperature: readingRows[0].temperature, recordedAt: readingRows[0].recorded_at }
      : undefined,
  };

  const config: AlertConfig = {
    id: configRows?.[0]?.id ?? `${id}-config`,
    sensorId: id,
    minTemp: belowMin?.threshold ?? DEFAULT_MIN_TEMP_C,
    maxTemp: aboveMax?.threshold ?? DEFAULT_MAX_TEMP_C,
    emailRecipients: Array.isArray(configRows?.[0]?.email_recipients)
      ? (configRows![0].email_recipients as string[])
      : [],
  };

  const gateway: Gateway = {
    id: gw.id,
    customerId: gw.customer_id,
    name: gw.name ?? "Gateway",
    status: isGatewayOnline(gw.is_online, gw.last_seen_at) ? "online" : "offline",
    lastSeen: gw.last_seen_at ?? new Date().toISOString(),
    firmwareVersion: gw.firmware_version ?? "—",
  };

  // Who is emailed about this sensor: the account list plus the branch's own.
  const accountRecipients = effectiveRecipients(
    branches.find((b) => b.id === gw.branch_id),
    (customerData?.alert_recipients as string[]) ?? [],
  );

  const recentReadings: Reading[] = (readingRows ?? [])
    .map((r) => ({ id: r.id, sensorId: id, temperature: r.temperature, recordedAt: r.recorded_at }))
    .reverse();

  return (
    <>
      <AutoRefresh />
      <SensorDetailClient
        sensor={sensor}
        config={config}
        gateway={gateway}
        branchName={branchName}
        managedBy={managedBy}
        accountRecipients={accountRecipients}
        recentReadings={recentReadings}
        timezone={customer.timezone}
        batteryVolts={readingRows?.[0]?.battery_v ?? null}
        hardwareId={sensorRow.hardware_id}
        hasOpenAlert={hasOpenAlert}
      />
    </>
  );
}
