import { formatDateTimeLong } from "@/lib/temperature";
import type { ThresholdVersion } from "@/lib/thresholds";
import type { AlertNote } from "@/lib/alert-comments";

// Shapes and option lists shared by the report's settings card, preview, PDF and
// CSV. Kept in one place so every output builds from the same definitions.

export type SensorShape = {
  id: string;
  name: string;
  /** The branch of the sensor's gateway. */
  branchId: string;
  /** Its name, or null for a customer with one branch, where the word is
   *  never shown: no chip in the picker, no branch line on the report. */
  branchName: string | null;
  hardwareId: string | null;
  decommissionedAt: string | null;
  /** Null means never installed — bench readings only, nothing reportable. */
  commissionedAt: string | null;
  /** The owning customer's alert grace period: a run of out-of-range
   *  readings shorter than this is not a breach on the report, as it is
   *  not one in the emails. */
  graceMinutes: number;
};

export type ReadingShape = { id: string; temperature: number; recordedAt: string };

export type ReportSensor = {
  sensor: SensorShape;
  /** The premises this sensor's section is a record for, when its branch
   *  has one. Per sensor, because a report may span branches. */
  address: string | null;
  history: ThresholdVersion[];
  readings: ReadingShape[];
  /** Supervisor notes on this sensor's alerts, for the Comment column. */
  notes: AlertNote[];
};

export type RangeValue = "12h" | "24h" | "3d" | "7d";

export const RANGES: { label: string; value: RangeValue; ms: number }[] = [
  { label: "Last 12 hours", value: "12h", ms: 12 * 3_600_000 },
  { label: "Last 24 hours", value: "24h", ms: 24 * 3_600_000 },
  { label: "Last 3 days",   value: "3d",  ms: 3 * 24 * 3_600_000 },
  { label: "Last week",     value: "7d",  ms: 7 * 24 * 3_600_000 },
];

export const DEFAULT_RANGE: RangeValue = "24h";

export function rangeOption(value: RangeValue) {
  return RANGES.find((r) => r.value === value)!;
}

export function isRangeValue(value: string | null | undefined): value is RangeValue {
  return RANGES.some((r) => r.value === value);
}

// The reports page can be opened with its settings made and the report
// already asked for: the dashboard's quick-report card sends people here
// with a period, the dashboard's branch, and `generate`, and the page runs
// the report on arrival. The address of a report is then a thing you can
// send to someone.
export const RANGE_PARAM = "range";
export const GENERATE_PARAM = "generate";

export function reportHref(options: { range: RangeValue; branchId?: string | null; generate?: boolean; branchParam: string; allBranches: string }): string {
  const params = new URLSearchParams();
  params.set(RANGE_PARAM, options.range);
  if (options.branchId && options.branchId !== options.allBranches) params.set(options.branchParam, options.branchId);
  if (options.generate) params.set(GENERATE_PARAM, "1");
  return `/reports?${params.toString()}`;
}

// The PDF is the compliance document and carries the supervisor comments; the
// CSV is a data extract for filtering and pivoting, and deliberately does not.
// The format is chosen only once the report is on screen: it changes nothing
// about the report, only which file the download produces.
export type ReportFormat = "pdf" | "csv";

/** The three things that build the PDF after a press, so the bar can say
 *  which one is working. */
export type PdfAction = "print" | "share" | "download";

// Which of the page's two views is showing lives in the URL, not in state, so
// that the sidebar's Reports link and the browser's back button both return to
// the settings — the two things people try first when they want out of a
// generated report. The report data itself stays in memory; only the view moves.
export const VIEW_PARAM = "view";
export const REPORT_VIEW = "report";

// A retired sensor's readings simply stop partway through the period. Saying so on
// the report explains the gap to an inspector, rather than leaving it to look like
// the sensor failed or data was lost.
export function retiredNote(sensor: SensorShape, timezone: string): string | null {
  if (!sensor.decommissionedAt) return null;
  return `Sensor retired ${formatDateTimeLong(sensor.decommissionedAt, timezone)} — no readings recorded after this time.`;
}

/** What a report, or one sensor's section of it, is about: the customer,
 *  and the branch when there is more than one to tell apart. */
export function reportSubject(customerName: string, branchName: string | null): string {
  return branchName ? `${customerName} — ${branchName}` : customerName;
}

export function reportFileName(format: ReportFormat, now: number): string {
  return `monitoring-report-${new Date(now).toISOString().split("T")[0]}.${format}`;
}
