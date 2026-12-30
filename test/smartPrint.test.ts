import assert from "node:assert/strict";
import test from "node:test";
import { defaultPrintOptions, columnKey, emptyColumns, isNumeric, numericColumns, planPrint, sectionKey, type PrintOptions, type PrintTable } from "../src/smartPrint/model.ts";
import { paginate } from "../src/smartPrint/render.ts";
import { reportPrintJob } from "../src/smartPrint/sources.ts";
import type { DashboardFilters } from "../src/types/fleet.ts";
import type { ReportPreview } from "../src/types/reports.ts";

const table = (columns: string[], value = "123.45", rows = 5): PrintTable => ({ title: "T", columns, rows: Array.from({ length: rows }, () => ({ kind: "row", cells: columns.map(() => value) })) });
const names = (count: number) => Array.from({ length: count }, (_, i) => `Measurement ${i + 1}`);
const plan = (tables: PrintTable[], options: Partial<PrintOptions> = {}) => planPrint(tables, { ...defaultPrintOptions, ...options });

test("a narrow table prints upright and a wide one sideways", () => {
  assert.equal(plan([table(names(5))]).orientation, "portrait");
  assert.equal(plan([table(names(12))]).orientation, "landscape");
  assert.equal(plan([table(names(5)), table(names(12))]).orientation, "landscape");
});

test("a table too wide for the paper is split without losing a column, and repeats the first column", () => {
  const { parts, fontPt } = plan([table(names(40))]).tables[0];
  assert.ok(parts.length > 1);
  assert.ok(fontPt >= 8);
  assert.ok(parts.every(part => part.columns[0] === 0));
  assert.deepEqual(parts.flatMap(part => part.columns.slice(1)), Array.from({ length: 39 }, (_, i) => i + 1));
  parts.forEach(part => assert.ok(Math.abs(part.widths.reduce((a, b) => a + b, 0) - 100) < 1e-6));
  assert.ok(plan([table(names(40))], { paper: "A3" }).tables[0].parts.length < parts.length);
});

test("only columns with no value in any row are left out, and they are named", () => {
  const source: PrintTable = { title: "T", columns: ["Vehicle", "Fuel", "AdBlue"], rows: [
    { kind: "total", cells: ["Total", "0", "5"] }, { kind: "row", cells: ["V-1", "0", "—"] }, { kind: "row", cells: ["V-2", "-", ""] }] };
  assert.deepEqual(emptyColumns(source), [2]);
  assert.deepEqual(plan([source]).tables[0].hiddenEmpty, ["AdBlue"]);
  assert.deepEqual(plan([source], { hideEmpty: false }).tables[0].parts[0].columns, [0, 1, 2]);
});

test("columns and sections that the person switched off are not printed", () => {
  const tables = [table(names(3)), table(names(3))];
  const result = plan(tables, { excluded: new Set([columnKey(0, 1), sectionKey("table:1")]) });
  assert.equal(result.tables.length, 1);
  assert.deepEqual(result.tables[0].parts[0].columns, [0, 2]);
});

test("numbers, units and durations align right, but identifiers do not", () => {
  for (const value of ["1,234.5", "-3", "45%", "2:05", "88.6 L", "12 km/h"]) assert.ok(isNumeric(value), value);
  for (const value of ["V-605", "Sasti OC", "2026-09-16", "—"]) assert.ok(!isNumeric(value), value);
  assert.deepEqual(numericColumns(table(["Id", "Fuel"])), [false, true]);
});

const node = (name: string) => ({ name }) as unknown as HTMLElement;
const row = (name: string, kind: "row" | "group" = "row", height = 10) => ({ node: node(name), height, kind });
test("pages keep every row in order and never strand a heading or group title", () => {
  const rows = Array.from({ length: 48 }, (_, i) => row(`r${i}`, i % 7 === 0 ? "group" : "row"));
  const build = () => ({ table: {} as HTMLTableElement, body: {} as HTMLElement });
  const pages = paginate([{ type: "block", node: node("intro"), height: 70 }, { type: "block", node: node("heading"), height: 10, keepWithNext: true }, { type: "table", build, head: 10, rows }], 100);
  assert.equal(pages[0].content.length, 1, "the heading moves to the page of its table");
  const printed = pages.flatMap(page => page.content.flatMap(entry => entry.type === "table" ? entry.rows : []));
  assert.deepEqual(printed, rows.map(item => item.node));
  pages.forEach(page => {
    assert.ok(page.used <= 100);
    const last = page.content[page.content.length - 1];
    if (last.type === "table") assert.notEqual(rows.find(item => item.node === last.rows[last.rows.length - 1])?.kind, "group");
  });
});
test("a row taller than a page is still printed", () => {
  const pages = paginate([{ type: "table", build: () => ({}) as never, head: 10, rows: [row("a"), row("tall", "row", 500), row("b")] }], 100);
  assert.equal(pages.flatMap(page => page.content.flatMap(entry => entry.type === "table" ? entry.rows : [])).length, 3);
});

const filters = { dateFrom: "2026-09-20", dateTo: "2026-09-20", timeFrom: "13:00", timeTo: "21:00", shift: "B", siteId: "site-wcl-majri-ocm", region: "WCL", company: "Volvo", modelNumber: "All", contractType: "All", fleetGroup: "Trucks" } as DashboardFilters;
const preview: ReportPreview = { reportType: "Eicher Report", oem: "Volvo", generatedAt: "2026-09-19T10:00:00Z", columns: ["Vehicle", "Site", "Fuel"], rows: [
  { Vehicle: "V-1", Site: "Sasti", Fuel: 0 }, { Vehicle: "V-2", Site: "Majri", Fuel: null }, { Vehicle: "V-3", Site: "Sasti", Fuel: 1234.567 }],
  period: { date: "2026-09-18", shift: "A", site: "Sasti OC", start: "2026-09-18T05:00:00+05:30", end: "2026-09-18T13:00:00+05:30", timezone: "Asia/Kolkata" } };
test("closed groups print with all their rows, zero stays zero and missing stays a dash", () => {
  const job = reportPrintJob({ title: "R", preview, rows: preview.rows, columns: preview.columns, filters, groupBy: "Site", subGroupBy: "" });
  assert.deepEqual(job.tables[0].rows.map(item => item.cells), [
    ["Site: Sasti (2)"], ["V-1", "Sasti", "0"], ["V-3", "Sasti", "1,234.57"], ["Site: Majri (1)"], ["V-2", "Majri", "—"]]);
});
test("the printed period and site are those of the report, not of later filters", () => {
  const meta = reportPrintJob({ title: "R", preview, rows: preview.rows, columns: preview.columns, filters, groupBy: "", subGroupBy: "" }).meta.join("\n");
  assert.match(meta, /Site: Sasti OC \| Shift A/);
  assert.match(meta, /18 Sept 2026, 05:00 am to 18 Sept 2026, 01:00 pm/);
  assert.doesNotMatch(meta, /Majri/);
});
