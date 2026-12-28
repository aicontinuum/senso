import type { ThresholdType } from "./thresholds";
import type { AlertNote } from "./alert-comments";

// Which readings a report marks "Out of range".
//
// Not every reading outside the limits: a door held open for one interval
// prints its real number and nothing else. A reading is flagged only when
// it belongs to a run of consecutive out-of-range readings that lasted at
// least the customer's grace period — the same rule the alert emails use,
// so the report never calls something a breach that nobody was emailed
// about, and never stays quiet about one they were.
//
// A run is measured from its first reading to its last. With readings every
// 15 minutes and the default 45-minute grace, four consecutive readings out
// of range make a breach; three do not. A grace of zero flags every one.
//
// A run that was already under way when the period opened is measured from
// the alert that opened it, which `alert_logs` records even when it falls
// before the period: a breach that began last night and ended ten minutes
// into this morning's report is still the breach it was.
//
// The caller says which limit each reading broke, judged against the limits
// in force when it was taken; this module only measures the runs. That
// keeps it free of imports, so `report-breaches.check.ts` can run it in
// plain Node.

/** A reading as this rule sees it: when, and which limit it broke, if any. */
export type JudgedReading = {
  id: string;
  recordedAt: string;
  /** Null when the reading was within its limits, or had none. */
  bound: ThresholdType | null;
};

/** Ids of the readings that belong to a sustained breach. */
export function sustainedBreachIds(
  readings: JudgedReading[],
  notes: AlertNote[],
  graceMs: number,
): Set<string> {
  const flagged = new Set<string>();
  const ordered = [...readings].sort(
    (a, b) => new Date(a.recordedAt).getTime() - new Date(b.recordedAt).getTime(),
  );

  let run: JudgedReading[] = [];
  const closeRun = () => {
    if (run.length === 0) return;
    const first = run[0];
    const last = run[run.length - 1];
    let startMs = new Date(first.recordedAt).getTime();
    // Only the run at the very start of the period can have begun before
    // it; for that one the alert that opened it says when.
    if (first === ordered[0]) {
      const opener = notes
        .filter((n) => n.type === first.bound && new Date(n.triggeredAt).getTime() <= startMs)
        .sort((a, b) => new Date(b.triggeredAt).getTime() - new Date(a.triggeredAt).getTime())[0];
      if (opener) startMs = Math.min(startMs, new Date(opener.triggeredAt).getTime());
    }
    const endMs = new Date(last.recordedAt).getTime();
    if (endMs - startMs >= graceMs) {
      for (const r of run) flagged.add(r.id);
    }
    run = [];
  };

  for (const r of ordered) {
    if (r.bound !== null) {
      run.push(r);
    } else {
      closeRun();
    }
  }
  closeRun();
  return flagged;
}

/** A customer's grace period in milliseconds. */
export function graceMs(graceMinutes: number): number {
  return graceMinutes * 60 * 1000;
}
