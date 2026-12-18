'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Clock } from 'lucide-react';
import { Button, Card, CardDescription, CardHeader, CardTitle, Input } from '@senso/ui';
import { callApi } from '@/lib/api-client';
import { ALERT_GRACE_DEFAULT_MIN, ALERT_GRACE_MAX_MIN, SENSOR_REPORTING_INTERVAL_MIN } from '@/lib/constants';

// How long a reading must stay out of range before the first alert email.
// A kitchen whose doors open all day wants the default; a pharmacy or a
// factory may want every excursion at once. The alert itself opens on the
// first reading either way, so the dashboard and the reports do not change.

type Props = { customerId: string; graceMinutes: number };

const STEP_MIN = 5;

function readingsIn(minutes: number): string {
  const n = Math.floor(minutes / SENSOR_REPORTING_INTERVAL_MIN);
  if (n === 0) return 'the first reading out of range';
  return `${n} consecutive reading${n === 1 ? '' : 's'} out of range`;
}

export function AlertGraceSection({ customerId, graceMinutes }: Props) {
  const router = useRouter();
  const [value, setValue] = useState(String(graceMinutes));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const parsed = Number(value);
  const valid = value.trim() !== '' && Number.isInteger(parsed) && parsed >= 0 && parsed <= ALERT_GRACE_MAX_MIN;
  const dirty = valid && parsed !== graceMinutes;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!valid) { setError(`Enter a whole number of minutes from 0 to ${ALERT_GRACE_MAX_MIN}.`); return; }
    setError('');
    setSaving(true);
    const result = await callApi(`/api/customers/${customerId}/alert-grace`, 'POST', { graceMinutes: parsed });
    setSaving(false);
    if (!result.ok) { setError(result.error); return; }
    router.refresh();
  }

  return (
    <Card className="overflow-hidden">
      <CardHeader className="border-b border-hairline">
        <CardTitle>Alert emails</CardTitle>
        <CardDescription>
          The first email for a sensor goes out once a reading has stayed out of range this long. The alert itself shows on their dashboard and in reports from the first reading. Readings arrive every {SENSOR_REPORTING_INTERVAL_MIN} minutes.
        </CardDescription>
      </CardHeader>
      <form onSubmit={save} noValidate className="flex flex-wrap items-end gap-3 px-5 py-5">
        <Input
          label="Minutes out of range before the first email"
          type="number"
          inputMode="numeric"
          min={0}
          max={ALERT_GRACE_MAX_MIN}
          step={STEP_MIN}
          value={value}
          onChange={(e) => { setValue(e.target.value); setError(''); }}
          hint={valid ? `Emails after ${readingsIn(parsed)}. ${parsed === ALERT_GRACE_DEFAULT_MIN ? 'The default.' : `The default is ${ALERT_GRACE_DEFAULT_MIN}.`}` : `0 to ${ALERT_GRACE_MAX_MIN}.`}
          error={error || undefined}
          className="w-32"
        />
        <Button type="submit" variant="secondary" size="sm" disabled={!dirty || saving}>
          <Clock className="size-4" />
          {saving ? 'Saving…' : 'Save'}
        </Button>
      </form>
    </Card>
  );
}
