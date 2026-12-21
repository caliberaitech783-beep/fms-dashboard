import { selectedShiftPeriods } from "../utils/dashboardPeriods";
import { getAuthSession } from "../auth/sessionService";
import { loadMaster } from "./dataAccess";
import { siteFor } from "./equipmentRosterService";
import type { DashboardFilters } from "../types/fleet";
import { ceChassis, matchCeEquipment } from "../utils/volvoCe";

interface Machine {
  period?: { hours:number|null; idle:number|null; litres:number|null } | null;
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

export async function loadCeFleet(filters: DashboardFilters, allowRosterOnly=false) {
  const token = getAuthSession()?.token;
  if (!token) throw new Error("Please sign in.");
  const roster = await loadMaster();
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
  const connected = new Set(machines.map(m=>matchCeEquipment(m,roster)?.serialNumber));
  const missing: Machine[] = roster.filter(e=>ceChassis.has(e.serialNumber) && !connected.has(e.serialNumber))
    .map(e=>({pin:e.serialNumber,chassis:ceChassis.get(e.serialNumber)!,serial:null,model:e.model,hours:null,
      idle:null,litres:null,level:null,running:null,engineAt:null,lastReading:null}));
  const rows = [...machines,...missing].map(machine => {
    const entry = matchCeEquipment(machine, roster);
    const site = entry && siteFor(entry.location);
    const shifts = (periods.get(site?.id ?? "") ?? []).map(p=>({
      date:p.dateFrom,shift:p.shift,
      period:results.get(windowKey(p))?.machines.find(m=>m.pin===machine.pin)?.period
    }));
    const sum = (field:"hours"|"idle"|"litres") => {
      const values = shifts.flatMap(s=>s.period?.[field] ?? []);
      return values.length ? values.reduce((a,b)=>a+b,0) : null;
    };
    const period = {hours:sum("hours"),idle:sum("idle"),litres:sum("litres")};
    return { ...machine, period, shifts, inFeed: !missing.includes(machine), masterPin:entry?.serialNumber || machine.pin, equipment: entry?.equipment || machine.pin, site,
      location: site?.name || entry?.location || "Unassigned", model: entry?.model || machine.model || "—" };
  });
  return { rows, syncedAt, unavailable };
}
export type CeFleet = Awaited<ReturnType<typeof loadCeFleet>>;
