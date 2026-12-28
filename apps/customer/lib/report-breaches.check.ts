// Checks the report's breach rule against hand-built readings.
//
//   node --experimental-strip-types apps/customer/lib/report-breaches.check.ts

import { sustainedBreachIds, graceMs, type JudgedReading } from "./report-breaches.ts";

const T0 = Date.parse("2026-12-01T10:00:00Z");
const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();
/** A reading at `minutes` past T0; `bound` is which limit it broke. */
const r = (id: string, minutes: number, bound: "min" | "max" | null): JudgedReading => ({ id, recordedAt: at(minutes), bound });

let failures = 0;
function expect(name: string, got: Set<string>, want: string[]) {
  const ok = got.size === want.length && want.every((id) => got.has(id));
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}${ok ? "" : ` — got {${[...got].join(",")}}, want {${want.join(",")}}`}`);
  if (!ok) failures++;
}

const grace = graceMs(45);

expect("single blip is not a breach",
  sustainedBreachIds([r("a", 0, null), r("b", 15, "max"), r("c", 30, null)], [], grace),
  []);

expect("three consecutive readings fall short of the grace",
  sustainedBreachIds([r("a", 0, "max"), r("b", 15, "max"), r("c", 30, "max"), r("d", 45, null)], [], grace),
  []);

expect("four consecutive readings are a breach",
  sustainedBreachIds([r("a", 0, "max"), r("b", 15, "max"), r("c", 30, "max"), r("d", 45, "max"), r("e", 60, null)], [], grace),
  ["a", "b", "c", "d"]);

expect("runs do not accumulate across an in-range reading",
  sustainedBreachIds([r("a", 0, "max"), r("b", 15, "max"), r("c", 30, null), r("d", 45, "max"), r("e", 60, "max")], [], grace),
  []);

expect("a breach that began before the period counts from its alert",
  sustainedBreachIds([r("a", 0, "max"), r("b", 15, null)], [{ type: "max", triggeredAt: at(-60), comment: null }], grace),
  ["a"]);

expect("an alert on the other bound is ignored",
  sustainedBreachIds([r("a", 0, "max"), r("b", 15, null)], [{ type: "min", triggeredAt: at(-60), comment: null }], grace),
  []);

expect("an alert later than the first reading does not extend the run",
  sustainedBreachIds([r("a", 0, "max"), r("b", 15, null)], [{ type: "max", triggeredAt: at(5), comment: null }], grace),
  []);

expect("a mid-period run is not stretched by an earlier alert",
  sustainedBreachIds([r("a", 0, null), r("b", 15, "max"), r("c", 30, null)], [{ type: "max", triggeredAt: at(-120), comment: null }], grace),
  []);

expect("zero grace flags every breach",
  sustainedBreachIds([r("a", 0, "max"), r("b", 15, null)], [], graceMs(0)),
  ["a"]);

expect("a run still open at the period end counts by its span",
  sustainedBreachIds([r("a", 0, "min"), r("b", 15, "min"), r("c", 30, "min"), r("d", 45, "min")], [], grace),
  ["a", "b", "c", "d"]);

expect("descending input gives the same answer",
  sustainedBreachIds([r("d", 45, "max"), r("c", 30, "max"), r("b", 15, "max"), r("a", 0, "max")], [], grace),
  ["a", "b", "c", "d"]);

if (failures > 0) process.exit(1);
