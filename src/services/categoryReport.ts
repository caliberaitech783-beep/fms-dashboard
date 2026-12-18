import type { DashboardFilters } from "../types/fleet";
import type { ReportPreview, ReportType } from "../types/reports";
import { loadMaster } from "./dataAccess";
import { siteFor } from "./equipmentRosterService";
import { fetchLiuGongReport } from "./liugongService";
import { loadCeFleet } from "./volvoCeService";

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
    loadCeFleet().catch(() => null),
    onlyVolvo ? null : fetchLiuGongReport(reportType, {...f, company:"LiuGong"}),
  ]);
  const rows: ReportPreview["rows"] = [];
  const identity = ["Door no","Machine S/N","OEM","Model","Site"];
  const columns = [...identity, ...(onlyVolvo
    ? ["Lifetime hours","Lifetime idle (h)","Lifetime fuel (L)","Fuel level (%)","Last reading"]
    : ["Engine hours","Idle hours","Fuel (L)","Avg fuel (L/h)","Idling (%)"])];
  for (const r of ce?.rows ?? []) {
    if (!matches(f,r.site,r.model)) continue;
    rows.push({"Door no":r.equipment,"Machine S/N":r.pin,OEM:"Volvo",Model:r.model,Site:r.location,
      ...(onlyVolvo ? {"Lifetime hours":r.hours,"Lifetime idle (h)":r.idle,"Lifetime fuel (L)":r.litres,"Fuel level (%)":r.level,"Last reading":r.lastReading}
        : {"Engine hours":null,"Idle hours":null,"Fuel (L)":null,"Avg fuel (L/h)":null,"Idling (%)":null})});
  }
  for (const r of lg?.rows ?? []) rows.push(Object.fromEntries(columns.map(k=>[k,k==="OEM"?"LiuGong":r[k] ?? null])));
  return { ...base, rows, columns, oem:onlyVolvo?"Volvo CE":"Multiple",
    notice:[!ce && "Volvo CE unavailable.", onlyVolvo ? "Latest lifetime counters, independent of shift and date." :
      "Volvo CE provides lifetime counters only. Choose Volvo to see them. Period totals include measured values only.",
      lg?.error?.message ?? lg?.notice].filter(Boolean).join(" ") };
}
