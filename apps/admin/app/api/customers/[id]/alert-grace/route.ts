import { NextResponse } from 'next/server';
import { failureResponse, isDenied, readJson, requireAdmin } from '@/lib/billing/route-helpers';
import { requireIntegerBetween, requireUuid } from '@/lib/billing/validate';
import { ALERT_GRACE_MAX_MIN } from '@/lib/constants';

/** How long a reading must stay out of range before this customer's first
 *  alert email goes out. The alert itself opens at once; only the email
 *  waits. 0 sends on the first reading. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireAdmin();
  if (isDenied(ctx)) return ctx.response;
  try {
    const customerId = requireUuid((await params).id, 'customer');
    const { graceMinutes } = await readJson(request);
    const minutes = requireIntegerBetween(graceMinutes, 'graceMinutes', 0, ALERT_GRACE_MAX_MIN);

    const { data, error } = await ctx.admin
      .from('customers').update({ alert_grace_minutes: minutes }).eq('id', customerId).select('id').maybeSingle();
    if (error) throw new Error(`${error.code} ${error.message}`);
    if (!data) return NextResponse.json({ error: 'Customer not found' }, { status: 404 });

    console.info(`[api] alert grace for customer ${customerId} set to ${minutes} min by ${ctx.actorId}`);
    return NextResponse.json({ success: true, graceMinutes: minutes });
  } catch (error) {
    return failureResponse('set alert grace', error);
  }
}
