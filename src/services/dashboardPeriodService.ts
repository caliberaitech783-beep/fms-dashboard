import { eicherMeters } from "./adapters/eicherLiveService";
import type { DashboardFilters, FleetTelemetryRecord, Vehicle } from "../types/fleet";
import { isLiveOemSource } from "../utils/filters";
import { reportTelemetry, selectedShiftPeriods } from "../utils/dashboardPeriods";
import { fetchLiuGongReport } from "./liugongService";
import { fetchVolvoDriverStandstillReport } from "./volvoDriverReportService";
import { fetchScaniaDriverStandstillReport } from "./scaniaReportService";

function fetchPeriod(period: DashboardFilters, now: Date) {
  return period.company === "Volvo" ? fetchVolvoDriverStandstillReport(period, { requestedAt: now }) : fetchScaniaDriverStandstillReport(period);
}

// Only start a single, unambiguous shift before the fleet roster arrives.
export function startDashboardPeriod(filters: DashboardFilters, now: Date) {
  if (filters.siteId === "All" || !["Volvo", "Scania"].includes(filters.company) || filters.assetCategory === "HEMM") return;
  try {
    const periods = selectedShiftPeriods(filters, now);
    if (periods.length === 1) return fetchPeriod(periods[0], now).catch(() => null);
  } catch { /* Report invalid ranges through the normal period validation below. */ }
}

function waitForReport(signal?: AbortSignal) {
  return new Promise<void>(resolve => {
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, 5000);
    signal?.addEventListener("abort", finish, { once: true });
  });
}

export async function dashboardPeriodRecords(filters: DashboardFilters, vehicles: Vehicle[], snapshots: FleetTelemetryRecord[], filteredRecords: FleetTelemetryRecord[], onProgress?: (records: FleetTelemetryRecord[], notice?: string) => void, signal?: AbortSignal, now = new Date(), started?: ReturnType<typeof startDashboardPeriod>) {
  const records = filteredRecords.filter((record) => !isLiveOemSource(record.source));
  const live = vehicles.filter((vehicle) => isLiveOemSource(vehicle.source));
  const jobs: Array<() => Promise<void>> = [];
  const issues = new Set<string>();
  const saved = new Map<DashboardFilters, FleetTelemetryRecord[]>();
  const publish = () => {
    if (signal?.aborted || !onProgress) return;
    onProgress([...records, ...Array.from(saved.values()).flat()], saved.size ? "Showing saved Volvo data while refreshing." : undefined);
  };
  const sites = [...new Set(live.map((vehicle) => vehicle.siteId).filter((site): site is string => Boolean(site)))];
  for (const siteId of sites) {
    for (const company of ["Volvo", "Scania"] as const) {
      const siteVehicles = live.filter((v) => v.siteId === siteId && v.company === company);
      if (!siteVehicles.length) continue;
      let periods: DashboardFilters[];
      try { periods = selectedShiftPeriods({ ...filters, siteId, company }, now); }
      catch (error) { issues.add((error as Error).message); continue; }
      for (const period of periods) jobs.push(async () => {
        try {
          let preview = await (started ?? fetchPeriod(period, now));
          // A 200 response can include the last saved shift while its refresh is queued.
          // Never add it to completed totals alongside the replacement.
          if (preview?.processing && preview.period && preview.rows.length && onProgress && !signal?.aborted) {
            const rows = reportTelemetry(preview, siteVehicles, snapshots);
            if (rows.length) {
              saved.set(period, rows);
              publish();
            }
          }
          // Keep the same cutoff for the queued job, even across a shift boundary.
          for (let attempt = 0; preview?.processing && signal && !signal.aborted && attempt < 24; attempt++) {
            await waitForReport(signal);
            if (signal.aborted) return;
            preview = await fetchPeriod(period, now);
          }
          if (!preview || preview.processing) {
            issues.add(preview ? `${company}: report still processing. Refresh shortly.` : `${company}: shift report unavailable.`);
            return;
          }
          const rows = reportTelemetry(preview, siteVehicles, snapshots);
          if (rows.length) saved.delete(period);
          records.push(...rows);
          if (!preview.period || preview.error || !rows.length) issues.add(`${company}: some selected site/shift data is unavailable.`);
        } catch { issues.add(`${company}: some selected site/shift data is unavailable.`); }
        finally {
          completed++;
          if (completed < jobs.length && !signal?.aborted && Date.now() - lastProgress >= 150) {
            lastProgress = Date.now();
            publish();
          }
        }
      });
    }
  }
  const eicher = live.filter(v=>v.company==="Eicher" && v.siteId);
  if (eicher.length) {
    const windows = new Map<string,{period:DashboardFilters; ids:Set<string>}>();
    for (const siteId of new Set(eicher.map(v=>v.siteId!))) {
      for (const period of selectedShiftPeriods({...filters,siteId},now)) {
        const key=[period.dateFrom,period.timeFrom,period.dateTo,period.timeTo].join("|");
        if (!windows.has(key)) windows.set(key,{period,ids:new Set()});
        eicher.filter(v=>v.siteId===siteId).forEach(v=>windows.get(key)!.ids.add(v.id));
      }
    }
    for (const {period:p,ids} of windows.values()) jobs.push(async()=>{
      const from=p.dateFrom+"T"+p.timeFrom+":00+05:30", to=p.dateTo+"T"+p.timeTo+":00+05:30";
      try {
        const meters=await eicherMeters(from,to);
        for (const r of snapshots) {
          if (r.company!=="Eicher" || !ids.has(r.vehicleId)) continue;
          const m=meters.get(r.trackerId);
          if (!m || (m.km==null && m.hours==null && m.litres==null)) continue;
          records.push({...r,id:r.id+"-"+from,date:p.dateFrom,timestamp:to,shift:p.shift as FleetTelemetryRecord["shift"],
            distanceKm:m.km,engineHours:m.hours,runningHours:m.hours,fuelConsumedLitres:m.litres,
            truckEfficiencyKmPerLitre:m.km!=null && m.litres && m.litres>0 ? m.km/m.litres : null,
            idlePercentage:null,idleHours:null,rawMetrics:{periodData:true}});
        }
      } catch { issues.add("Eicher period readings unavailable."); }
      finally { completed++; }
    });
    issues.add("Eicher totals require two meter readings within the shift. Live locations are shown separately.");
  }
  const machines = live.filter(v => v.company === "LiuGong" && v.siteId);
  if (machines.length) jobs.push(async () => {
    const preview = await fetchLiuGongReport("LiuGong Report", { ...filters, company: "LiuGong" });
    records.push(...reportTelemetry(preview, machines));
    const message = preview.error?.message || preview.notice;
    if (message) issues.add(message);
    completed++;
  });
  let next = 0;
  let completed = 0;
  let lastProgress = 0;
  await Promise.all(Array.from({ length: Math.min(3, jobs.length) }, async () => {
    while (!signal?.aborted && next < jobs.length) await jobs[next++]();
  }));
  const unsupported = [...new Set(live.filter((v) => !["Volvo", "Scania", "LiuGong","Eicher"].includes(v.company) || !v.siteId).map((v) => v.company))];
  if (unsupported.length) issues.add(`Shift consumption unavailable for ${unsupported.join(", ")}; cumulative readings are excluded.`);
  if (saved.size) {
    issues.add("Volvo refresh incomplete. Showing saved readings for the same shift.");
    for (const rows of saved.values()) records.push(...rows);
  }
  if (live.length && !records.length && !unsupported.length && !issues.size) issues.add("No consumption data is available for the selected shift / period.");
  return { records, notice: [...issues].join(" "), live: live.length > 0 };
}
