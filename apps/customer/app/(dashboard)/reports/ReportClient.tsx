"use client";
import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { formatTemp, formatReadingTime, formatDateTimeLong } from "@/lib/temperature";
import {
  rangeAt,
  formatRange,
  thresholdSummary,
  type ThresholdVersion,
} from "@/lib/thresholds";
import { sustainedBreachIds, graceMs } from "@/lib/report-breaches";
import { timezoneLabel } from "@/lib/timezones";
import { formatDevEui } from "@/lib/deveui";
import { commissionedNote, inServiceReadings } from "@/lib/commissioning";
import { judgeReadings, type AlertNote } from "@/lib/alert-comments";
import { REPORT_ALERT_LOOKBACK } from "@/lib/constants";
import { ALL_BRANCHES, BRANCH_PARAM, hasBranches } from "@/lib/branches";
import type { Site } from "@/lib/scope";
import { csvRow } from "@/lib/csv";
import { buildReportPDF } from "./build-report-pdf";
import { ReportSettingsCard } from "./ReportSettingsCard";
import { ReportActionBar } from "./ReportActionBar";
import { ReportPreview } from "./ReportPreview";
import {
  DEFAULT_RANGE,
  GENERATE_PARAM,
  RANGE_PARAM,
  REPORT_VIEW,
  VIEW_PARAM,
  isRangeValue,
  rangeOption,
  reportFileName,
  reportSubject as subjectOf,
  retiredNote,
  type PdfAction,
  type RangeValue,
  type ReadingShape,
  type ReportSensor,
  type SensorShape,
} from "./report-model";

// Shape of the embedded select in generate(): each alert_config carries its own
// effective-dated versions.
type ConfigWithHistory = {
  sensor_id: string;
  type: "min" | "max";
  alert_threshold_history: {
    threshold: number;
    effective_from: string;
    effective_to: string | null;
  }[] | null;
};

interface Props {
  customerName: string;
  /** Branches, or for an owner login the member accounts. */
  branches: Site[];
  isGroup: boolean;
  sensors: SensorShape[];
  timezone: string;
}

export function ReportClient({ customerName, branches, isGroup, sensors: allSensors, timezone }: Props) {
  // A report covers all branches or one, as the dashboard does, and starts
  // on all. Each sensor's section names its own branch and address, so a
  // report across branches still says where every sensor is, and an
  // inspector asking for one location picks that branch. With a single
  // branch the choice does not exist and the whole account is the branch.
  const multiBranch = hasBranches(branches);
  // Arriving from the dashboard's quick-report card, the branch and period
  // come in the address (see RANGE_PARAM in report-model) and the report
  // is asked for straight away.
  const searchParams = useSearchParams();
  const requestedBranch = searchParams.get(BRANCH_PARAM);
  const requestedRange = searchParams.get(RANGE_PARAM);
  const autoGenerate = searchParams.get(GENERATE_PARAM) !== null;
  const [branchId, setBranchId] = useState(
    multiBranch && requestedBranch && branches.some((b) => b.id === requestedBranch) ? requestedBranch : ALL_BRANCHES,
  );
  const sensorsOf = (id: string) => (multiBranch && id !== ALL_BRANCHES ? allSensors.filter((s) => s.branchId === id) : allSensors);
  const sensors = sensorsOf(branchId);
  const addressOf = (s: SensorShape) => branches.find((b) => b.id === s.branchId)?.address ?? null;
  // What the report as a whole is about, as its file and share text say it.
  const reportSubject = subjectOf(customerName, multiBranch && branchId !== ALL_BRANCHES ? branches.find((b) => b.id === branchId)?.name ?? null : null);

  // A sensor that was never commissioned has no reportable history at all — only
  // readings taken before it was installed — so it cannot be selected. Retired
  // sensors are the opposite: still selectable, because their history is real,
  // but kept out of the default selection so a routine report looks exactly as
  // it did before any sensor was retired. "Select all" does what it says and
  // takes them too: an account whose sensors have all been replaced would
  // otherwise have a checkbox that selects nothing.
  const reportableSensors = sensors.filter((s) => s.commissionedAt !== null);
  const activeSensors = reportableSensors.filter((s) => s.decommissionedAt === null);

  const [range, setRange] = useState<RangeValue>(isRangeValue(requestedRange) ? requestedRange : DEFAULT_RANGE);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(
    new Set(activeSensors.map((s) => s.id)),
  );
  // When the report was generated, or null while there is none. The period
  // and the "generated" stamp hang off this instant, so they cannot drift
  // from the data that was fetched as the page re-renders.
  const [generatedAt, setGeneratedAt] = useState<number | null>(null);
  const generated = generatedAt !== null;
  // Asked for on arrival, the report is already generating from the first
  // frame, so the card never shows an idle button that is about to act.
  const [generating, setGenerating] = useState(autoGenerate);
  const [pdfBusy, setPdfBusy] = useState<PdfAction | null>(null);

  // The view is read from the URL (see VIEW_PARAM). A generated report is shown
  // only while the URL says so; leaving by any route — the back button here,
  // the sidebar link, the browser's back — lands on the settings with the
  // report still in memory, so a tweak and regenerate stays quick.
  //
  // The view changes through the browser's own history, which the router
  // keeps in step with, rather than router.push: nothing on the server
  // depends on the view, and a push would fetch the page again for no
  // reason, leaving the screen still for as long as that took. The
  // switch is then only the render, and until the URL has caught up with
  // the view that was asked for, the button that asked stays busy: a
  // report of a week's readings is a long table, and the press must look
  // answered while it is drawn.
  const router = useRouter();
  const pathname = usePathname();
  const reportView = searchParams.get(VIEW_PARAM) === REPORT_VIEW;
  const showReport = generated && reportView;
  const [requestedView, setRequestedView] = useState<"report" | "settings" | null>(null);
  const switching = requestedView !== null && requestedView !== (reportView ? "report" : "settings");

  function openReportView() {
    setRequestedView("report");
    window.history.pushState(null, "", `${pathname}?${VIEW_PARAM}=${REPORT_VIEW}`);
  }

  function backToSettings() {
    setRequestedView("settings");
    window.history.pushState(null, "", pathname);
  }
  const [readingsBySensor, setReadingsBySensor] = useState<Map<string, ReadingShape[]>>(new Map());
  const [historyBySensor, setHistoryBySensor] = useState<Map<string, ThresholdVersion[]>>(new Map());
  const [notesBySensor, setNotesBySensor] = useState<Map<string, AlertNote[]>>(new Map());
  const [loadError, setLoadError] = useState<string | null>(null);

  const allSelected =
    reportableSensors.length > 0 && reportableSensors.every((s) => selectedIds.has(s.id));
  const rangeMs = rangeOption(range).ms;

  function toggleAll() {
    setSelectedIds(allSelected ? new Set() : new Set(reportableSensors.map((s) => s.id)));
    setGeneratedAt(null);
  }

  function toggleSensor(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
    setGeneratedAt(null);
  }

  // Takes a retired sensor off this page for good; its readings stay. The
  // server refuses anything that is not retired. On success the row leaves
  // the list on refresh, and the selection forgets it so the count stays
  // honest. Returns the message to show, or null when it worked.
  async function hideSensor(id: string): Promise<string | null> {
    const res = await fetch(`/api/sensors/${id}/hide`, { method: "POST" });
    const data = (await res.json().catch(() => null)) as { error?: string } | null;
    if (!res.ok) return data?.error ?? "Could not remove the sensor. Please try again.";
    setSelectedIds((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    setGeneratedAt(null);
    router.refresh();
    return null;
  }

  function changeRange(next: RangeValue) {
    setRange(next);
    setGeneratedAt(null);
  }

  // A new branch means a new sensor list, so the selection starts over with
  // its live sensors, as the page did on first load.
  function changeBranch(next: string) {
    setBranchId(next);
    setSelectedIds(new Set(sensorsOf(next).filter((s) => s.commissionedAt !== null && s.decommissionedAt === null).map((s) => s.id)));
    setGeneratedAt(null);
  }

  // `now` is the instant the report was asked for: its period ends there
  // and its "generated" stamp says so.
  async function loadReport(now: number) {
    const supabase = createClient();
    const since = new Date(now - rangeMs).toISOString();
    // Never query for a sensor that has nothing reportable, whatever state the
    // selection got into.
    const ids = reportableSensors.filter((x) => selectedIds.has(x.id)).map((x) => x.id);

    // The full threshold history is loaded, not just the versions overlapping the
    // period: a version that opened long before the period is the one in force at
    // its start, so filtering by the period would drop exactly the row needed.
    const [readingsRes, configsRes, notesRes] = await Promise.all([
      supabase
        .from("readings")
        .select("id, sensor_id, temperature, recorded_at")
        .in("sensor_id", ids)
        .gte("recorded_at", since)
        .order("recorded_at", { ascending: false }),
      supabase
        .from("alert_configs")
        .select("sensor_id, type, alert_threshold_history (threshold, effective_from, effective_to)")
        .in("sensor_id", ids),
      // Alerts carry the supervisor's note. `!inner` on alert_configs both scopes
      // this to the selected sensors and drops the offline kinds, which have no
      // config and nothing to say about a reading.
      supabase
        .from("alert_logs")
        .select("triggered_at, alert_configs!inner (sensor_id, type), alert_comments (body)")
        .in("alert_configs.sensor_id", ids)
        .order("triggered_at", { ascending: false })
        .limit(REPORT_ALERT_LOOKBACK),
    ]);

    // A report is a compliance record, so a failed query must not quietly become
    // a plausible-looking document. Without this, an unreadable threshold history
    // renders as "No limit set" on every row — indistinguishable from a sensor
    // that genuinely had no limits.
    // Deliberately not part of the refusal below. A reading, its limits and its
    // verdict must be right or the report must not exist; a missing note only
    // costs context, and refusing to produce a compliance record because an
    // explanatory comment would not load gets the priority backwards.
    if (notesRes.error) {
      console.error("Alert comments load failed", notesRes.error);
    }

    if (readingsRes.error || configsRes.error) {
      console.error("Report data load failed", readingsRes.error, configsRes.error);
      setLoadError("Could not load the report data. Nothing has been generated — please try again.");
      setGeneratedAt(null);
      setGenerating(false);
      return;
    }

    const { data } = readingsRes;
    const configRows = configsRes.data;

    // Every alert_config gets an opening version from the trigger, so a config
    // with no versions means the threshold history is not in place. Reporting
    // "No limit set" against a limit that plainly exists would misstate the
    // record, so refuse rather than guess.
    const missingHistory = ((configRows ?? []) as ConfigWithHistory[])
      .filter((c) => (c.alert_threshold_history ?? []).length === 0);
    if (missingHistory.length > 0) {
      console.error("alert_configs without threshold history", missingHistory);
      setLoadError(
        "Threshold history is unavailable, so readings cannot be checked against the limits that applied when they were recorded. The report has not been generated.",
      );
      setGeneratedAt(null);
      setGenerating(false);
      return;
    }

    const byId = new Map<string, ReadingShape[]>();
    for (const r of data ?? []) {
      const arr = byId.get(r.sensor_id) ?? [];
      arr.push({ id: r.id, temperature: r.temperature, recordedAt: r.recorded_at });
      byId.set(r.sensor_id, arr);
    }

    const historyById = new Map<string, ThresholdVersion[]>();
    for (const config of (configRows ?? []) as ConfigWithHistory[]) {
      const versions = (config.alert_threshold_history ?? []).map((v) => ({
        type: config.type,
        threshold: v.threshold,
        effectiveFrom: v.effective_from,
        effectiveTo: v.effective_to,
      }));
      historyById.set(config.sensor_id, [
        ...(historyById.get(config.sensor_id) ?? []),
        ...versions,
      ]);
    }

    type AlertRow = {
      triggered_at: string;
      alert_configs: { sensor_id: string; type: "min" | "max" } | null;
      alert_comments: { body: string }[] | { body: string } | null;
    };
    const notesById = new Map<string, AlertNote[]>();
    for (const row of (notesRes.data ?? []) as unknown as AlertRow[]) {
      const config = row.alert_configs;
      if (!config) continue;
      // PostgREST returns an embedded one-to-one as an object or a single-element
      // array depending on how it infers the relationship; accept both rather
      // than depending on which.
      const embedded = Array.isArray(row.alert_comments)
        ? row.alert_comments[0]
        : row.alert_comments;
      const list = notesById.get(config.sensor_id) ?? [];
      list.push({
        type: config.type,
        triggeredAt: row.triggered_at,
        comment: embedded?.body ?? null,
      });
      notesById.set(config.sensor_id, list);
    }

    setLoadError(null);
    setNotesBySensor(notesById);
    setReadingsBySensor(byId);
    setHistoryBySensor(historyById);
    setGeneratedAt(now);
    setGenerating(false);
    openReportView();
  }

  function generate(now: number) {
    setGenerating(true);
    void loadReport(now);
  }

  // The report asked for in the address runs once, when the page arrives.
  // The load is what the effect starts; every state change in it comes
  // after a response, never in the effect itself.
  const autoStarted = useRef(false);
  useEffect(() => {
    if (!autoGenerate || autoStarted.current) return;
    autoStarted.current = true;
    void loadReport(Date.now());
    // loadReport reads the selection and range of this first render, which
    // the address set; it is not re-run on later renders by design.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoGenerate]);

  // Nothing below is shown until a report exists, so the fallback never prints.
  const now = generatedAt ?? 0;
  const periodStart = now - rangeMs;
  const periodLabel = `${formatDateTimeLong(periodStart, timezone)} – ${formatDateTimeLong(now, timezone)}`;
  const tzNote = `All times shown in ${timezoneLabel(timezone)}`;

  // Readings from before the sensor entered service are dropped here rather than
  // in the query: one `.in()` fetch cannot carry a different lower bound per
  // sensor, and every output builds from this list, so trimming once is what
  // keeps screen, PDF and CSV agreeing.
  const reportSensors: ReportSensor[] = reportableSensors
    .filter((s) => selectedIds.has(s.id))
    .map((s) => ({
      sensor: s,
      address: addressOf(s),
      history: historyBySensor.get(s.id) ?? [],
      readings: inServiceReadings(s.commissionedAt, readingsBySensor.get(s.id) ?? []),
      notes: notesBySensor.get(s.id) ?? [],
    }));

  const shareTitle = `Monitoring Report — ${reportSubject}`;
  const shareText = `Temperature monitoring report for ${reportSubject}.\n\nPeriod: ${periodLabel}\nGenerated: ${formatDateTimeLong(now, timezone)}\n${tzNote}`;
  const mailtoHref = `mailto:?subject=${encodeURIComponent(shareTitle)}&body=${encodeURIComponent(shareText)}`;

  // Building the PDF takes a moment on the main thread, so the pressed
  // button says so and the others wait; a silent second after a tap reads
  // as a dead button.
  async function withPdf(action: PdfAction, run: (doc: Awaited<ReturnType<typeof buildReportPDF>>) => Promise<void> | void) {
    setPdfBusy(action);
    try {
      const doc = await buildReportPDF(reportSensors, rangeMs, now, customerName, timezone);
      await run(doc);
    } finally {
      setPdfBusy(null);
    }
  }

  const handlePrint = () => withPdf("print", (doc) => { doc.output("dataurlnewwindow"); });

  const handleShare = () => withPdf("share", async (doc) => {
    const blob = doc.output("blob");
    const file = new File([blob], reportFileName("pdf", now), { type: "application/pdf" });
    if (navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file], title: shareTitle }); } catch { /* cancelled */ }
    } else {
      try { await navigator.share({ title: shareTitle, text: shareText }); } catch { /* cancelled */ }
    }
  });

  function downloadCSV() {
    const lines: string[] = [
      csvRow(`Monitoring Report - ${reportSubject}`),
      csvRow(`Period: ${periodLabel}`),
      csvRow(`Generated: ${formatDateTimeLong(now, timezone)}`),
      csvRow(tzNote),
      "",
    ];
    // Comments are deliberately not exported here. The CSV is a data extract for
    // filtering and pivoting, and repeating a sentence of free text across every
    // row of an episode makes it worse at that job. The PDF is the compliance
    // document, and it carries them. Every cell goes through csvCell, so a
    // name or address typed by a customer can neither break the row nor be
    // read by a spreadsheet as a formula.
    for (const { sensor, address, history, readings, notes } of reportSensors) {
      lines.push(csvRow(sensor.name));
      // Where the sensor is, for an extract that may span branches.
      if (sensor.branchName) lines.push(csvRow(`Branch: ${sensor.branchName}`));
      if (address) lines.push(csvRow(address));
      const csvDeviceId = formatDevEui(sensor.hardwareId);
      if (csvDeviceId) lines.push(csvRow(`EUI: ${csvDeviceId}`));
      const csvCommissioned = commissionedNote(sensor.commissionedAt, periodStart, timezone);
      if (csvCommissioned) lines.push(csvRow(csvCommissioned));
      const csvRetired = retiredNote(sensor, timezone);
      if (csvRetired) lines.push(csvRow(csvRetired));
      const csvSummary = thresholdSummary(history, readings);
      if (csvSummary) lines.push(csvRow(csvSummary));
      lines.push(csvRow("Date / Time", "Temperature", "Range", "Status"));
      const breaches = sustainedBreachIds(judgeReadings(readings, history), notes, graceMs(sensor.graceMinutes));
      for (const r of readings) {
        const applied = rangeAt(history, r.recordedAt);
        const status = breaches.has(r.id) ? "Out of range" : "";
        lines.push(csvRow(formatReadingTime(r.recordedAt, timezone), formatTemp(r.temperature), formatRange(applied), status));
      }
      lines.push("");
    }
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = reportFileName("csv", now);
    a.click();
    URL.revokeObjectURL(url);
  }

  const downloadPDF = () => withPdf("download", (doc) => { doc.save(reportFileName("pdf", now)); });

  return (
    <div>
      <div className="print:hidden mb-6 space-y-4">
        <h1 className="text-2xl font-bold">Reports</h1>

        {!showReport ? (
          <ReportSettingsCard
            range={range}
            onRangeChange={changeRange}
            branches={branches}
            siteLabel={isGroup ? "Account" : "Branch"}
            allLabel={isGroup ? "All accounts" : "All branches"}
            branchId={branchId}
            onBranchChange={changeBranch}
            sensors={sensors}
            selectedIds={selectedIds}
            allSelected={allSelected}
            onToggleAll={toggleAll}
            onToggleSensor={toggleSensor}
            onHideSensor={isGroup ? undefined : hideSensor}
            onGenerate={generate}
            generating={generating || switching}
          />
        ) : (
          <ReportActionBar
            range={range}
            sensorCount={reportSensors.length}
            busy={pdfBusy}
            leaving={switching}
            onBack={backToSettings}
            onPrint={handlePrint}
            onDownloadPdf={downloadPDF}
            onDownloadCsv={downloadCSV}
            onShare={handleShare}
            mailtoHref={mailtoHref}
          />
        )}
      </div>

      {loadError && (
        <p role="alert" className="mb-4 rounded-md border border-alert-border bg-alert-soft px-4 py-3 text-sm text-alert-text">
          {loadError}
        </p>
      )}

      {showReport && (
        <ReportPreview
          sensors={reportSensors}
          customerName={customerName}
          timezone={timezone}
          periodStart={periodStart}
          now={now}
          periodLabel={periodLabel}
          tzNote={tzNote}
        />
      )}
    </div>
  );
}
