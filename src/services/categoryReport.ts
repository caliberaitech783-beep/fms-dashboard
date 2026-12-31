import type { DashboardFilters } from "../types/fleet";
import type { ReportPreview, ReportType } from "../types/reports";
import { loadMaster } from "./dataAccess";
import { siteFor } from "./equipmentRosterService";
import { fetchLiuGongReport } from "./liugongService";
import { loadCeFleet } from "./volvoCeService";
import { cePerformance } from "../utils/cePerformance";

export function equipmentView(f: DashboardFilters) {
  return !!f.fleetGroup && f.fleetGroup !== "All" && f.fleetGroup !== "Trucks";
}

function matches(f: DashboardFilters, site: ReturnType<typeof siteFor>, model: string) {
  return (!f.region || f.region === site?.location) && (f.siteId === "All" || site?.id === f.siteId)
    && (f.contractType === "All" || f.contractType === site?.contractType)
    && (f.modelNumber === "All" || f.modelNumber === model);
}

export async function categoryReport(reportType: ReportType, f: DashboardFilters): Promise<ReportPreview> {
  const base = { reportType, generatedAt: new Date().toISOString() };
  if (f.fleetGroup === "Payloaders") {
    const rows = (await loadMaster()).filter(r => /loader|856H/i.test(r.category + " " + r.model)
      && !/electric|\bEV\b|856\s*HE/i.test(r.category + " " + r.model) && !/^CLG856HE/i.test(r.serialNumber)
      && (f.company === "All" || f.company.toLowerCase() === r.oem.toLowerCase())
      && matches(f, siteFor(r.location), r.model))
      .map(r => ({ "Door no": r.equipment, "Machine S/N": r.serialNumber, OEM:r.oem, Model:r.model, Site:r.location, "Road status":r.roadStatus }));
    return { ...base, rows, columns:["Door no","Machine S/N","OEM","Model","Site","Road status"],
      notice:"Equipment Master inventory only. Diesel payloader telemetry is unavailable." };
  }
  if (f.fleetGroup === "EV" || f.company === "LiuGong") return fetchLiuGongReport(reportType, {...f,company:"LiuGong"});
  const onlyVolvo = f.company === "Volvo";
  const [ce, lg] = await Promise.all([
    loadCeFleet(f,onlyVolvo && reportType==="Utilization Report").catch(() => null),
    onlyVolvo ? null : fetchLiuGongReport(reportType, {...f, company:"LiuGong"}),
  ]);
  const rows: ReportPreview["rows"] = [];
  const identity = ["Door no","Machine S/N","OEM","Model","Site"];
  const split = reportType === "Shift-wise Fuel Report";
  if (onlyVolvo && ce && (split || reportType === "Utilization Report")) {
    const result=cePerformance(ce.rows.filter(r=>matches(f,r.site,r.model)),split);
    if(ce.unavailable) {
      result.notice="Volvo CE is unavailable. Only the Equipment Master export list is shown.";
      for(const row of result.rows) row.Feed="Unavailable";
    }
    return result;
  }
  const columns = [...identity, ...(split ? ["Date","Shift"] : []), "Engine hours","Idle hours","Fuel (L)","Avg fuel (L/h)","Idling (%)",
    ...(onlyVolvo ? ["Lifetime hours","Lifetime idle (h)","Lifetime fuel (L)","Fuel level (%)","Last reading"] : [])];
  for (const r of ce?.rows ?? []) {
    if (!matches(f,r.site,r.model)) continue;
    for (const part of split ? r.shifts : [{period:r.period,date:"",shift:""}]) {
    const {hours, idle, litres}=part.period ?? {};
      const coverage=part.period?.coverage;
      const fuelHours=coverage?coverage.fuel.hours:hours;
      const idleHours=coverage?coverage.idle.hours:hours;
    rows.push({"Door no":r.equipment,"Machine S/N":r.pin,OEM:"Volvo",Model:r.model,Site:r.location, ...(split ? {Date:part.date,Shift:part.shift} : {}),
      "Engine hours":hours ?? null,"Idle hours":idle ?? null,"Fuel (L)":litres ?? null,
      "Avg fuel (L/h)":fuelHours && litres!=null ? Number((litres/fuelHours).toFixed(2)) : null,
      "Idling (%)":idleHours && idle!=null ? Number((idle*100/idleHours).toFixed(2)) : null,
      ...(onlyVolvo ? {"Lifetime hours":r.hours,"Lifetime idle (h)":r.idle,"Lifetime fuel (L)":r.litres,"Fuel level (%)":r.level,"Last reading":r.lastReading}
        : {})});
    }
  }
  for (const r of lg?.rows ?? []) rows.push(Object.fromEntries(columns.map(k=>[k,k==="OEM"?"LiuGong":r[k] ?? null])));
  return { ...base, rows, columns, oem:onlyVolvo?"Volvo CE":"Multiple",
    notice:[!ce && "Volvo CE unavailable.", "Volvo CE period values require two timestamped readings in the selected window. Lifetime totals are separate.",
      lg?.error?.message ?? lg?.notice].filter(Boolean).join(" ") };
}
