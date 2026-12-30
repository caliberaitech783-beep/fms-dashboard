import { DASHBOARD_SITES } from "../constants/sites.ts";
import type { DashboardFilters } from "../types/fleet";
import type { ReportPreview } from "../types/reports";
import { formatReportGroupValue, groupReportRows, type ReportRow } from "../utils/reportExplorer.ts";
import type { PrintChart, PrintJob, PrintKpi, PrintRow, PrintTable, Tone } from "./model.ts";

const timestamp = (value?: string | null) => !value || !Number.isFinite(Date.parse(value)) ? "Not recorded" : new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true,
}).format(new Date(value));
const shiftLabel = (shift: string) => ["All", "ALL_DAY", "All Shifts"].includes(shift) ? "All shifts" : shift === "custom" ? "Custom period"
  : shift.startsWith("Shift") ? shift : `Shift ${shift}`;

export function describeFilters(filters: DashboardFilters): string[] {
  const site = filters.siteId === "All" ? `All ${filters.region ?? ""} sites`.replace("  ", " ")
    : DASHBOARD_SITES.find(item => item.id === filters.siteId)?.name ?? filters.siteId;
  return [
    [`Equipment: ${filters.fleetGroup && filters.fleetGroup !== "All" ? filters.fleetGroup : "All fleet"}`,
      `OEM: ${filters.company === "All" ? "All OEMs" : filters.company}`, `Site: ${site}`, shiftLabel(filters.shift),
      filters.modelNumber !== "All" ? `Model: ${filters.modelNumber}` : "",
      filters.contractType !== "All" ? `Work: ${filters.contractType}` : ""].filter(Boolean).join(" | "),
    `Period (IST): ${timestamp(`${filters.dateFrom}T${filters.timeFrom}:00+05:30`)} to ${timestamp(`${filters.dateTo}T${filters.timeTo}:00+05:30`)}`,
  ];
}

export const printValue = (value: string | number | null | undefined) => value === null || value === undefined || value === "" ? "—"
  : typeof value === "number" ? value.toLocaleString("en-IN", { maximumFractionDigits: 2 }) : String(value);

export interface ReportPrintInput {
  title: string;
  preview: ReportPreview;
  /** All rows in the order shown on screen. */
  rows: ReportRow[];
  columns: string[];
  filters: DashboardFilters;
  groupBy: string;
  subGroupBy: string;
  summary?: ReportRow | null;
  header?: (column: string) => string;
  tone?: (column: string, value: string | number | null) => Tone;
}

/** Groups print open, because a closed group on paper hides its rows. */
export function reportPrintJob(input: ReportPrintInput): PrintJob {
  const { preview, rows, filters, header = column => column } = input;
  const build = (title: string, columns: string[]): PrintTable => {
    const line = (row: ReportRow, kind: PrintRow["kind"] = "row"): PrintRow => ({
      kind, cells: columns.map(column => printValue(row[column])),
      tones: kind === "row" && input.tone ? columns.map(column => input.tone!(column, row[column] ?? null)) : undefined,
    });
    const group = (column: string, value: string | number | null, count: number, level: number): PrintRow =>
      ({ kind: "group", level, cells: [`${header(column)}: ${formatReportGroupValue(value)} (${count})`] });
    const body = input.groupBy
      ? groupReportRows(rows, input.groupBy, input.subGroupBy).flatMap(outer => [
        group(input.groupBy, outer.value, outer.rows.length, 0),
        ...(input.subGroupBy
          ? outer.subgroups.flatMap(inner => [group(input.subGroupBy, inner.value, inner.rows.length, 1), ...inner.rows.map(row => line(row))])
          : outer.rows.map(row => line(row))),
      ])
      : rows.map(row => line(row));
    return { title, columns: columns.map(header), rows: [...(input.summary ? [line(input.summary, "total")] : []), ...body] };
  };

  const period = preview.period;
  const meta = describeFilters(filters);
  // The report's own period and site win over filters changed after it was generated.
  if (period) {
    meta[0] = [`OEM: ${preview.oem || (filters.company === "All" ? "All OEMs" : filters.company)}`,
      period.site ? `Site: ${period.site}` : meta[0].split(" | ").find(part => part.startsWith("Site:"))!,
      period.customTimeRange ? "Custom period" : shiftLabel(period.shift)].join(" | ");
    meta[1] = `Period (IST): ${timestamp(period.start)} to ${timestamp(period.end)}`;
  }
  if (preview.source === "Volvo exports") {
    meta[0] = `OEM: Volvo CE | Source: Volvo exports`;
    meta[1] = `Fuel: ${rows[0]?.["Fuel period"] ?? "—"} | Engine modes: ${rows[0]?.["Mode period"] ?? "—"}`;
  }
  meta.push(`Report generated (IST): ${timestamp(preview.generatedAt)}`);
  return {
    title: input.title, meta, notice: preview.notice || undefined, kpis: [], charts: [],
    tables: preview.ceSections?.map(section => build(section.title, section.columns)) ?? [build("Report rows", input.columns)],
  };
}

const visible = (node: Element) => node.getClientRects().length > 0;
const clean = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim();

function sectionTitle(node: Element, fallback: string) {
  for (let parent = node.parentElement; parent; parent = parent.parentElement) {
    if (parent.matches("details")) return clean(parent.querySelector("summary")?.textContent) || fallback;
    if (parent.matches("section")) {
      const heading = Array.from(parent.querySelectorAll("h1, h2, h3, strong")).find(item => !item.closest("table"));
      if (heading) return clean(heading.textContent);
    }
  }
  return fallback;
}

/** Read what a dashboard page shows: number cards, charts and every row of its tables, including rows scrolled out of view. */
export function capturePage(root: Element, title: string, meta: string[]): PrintJob {
  const kpis: PrintKpi[] = Array.from(root.querySelectorAll("[data-print-kpi]")).filter(visible).map(card => {
    const part = (name: string) => clean(card.querySelector(`[data-kpi="${name}"]`)?.textContent);
    return { label: part("label"), value: part("value"), note: part("note") || undefined };
  });

  const charts: PrintChart[] = Array.from(root.querySelectorAll<SVGSVGElement>(".recharts-wrapper > svg.recharts-surface")).filter(visible).map(svg => {
    const box = svg.getBoundingClientRect();
    const copy = svg.cloneNode(true) as SVGSVGElement;
    // Text colours come from the page stylesheet, which the printed page does not load.
    copy.querySelectorAll(".recharts-cartesian-axis-tick-value").forEach(tick => tick.setAttribute("fill", "#414763"));
    copy.setAttribute("font-family", "Arial, Helvetica, sans-serif");
    return { title: sectionTitle(svg, "Chart"), svg: copy, width: Number(svg.getAttribute("width")) || box.width, height: Number(svg.getAttribute("height")) || box.height };
  });

  const tables: PrintTable[] = Array.from(root.querySelectorAll("table")).filter(visible).flatMap((table, index) => {
    const headers = Array.from(table.tHead?.rows[0]?.cells ?? []);
    const rows = Array.from(table.tBodies).flatMap(body => Array.from(body.rows)).filter(row => row.cells.length === headers.length);
    const kept = headers.flatMap((header, column) => clean(header.textContent) ? [column] : []);
    if (!rows.length || !kept.length) return [];
    return [{
      title: sectionTitle(table, `Table ${index + 1}`),
      columns: kept.map(column => clean(headers[column].textContent)),
      // innerText keeps a line break between a vehicle and the VIN shown below it.
      rows: rows.map(row => ({ kind: "row" as const, cells: kept.map(column => clean(row.cells[column].innerText)) })),
    }];
  });
  return { title, meta, kpis, charts, tables };
}
