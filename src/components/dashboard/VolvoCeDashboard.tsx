import { useState } from "react";
import type { DashboardFilters } from "../../types/fleet";
import type { CeFleet } from "../../services/volvoCeService";
import { formatDateTime } from "../../utils/formatters";
import { cePerformance } from "../../utils/cePerformance";
import { CategoryDashboard } from "./CategoryDashboard";
import "./management.css";

type Row = CeFleet["rows"][number];
function latestMeter(row:Row,key:"hours"|"idle"|"litres") {
  const sample=row.meters?.[key];
  return sample?.[0] && Number.isFinite(Date.parse(sample[0])) && sample[1]!=null
    ? formatDateTime(sample[0]) : "No reading";
}

function readingStatus(row:Row,from:string) {
  if (!row.inFeed) return "Absent from Volvo";
  if (!row.lastReading) return "No Volvo readings";
  const stamp=formatDateTime(row.lastReading);
  if (Date.parse(row.lastReading)<Date.parse(from+"T00:00:00+05:30")) return stamp+" · before period";
  if (row.hours==null && row.idle==null && row.litres==null) return stamp+" · no meters";
  return stamp;
}
function meterSpan(row:Row, field:"fuel"|"idle") {
  const meter=row.period.coverage?.[field];
  if (meter?.start==null || meter.end==null) return "No readings";
  const stamp=(t:number)=>formatDateTime(new Date(t).toISOString());
  if (meter.count===1) return stamp(meter.start);
  return stamp(meter.start)+" – "+stamp(meter.end)+(meter.hours==null?" · unmatched":" · "+meter.hours.toFixed(2)+" engine h"+(meter.estimated?" (estimated)":""));
}
function engine(row: Row) {
  if (!row.inFeed) return "Absent from feed";
  if (row.running == null || !row.engineAt) return "Unknown";
  if (!(Date.now() - Date.parse(row.engineAt) < 30 * 60000)) return "Stale";
  return row.running ? "Running" : "Off";
}

function performancePreview(rows: Row[],from:string) {
  const report = cePerformance(rows, false);
  const range = rows.some(row=>row.period.coverage);
  const columns = ["Door no", "Machine S/N", "Product group", "Model", "Site", "Engine hours",
    "Working hours", "Idle hours", "Fuel (L)", "Avg fuel (L/h)", "Work (%)", "Idling (%)",
    range ? "Fuel / idle readings" : "Fuel shifts", "Last reading"];
  return {
    ...report, columns,
    notice: report.notice + " A dash means insufficient or unmatched readings.",
    rows: report.rows.map((r, i) => ({
      ...r, "Hours / shifts": r["Hours / shifts"], "Idle / shifts": r["Idle / shifts"], "Door no": r.Asset, "Machine S/N": r["PIN 17"], "Product group": "Excavator",
      "Engine hours": r["Machine hours"], "Working hours": r["Working (h)"], "Idle hours": r["Idle (h)"],
      "Idling (%)": r["Idle (%)"], "Fuel shifts": r["Fuel / shifts"],
      "Fuel / idle readings": [rows[i].period.coverage?.fuel.count ?? 0, rows[i].period.coverage?.idle.count ?? 0].join(" / "),
      "Last reading": readingStatus(rows[i],from),
    })),
  };
}

export default function VolvoCeDashboard({ fleet, filters, onFiltersChange }: {
  fleet: CeFleet; filters: DashboardFilters; onFiltersChange: (filters: DashboardFilters) => void;
}) {
  const [all, setAll] = useState(false);
  const rows = all ? fleet.rows : fleet.rows.filter(row =>
    (!filters.region || filters.region === row.site?.location) &&
    (filters.siteId === "All" || filters.siteId === row.site?.id) &&
    (filters.contractType === "All" || filters.contractType === row.site?.contractType) &&
    (filters.modelNumber === "All" || filters.modelNumber === row.model));
  const delayed = Date.now() - Date.parse(fleet.syncedAt) > 30 * 60000;
  const preview = performancePreview(rows,filters.dateFrom);
  return <div className="space-y-2">
    <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-coal-700">
      <span role="status"><strong>Volvo CE</strong> · Last sync {formatDateTime(fleet.syncedAt)} · Every 15 minutes
        {delayed && " · Sync delayed"} · {all ? "All machines" : "Selected fleet"} · {rows.filter(r => r.inFeed).length} of {rows.length} listed by Volvo
      </span>
      <button className="rounded-lg border border-coal-200 bg-white px-3 py-1 font-semibold text-ore-700" aria-pressed={all} onClick={() => setAll(!all)}>
        {all ? "Use dashboard filters" : "Show all machines (" + fleet.rows.length + ")"}
      </button>
    </div>
    {fleet.refreshNotice && <p role="alert" className="rounded-lg bg-amber-50 p-2 text-sm text-amber-900">{fleet.refreshNotice}</p>}
    <CategoryDashboard preview={preview} filters={{...filters, fleetGroup:"Excavators"}} onFiltersChange={onFiltersChange} />
    {rows.length > 0 && <details className="rounded-xl border border-coal-200 bg-white p-4 text-sm">
      <summary className="cursor-pointer font-semibold">Engine status, fuel level and lifetime meters</summary>
      <div className="mt-3 overflow-auto"><table className="w-full whitespace-nowrap text-left">
        <thead><tr>{["Door no","Engine","Fuel level","Lifetime (h)","Lifetime idle (h)","Lifetime fuel (L)","Hours / shifts","Idle / shifts","Last reading","Engine hours as of","Idle as of","Fuel as of",...(rows.some(r=>r.period.coverage)?["Fuel interval","Idle interval"]:[])].map(h => <th className="p-2" key={h}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((row,i) => <tr key={row.pin} className="border-t border-coal-100">
          {[row.equipment,engine(row),row.level == null ? "—" : row.level+"%",row.hours,row.idle,row.litres,
            preview.rows[i]["Hours / shifts"],preview.rows[i]["Idle / shifts"],preview.rows[i]["Last reading"],
            latestMeter(row,"hours"),latestMeter(row,"idle"),latestMeter(row,"litres"),
            ...(rows.some(r=>r.period.coverage)?[meterSpan(row,"fuel"),meterSpan(row,"idle")]:[])].map((v,j) =>
              <td key={j} className="p-2">{typeof v === "number" ? v.toLocaleString("en-IN",{maximumFractionDigits:2}) : v ?? "—"}</td>)}
        </tr>)}</tbody>
      </table></div>
    </details>}
  </div>;
}
