// Everything the dashboard shows, for one login. The clock is taken once
// here and returned, so every relative figure on the page agrees and the
// page component stays pure.

import type { SupabaseClient } from "@supabase/supabase-js";
import { isGatewayOnline, isSensorOnline, DAY_MS } from "@senso/status";
import { ALL_BRANCHES, BRANCH_PARAM, groupByBranch, hasBranches, selectedBranch, sortBranchesByAttention, type BranchTally } from "@/lib/branches";
import { loadScope, siteOfGateway, type Site, type ViewScope } from "@/lib/scope";
import type { CustomerRecord } from "@/lib/supabase/get-customer";
import type { Sensor, AlertConfig } from "@senso/types";
import { DEFAULT_MIN_TEMP_C, DEFAULT_MAX_TEMP_C } from "@/lib/thresholds";

export type DashboardData = {
  now: number;
  scope: ViewScope;
  branches: Site[];
  multiBranch: boolean;
  /** The chosen site id, or ALL_BRANCHES. */
  branch: string;
  gatewayCount: number;
  gatewaysOnline: number;
  sensorCount: number;
  onlineCount: number;
  offlineCount: number;
  pendingCount: number;
  recentAlertCount: number;
  sensors: Sensor[];
  configBySensor: Map<string, AlertConfig>;
  activeAlertSensorIds: Set<string>;
  branchGroups: { branch: Site; items: Sensor[]; tally: BranchTally }[];
  /** Suspended member accounts, for an owner login: shown blurred, no data. */
  suspendedSites: Site[];
};

export async function loadDashboard(
  supabase: SupabaseClient,
  customer: CustomerRecord,
  params: Record<string, string | string[] | undefined>,
  now: number = Date.now(),
): Promise<DashboardData> {
  const gatewaysOf = (customerIds: string[]) => supabase
    .from("gateways")
    .select("id, name, customer_id, branch_id, is_online, last_seen_at, sensors (id, name, status, battery_level, decommissioned_at, commissioned_at, hardware_id, last_reading_id, last_reading_at, last_temperature)")
    .in("customer_id", customerIds)
    .is("decommissioned_at", null);
  // An ordinary account reads its own devices, so the gateways do not wait
  // for the scope; a group's depend on which members the scope resolves.
  const [scope, ownGateways] = await Promise.all([
    loadScope(supabase, customer),
    customer.is_group ? null : gatewaysOf([customer.id]),
  ]);
  const { data: allGateways } = ownGateways ?? await gatewaysOf(scope.customerIds);
  const branches = scope.sites;
  const multiBranch = hasBranches(branches);
  const branch = selectedBranch(params[BRANCH_PARAM], branches);
  // Everything below is scoped to the chosen site, the summary bar included.
  const gateways = (allGateways ?? []).filter((g) => branch === ALL_BRANCHES || siteOfGateway(scope, g) === branch);

  // Retired sensors keep their readings for the compliance record but must not
  // appear as live devices.
  const allSensors = (gateways ?? []).flatMap(
    (g) => (g.sensors ?? [])
      .filter((s: { decommissioned_at: string | null }) => s.decommissioned_at === null)
      .map((s: {
        id: string;
        name: string;
        status: string;
        battery_level: number | null;
        commissioned_at: string | null;
        hardware_id: string | null;
        last_reading_id: string | null;
        last_reading_at: string | null;
        last_temperature: number | string | null;
      }) => ({
        ...s,
        gatewayId: g.id,
        customerId: g.customer_id,
        branchId: siteOfGateway(scope, g),
      })),
  );
  const sensorIds = allSensors.map((s) => s.id);

  // alert_configs link alert_logs to sensors
  const { data: allAlertConfigs } = sensorIds.length > 0
    ? await supabase.from("alert_configs").select("id, sensor_id, type, threshold, email_recipients").in("sensor_id", sensorIds)
    : { data: [] as { id: string; sensor_id: string; type: string; threshold: number; email_recipients: string[] | null }[] };

  const alertConfigIds = (allAlertConfigs ?? []).map((c) => c.id);
  const configToSensor = new Map((allAlertConfigs ?? []).map((c) => [c.id, c.sensor_id]));

  // Both kinds of alert: a threshold alert points at its config, an offline
  // alert at its sensor. Counting only the first kind left a site with seven
  // silent fridges showing "Alerts: 0".
  type AlertLogRef = { alert_config_id: string | null; sensor_id: string | null };
  const alertFilter = [
    alertConfigIds.length > 0 ? `alert_config_id.in.(${alertConfigIds.join(",")})` : null,
    sensorIds.length > 0 ? `sensor_id.in.(${sensorIds.join(",")})` : null,
  ].filter(Boolean).join(",");
  const [{ data: activeAlertLogs }, { data: recentAlertLogs }] =
    await Promise.all([
      alertFilter
        ? supabase.from("alert_logs").select("alert_config_id, sensor_id").or(alertFilter).eq("is_resolved", false)
        : { data: [] as AlertLogRef[] },
      alertFilter
        ? supabase.from("alert_logs").select("alert_config_id, sensor_id").or(alertFilter).gte("triggered_at", new Date(now - DAY_MS).toISOString())
        : { data: [] as AlertLogRef[] },
    ]);

  // Last reading per sensor, from the snapshot the ingest trigger keeps on
  // the sensor row (20260910_sensor_snapshot.sql). The dashboard used to
  // fetch it from `readings` sorted newest-first across every sensor, which
  // made the row policy run once per stored reading: after two months of
  // one customer's data that query took nine seconds, past the eight-second
  // limit, and every sensor showed offline with no temperature. The
  // snapshot is one row per sensor and never grows.
  const lastReadingBySensor = new Map<string, { id: string; temperature: number; recorded_at: string }>();
  for (const s of allSensors) {
    if (s.last_reading_id && s.last_reading_at && s.last_temperature !== null) {
      lastReadingBySensor.set(s.id, { id: s.last_reading_id, temperature: Number(s.last_temperature), recorded_at: s.last_reading_at });
    }
  }

  // Active alert sensor IDs (via config mapping)
  const sensorOfAlert = (a: AlertLogRef) => a.sensor_id ?? (a.alert_config_id ? configToSensor.get(a.alert_config_id) : undefined);
  const activeAlertSensorIds = new Set(
    (activeAlertLogs ?? []).map(sensorOfAlert).filter(Boolean) as string[],
  );
  const recentAlertCount = (recentAlertLogs ?? []).length;

  // Derive online/offline from data freshness — a silent gateway/sensor never
  // sends an explicit offline signal, so stale data means offline.
  const sensorOnlineById = new Map(
    allSensors.map((s) => [s.id, isSensorOnline(s.status, lastReadingBySensor.get(s.id)?.recorded_at, now)]),
  );
  // The headline counts describe live monitoring, so a sensor that has not been
  // commissioned belongs in neither tally — counting one as "offline" would read
  // as a fault on a device that is working exactly as expected.
  const inServiceSensors = allSensors.filter((s) => s.commissioned_at !== null);
  const pendingCount = allSensors.length - inServiceSensors.length;
  const onlineCount = inServiceSensors.filter((s) => sensorOnlineById.get(s.id)).length;
  const offlineCount = inServiceSensors.length - onlineCount;
  const gatewayCount = gateways.length;
  const gatewaysOnline = gateways.filter((g) => isGatewayOnline(g.is_online, g.last_seen_at)).length;

  
  const configMap = new Map<string, AlertConfig>();
  for (const sid of sensorIds) {
    const cfgs = (allAlertConfigs ?? []).filter((c) => c.sensor_id === sid);
    const belowMin = cfgs.find((c) => c.type === 'min');
    const aboveMax = cfgs.find((c) => c.type === 'max');
    if (cfgs.length > 0) {
      configMap.set(sid, {
        id: cfgs[0].id,
        sensorId: sid,
        minTemp: belowMin?.threshold ?? DEFAULT_MIN_TEMP_C,
        maxTemp: aboveMax?.threshold ?? DEFAULT_MAX_TEMP_C,
        emailRecipients: Array.isArray(cfgs[0].email_recipients) ? cfgs[0].email_recipients as string[] : [],
      });
    }
  }

  const branchOfSensor = new Map(allSensors.map((s) => [s.id, s.branchId]));
  const sensors: Sensor[] = allSensors.map((s) => {
    const lr = lastReadingBySensor.get(s.id);
    return {
      id: s.id,
      gatewayId: s.gatewayId,
      customerId: s.customerId,
      name: s.name,
      status: sensorOnlineById.get(s.id) ? 'online' : 'offline',
      batteryLevel: s.battery_level ?? undefined,
      commissionedAt: s.commissioned_at,
      hardwareId: s.hardware_id,
      lastReading: lr ? { id: lr.id, sensorId: s.id, temperature: lr.temperature, recordedAt: lr.recorded_at } : undefined,
    };
  });

  // Per-branch counts for the headings on All: the same rules as the summary
  // bar, so a heading never disagrees with the bar above it.
  const tallyOf = (items: Sensor[]): BranchTally => {
    const inService = items.filter((s) => s.commissionedAt !== null);
    const online = inService.filter((s) => s.status === "online").length;
    return { online, offline: inService.length - online, alerts: items.filter((s) => activeAlertSensorIds.has(s.id)).length };
  };
  const branchGroups = sortBranchesByAttention(
    groupByBranch(branches, sensors, (s) => branchOfSensor.get(s.id) ?? "").map((g) => ({ ...g, tally: tallyOf(g.items) })),
    (g) => g.tally,
  );


  return {
    now, scope, branches, multiBranch, branch, gatewayCount, gatewaysOnline,
    sensorCount: allSensors.length, onlineCount, offlineCount, pendingCount, recentAlertCount,
    sensors, configBySensor: configMap, activeAlertSensorIds, branchGroups,
    suspendedSites: scope.suspendedSites,
  };
}
