import { selectedShiftPeriods } from "../utils/dashboardPeriods";
import { getAuthSession } from "../auth/sessionService";
import { loadMaster } from "./dataAccess";
import { siteFor } from "./equipmentRosterService";
import type { DashboardFilters } from "../types/fleet";
import { ceChassis, cePin, ceRoster } from "../utils/volvoCe";

interface MeterWindow { count:number; start?:number; end?:number; hours:number|null; estimated?:boolean }
interface Machine {
  meters?: Partial<Record<"hours"|"idle"|"litres",[string|null,number|null]>>;
  period?: { hours:number|null; idle:number|null; litres:number|null; coverage?:{idle:MeterWindow;fuel:MeterWindow} } | null;
  pin: string;
  serial: string | null;
  chassis: string | null;
  model: string | null;
  hours: number | null;
  idle: number | null;
  litres: number | null;
  level: number | null;
  running: boolean | null;
  engineAt: string | null;
  lastReading: string | null;
}

const base = (import.meta.env.VITE_AUTH_API_BASE_URL ?? "https://cmll-fms-api-b3-783.azurewebsites.net/api").replace(/\/$/, "");

export function isVolvoCeView(filters: DashboardFilters) {
  return (!filters.fleetGroup || filters.fleetGroup === "Excavators") && filters.assetCategory === "HEMM" && filters.company === "Volvo";
}

export async function loadCeFleet(filters: DashboardFilters, allowRosterOnly=false, refresh=false) {
  const token = getAuthSession()?.token;
  if (!token) throw new Error("Please sign in.");
  // One upstream sync per click, even when the selection covers multiple shifts.
  let refreshNotice = "";
  if (refresh) {
    try {
      const result = await fetch(base + "/integrations/volvo-ce/vehicles", {
        method: "POST", headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(90000),
      });
      if (!result.ok) refreshNotice = result.status === 409
        ? "Volvo CE is already syncing. Showing the last saved readings. Retry shortly."
        : "Volvo CE refresh failed. Showing the last saved readings.";
    } catch {
      refreshNotice = "Could not confirm the Volvo CE refresh. Showing the last saved readings.";
    }
  }
  const roster = ceRoster(await loadMaster());
  const periods = new Map<string, ReturnType<typeof selectedShiftPeriods>>();
  const now = new Date();
  for (const entry of roster) {
    const site = siteFor(entry.location);
    if (site && !periods.has(site.id) && (/volvo/i.test(entry.oem) || /^VCE/i.test(entry.serialNumber))) {
      periods.set(site.id, selectedShiftPeriods({...filters, siteId:site.id}, now));
    }
  }
  const windowKey = (p: DashboardFilters) => new URLSearchParams({
    from:p.dateFrom+"T"+p.timeFrom+":00+05:30", to:p.dateTo+"T"+p.timeTo+":00+05:30"
  }).toString();
  const queries = [...new Set([...periods.values()].flat().map(windowKey))];
  const ranges = new Map<string,string>();
  if (filters.shift==="All" || filters.shift==="ALL_DAY") {
    for (const [id,parts] of periods) {
      if (!parts.length || parts.some((p,i)=>i>0 && (parts[i-1].dateTo!==p.dateFrom || parts[i-1].timeTo!==p.timeFrom))) continue;
      const last=parts[parts.length-1];
      const query=windowKey({...parts[0],dateTo:last.dateTo,timeTo:last.timeTo})+"&coverage=1";
      ranges.set(id,query);
      if (!queries.includes(query)) queries.unshift(query);
    }
  }
  if (!queries.length) queries.push("");
  const results = new Map<string, { machines: Machine[]; syncedAt:string }>();
  let next = 0;
  let unavailable=false;
  await Promise.all(Array.from({length:Math.min(3,queries.length)},async()=>{
    while(next<queries.length) {
      if(unavailable) return;
      const query=queries[next++];
      const response=await fetch(base+"/integrations/volvo-ce/vehicles?"+query,{
        headers:{Authorization:"Bearer "+token},signal:AbortSignal.timeout(30000)
      });
      if(allowRosterOnly && response.status===503) { unavailable=true; return; }
      if(!response.ok) throw new Error("Volvo CE synchronization unavailable.");
      results.set(query,await response.json());
    }
  }));
  if(unavailable) results.clear();
  const {machines,syncedAt}=results.get(queries[0]) ?? {machines:[],syncedAt:""};
  const rows = roster.map(entry => {
    const pin=entry.serialNumber;
    const reading=machines.find(m=>m.pin===pin) ?? machines.find(m=>cePin(m.pin)===pin);
    const machine:Machine=reading ?? {pin,chassis:ceChassis.get(pin)!,serial:null,model:entry.model,hours:null,
      idle:null,litres:null,level:null,running:null,engineAt:null,lastReading:null};
    const site = entry && siteFor(entry.location);
    const shifts = (periods.get(site?.id ?? "") ?? []).map(p=>({
      date:p.dateFrom,shift:p.shift,
      period:results.get(windowKey(p))?.machines.find(m=>cePin(m.pin)===pin)?.period
    }));
    const sum = (field:"hours"|"idle"|"litres") => {
      const values = shifts.flatMap(s=>s.period?.[field] ?? []);
      return values.length ? values.reduce((a,b)=>a+b,0) : null;
    };
    const range=results.get(ranges.get(site?.id ?? "") ?? "")?.machines.find(m=>cePin(m.pin)===pin)?.period;
    const period = range?.coverage ? range : {hours:sum("hours"),idle:sum("idle"),litres:sum("litres")};
    return { ...machine, pin, period, shifts, inFeed: !!reading, masterPin:pin, equipment: entry.equipment, site,
      location: site?.name || entry?.location || "Unassigned", model: entry?.model || machine.model || "—" };
  });
  return { rows, syncedAt, unavailable, refreshNotice };
}
export type CeFleet = Awaited<ReturnType<typeof loadCeFleet>>;
