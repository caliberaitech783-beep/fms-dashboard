import { getAuthSession } from "../auth/sessionService";
import { loadMaster } from "./dataAccess";
import { siteFor } from "./equipmentRosterService";
import type { DashboardFilters } from "../types/fleet";
import { matchCeEquipment } from "../utils/volvoCe";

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

export async function loadCeFleet(filters: DashboardFilters) {
  const token = getAuthSession()?.token;
  if (!token) throw new Error("Please sign in.");
  const query = new URLSearchParams({from: filters.dateFrom+"T"+filters.timeFrom+":00+05:30",to: filters.dateTo+"T"+filters.timeTo+(filters.timeTo==="23:59"?":59":":00")+"+05:30"});
  const [response, roster] = await Promise.all([
    fetch(base + "/integrations/volvo-ce/vehicles?"+query, {
      headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(30000),
    }),
    loadMaster(),
  ]);
  if (!response.ok) throw new Error("Volvo CE synchronization unavailable.");
  const { machines, syncedAt }: { machines: Machine[]; syncedAt: string } = await response.json();
  const rows = machines.map(machine => {
    const entry = matchCeEquipment(machine, roster);
    const site = entry && siteFor(entry.location);
    return { ...machine, equipment: entry?.equipment || machine.pin, site,
      location: site?.name || entry?.location || "Unassigned", model: entry?.model || machine.model || "—" };
  });
  return { rows, syncedAt };
}
export type CeFleet = Awaited<ReturnType<typeof loadCeFleet>>;
