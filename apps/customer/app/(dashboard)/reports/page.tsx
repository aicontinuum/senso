import { createClient } from "@/lib/supabase/server";
import { requireCustomer } from "@/lib/supabase/get-customer";
import { ReportClient } from "./ReportClient";
import { hasBranches } from "@/lib/branches";
import { loadScope, siteOfGateway } from "@/lib/scope";
import { ALERT_GRACE_DEFAULT_MIN } from "@senso/status";

export default async function ReportsPage() {
  const customer = await requireCustomer();

  const supabase = await createClient();

  // Reports are the one screen that deliberately includes retired sensors. Every
  // live view hides them, but a report is inherently historical: an auditor asking
  // for a fridge's records from before it was decommissioned must still be able to
  // produce them. They're listed with a "Retired" marker and unselected by default,
  // until the customer removes one from this page; it is then hidden here and
  // nowhere else, its readings untouched.
  //
  // Sensors that were never commissioned are the opposite case: they have no
  // history to report, only bench readings, so they are listed but cannot be
  // selected at all. One that was never commissioned *and* has since been
  // retired has nothing to report and nothing to wait for, so it is not
  // listed: a sensor linked by mistake and unlinked again leaves no trace here.
  const scope = await loadScope(supabase, customer);
  const [{ data: gateways }, { data: graceRows }] = await Promise.all([
    supabase
      .from("gateways")
      .select("customer_id, branch_id, sensors (id, name, hardware_id, decommissioned_at, commissioned_at, hidden_at)")
      .in("customer_id", scope.customerIds),
    // The grace period is per customer; a group report spans members, so
    // each sensor carries its own owner's value.
    supabase.from("customers").select("id, alert_grace_minutes").in("id", scope.customerIds),
  ]);
  const graceOf = new Map((graceRows ?? []).map((c) => [c.id, c.alert_grace_minutes as number]));

  // Sites: branches, or for an owner login the member accounts.
  const branches = scope.sites;
  const multiBranch = hasBranches(branches);
  const branchNameOf = (id: string) => (multiBranch ? branches.find((b) => b.id === id)?.name ?? null : null);
  // Gateways come back in no particular order; listing sensors branch by
  // branch keeps an all-branches picker readable in one pass.
  const branchRank = new Map(branches.map((b, i) => [b.id, i]));
  const sensors = (gateways ?? []).sort((a, b) => (branchRank.get(siteOfGateway(scope, a)) ?? 0) - (branchRank.get(siteOfGateway(scope, b)) ?? 0)).flatMap(
    (g) => ((g.sensors ?? []) as {
      id: string;
      name: string;
      hardware_id: string | null;
      decommissioned_at: string | null;
      commissioned_at: string | null;
      hidden_at: string | null;
    }[])
      .filter((s) => s.hidden_at === null && !(s.decommissioned_at !== null && s.commissioned_at === null))
      .map((s) => ({
        id: s.id,
        name: s.name,
        branchId: siteOfGateway(scope, g),
        branchName: branchNameOf(siteOfGateway(scope, g)),
        hardwareId: s.hardware_id,
        decommissionedAt: s.decommissioned_at,
        commissionedAt: s.commissioned_at,
        graceMinutes: graceOf.get(g.customer_id) ?? ALERT_GRACE_DEFAULT_MIN,
      })),
  );
  // Within a branch the sensors in service come first and the retired ones
  // last: the list opens on what can be reported today. The sort is stable,
  // so the branch order above and the order within each group are kept.
  sensors.sort((a, b) => {
    const branch = (branchRank.get(a.branchId) ?? 0) - (branchRank.get(b.branchId) ?? 0);
    if (branch !== 0) return branch;
    return Number(a.decommissionedAt !== null) - Number(b.decommissionedAt !== null);
  });
  // Thresholds are deliberately not fetched here. A report judges each reading
  // against the limits in force when it was recorded, so the client loads the
  // effective-dated history alongside the readings once a period is chosen —
  // fetching today's values here is what made reports rewrite their own history.
  return (
    <ReportClient
      customerName={customer.name}
      branches={branches}
      isGroup={scope.isGroup}
      sensors={sensors}
      timezone={customer.timezone}
    />
  );
}
