import { NextResponse } from 'next/server';
import { failureResponse, isDenied, requireAdmin } from '@/lib/billing/route-helpers';
import { requireUuid } from '@/lib/billing/validate';

// Marks a sensor as installed: the moment its readings enter the customer's
// compliance record. Before it, ingest stores readings but opens no alerts and
// reports exclude them entirely — see
// supabase/migrations/20260902_sensor_commissioning.sql.
//
// Commission only. There is no un-commission endpoint by design: withdrawing a
// sensor that really was in service is Unlink (which keeps its history in
// reports, tagged "Retired"), and withdrawing one that was commissioned by
// mistake removes readings from a report the customer may already hold. That
// second case is a correction, not a lifecycle step — rare, and better done
// deliberately from the office than by a click in the field. When it is done,
// record it in sensor_commissioning_events with a reason, which is why that
// table still accepts an 'uncommissioned' action.

export async function POST(_request: Request, { params }: { params: Promise<{ id: string; sensorId: string }> }) {
  const ctx = await requireAdmin();
  if (isDenied(ctx)) return ctx.response;
  try {
    const { id, sensorId: rawSensorId } = await params;
    const customerId = requireUuid(id, 'customer');
    const sensorId = requireUuid(rawSensorId, 'sensor');

    const { data: sensor, error: readError } = await ctx.admin
      .from('sensors')
      .select('id, commissioned_at, gateways!inner (customer_id)')
      .eq('id', sensorId)
      // A retired sensor's commissioning is part of a closed record and is not
      // editable, the same way its name and thresholds are not.
      .is('decommissioned_at', null)
      .maybeSingle();
    if (readError) throw new Error(`${readError.code} ${readError.message}`);
    if (!sensor || (sensor.gateways as unknown as { customer_id: string }).customer_id !== customerId) {
      return NextResponse.json({ error: 'Sensor not found' }, { status: 404 });
    }

    // Not an error worth surfacing as a failure, but not a silent success either:
    // two technicians on the same sensor should not quietly move its start time.
    if (sensor.commissioned_at !== null) {
      return NextResponse.json({ error: 'Sensor is already in service' }, { status: 409 });
    }

    // A sensor in service with no limits never raises a threshold alert, and
    // nothing would say so: the dashboard shows "No limit set" and the
    // emails simply never come. Both limits must exist before the record
    // starts.
    const { data: limits, error: limitsError } = await ctx.admin
      .from('alert_configs')
      .select('type')
      .eq('sensor_id', sensorId)
      .in('type', ['min', 'max']);
    if (limitsError) throw new Error(`${limitsError.code} ${limitsError.message}`);
    const types = new Set((limits ?? []).map((l) => l.type));
    if (!types.has('min') || !types.has('max')) {
      return NextResponse.json(
        { error: 'Set both temperature limits before activating this sensor.' },
        { status: 409 },
      );
    }

    const commissionedAt = new Date().toISOString();
    const { error: updateError } = await ctx.admin
      .from('sensors').update({ commissioned_at: commissionedAt }).eq('id', sensorId);
    if (updateError) throw new Error(`${updateError.code} ${updateError.message}`);

    // Written after the update, so the log never claims a change that did not
    // happen. A failure here leaves the sensor commissioned but unlogged, which is
    // loud in the server log and recoverable — the reverse order would be neither.
    const { error: auditError } = await ctx.admin.from('sensor_commissioning_events').insert({
      sensor_id: sensorId,
      action: 'commissioned',
      commissioned_at: commissionedAt,
      actor_id: ctx.actorId,
    });
    if (auditError) console.error('[api] commission audit write failed', { sensorId, error: auditError });

    return NextResponse.json({ success: true, commissionedAt });
  } catch (error) {
    return failureResponse('commission sensor', error);
  }
}
