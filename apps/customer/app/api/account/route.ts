import { NextResponse } from 'next/server';
import { requireActiveCustomer } from '@/lib/supabase/get-customer';
import { createClient } from '@/lib/supabase/server';
import { isValidTimezone } from '@/lib/timezones';
import { validateRecipients, RECIPIENTS_MESSAGES } from '@senso/recipients';

/** The longest contact name or phone the form accepts. */
const CONTACT_FIELD_MAX_LENGTH = 120;

/** A free-text field from the form: a string within the limit, trimmed, or
 *  null when cleared. Anything else is a bad request. */
function optionalField(value: unknown, label: string): { ok: true; value: string | null } | { ok: false; error: string } {
  if (value === null || value === undefined) return { ok: true, value: null };
  if (typeof value !== 'string') return { ok: false, error: `${label} must be text.` };
  const trimmed = value.trim();
  if (trimmed.length > CONTACT_FIELD_MAX_LENGTH) {
    return { ok: false, error: `${label} must be ${CONTACT_FIELD_MAX_LENGTH} characters or fewer.` };
  }
  return { ok: true, value: trimmed || null };
}

export async function PATCH(request: Request) {
  const gate = await requireActiveCustomer();
  if ('response' in gate) return gate.response;
  const { customer } = gate;

  let body: { alertRecipients?: unknown; contactName?: unknown; phone?: unknown; timezone?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Request body must be JSON' }, { status: 400 });
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'Request body must be JSON' }, { status: 400 });
  }
  const { alertRecipients, contactName, phone, timezone } = body;

  const supabase = await createClient();
  const update: Record<string, unknown> = {};

  if (alertRecipients !== undefined) {
    // These addresses are what the alerting system sends to, so the list is
    // checked here and the normalised result is what gets stored — never the
    // raw input.
    const result = validateRecipients(alertRecipients);
    if (!result.ok) {
      return NextResponse.json({ error: RECIPIENTS_MESSAGES[result.error] }, { status: 400 });
    }
    update.alert_recipients = result.value;
  }
  if (contactName !== undefined) {
    const result = optionalField(contactName, 'Contact name');
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });
    update.contact_name = result.value;
  }
  if (phone !== undefined) {
    const result = optionalField(phone, 'Phone');
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });
    update.phone = result.value;
  }
  if (timezone !== undefined) {
    if (typeof timezone !== 'string' || !isValidTimezone(timezone)) {
      return NextResponse.json({ error: 'Invalid timezone' }, { status: 400 });
    }
    update.timezone = timezone;
  }

  if (Object.keys(update).length === 0) return NextResponse.json({ success: true });

  const { error } = await supabase
    .from('customers')
    .update(update)
    .eq('id', customer.id);

  if (error) {
    // The detail stays in the server log; the browser gets a message it can
    // show. A raw database error names tables and constraints it should not.
    console.error('Account update failed', { customerId: customer.id, code: error.code, message: error.message });
    return NextResponse.json({ error: 'Could not save your changes. Please try again.' }, { status: 500 });
  }

  return NextResponse.json({ success: true });
}
