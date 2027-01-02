import { applyEquipmentMaster } from "./equipmentRosterService";
import { getAuthSession } from "../auth/sessionService";
import type { DashboardFilters, Vehicle, IntegrationSource } from "../types/fleet";
import type { ReportPreview, ReportType } from "../types/reports";
import { filterVehicles } from "../utils/filters";
import { getWorkbookModelName } from "../constants/modelMake";
const base = (import.meta.env.VITE_AUTH_API_BASE_URL ?? "https://cmll-fms-api-b3-783.azurewebsites.net/api").replace(/\/$/, "");
interface DailyRow { fuelDays?: number; dailyReference?: {date:string;energyKwh?:number;workingHours?:number;idleHours?:number}; chargingStatus?:string; gear?:string; chargeCount?:number; sessionKwh?:number; energyKwh?: number; chargedKwh?: number; chargeHours?: number; batteryPercent?: number; intervals?: number; firstReading?: string; idleSource?: string; distanceKm?: number; efficiency?: number; lifts?: number; serialNumber: string; engineHours: number | null; workingHours: number | null;
  idleHours: number | null; fuelLitres: number | null; fuelRate: number | null;
  idlePercent: number | null; workPercent: number | null; daysReported: number; lastSyncAt: string | null }
interface Payload { byShift?: {shift:string; rows:DailyRow[]}[]; start?: string; end?: string; vehicles: Vehicle[]; rows?: DailyRow[]; notice?: string; generatedAt?: string; integration?: IntegrationSource }
async function request(query = ""): Promise<Payload> {
  const token = getAuthSession()?.token;
  if (!token) throw new Error("Dashboard authentication is required.");
  const response = await fetch(`${base}/integrations/liugong/vehicles${query}`, {
    headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw new Error("LiuGong records could not be loaded.");
  return response.json() as Promise<Payload>;
}
export async function fetchLiuGongVehicles(throwOnFailure = false): Promise<Vehicle[]> {
  try { return (await request()).vehicles; } catch (error) {
    if (throwOnFailure) throw error;
    return [];
  }
}
export async function fetchLiuGongIntegration(): Promise<IntegrationSource> {
  const fallback: IntegrationSource = { id: "liugong-nbi", company: "LiuGong", sourceType: "API", status: "failed", lastSyncAt: null, nextSyncAt: null, recordsSyncedToday: 0 };
  try { return (await request()).integration ?? fallback; } catch { return fallback; }
}
export async function fetchLiuGongReport(reportType: ReportType, filters: DashboardFilters): Promise<ReportPreview> {
  const columns = ["Door no", "Machine S/N", "Product group", "Model", "Site", "Engine hours", "Working hours", "Idle hours",
    "Fuel (L)", "Avg fuel (L/h)", "Work (%)", "Idling (%)", "Days reported", "Last sync"];
  const preview: ReportPreview = { reportType, generatedAt: new Date().toISOString(), columns, rows: [], oem: "LiuGong", source: "LIUGONG_NBI_LIVE", live: true };
  const loaders = filters.fleetGroup === "Payloaders";
  if (loaders) columns.splice(columns.indexOf("Days reported"), 0, "Fuel days");
  const custom = filters.timePeriodMode === "custom";
  const fullDay = filters.shift === "All" && (!custom || (filters.timeFrom === "00:00" && filters.timeTo === "23:59"));
  const live = !fullDay || reportType === "Shift-wise Fuel Report";
  const shift = custom && !fullDay ? "custom" : filters.shift;
  const query = new URLSearchParams({from:filters.dateFrom,to:filters.dateTo});
  if (loaders) {
    if (live) return {...preview,notice:"Diesel payloaders support full calendar days only."};
    query.set("group","diesel-loaders");
  }
  if (live) {
    query.set("shift", shift);
    if (shift === "custom") {
      query.set("start", filters.timeFrom);
      query.set("stop", filters.timeTo);
    } else if (shift === "C" && filters.dateTo > filters.dateFrom) {
      query.set("to",new Date(Date.parse(filters.dateTo+"T00:00:00Z")-86400000).toISOString().slice(0,10));
    }
    columns.splice(columns.indexOf("Days reported"), 2, "Distance (km)", "km/L", "Lifts", "Idle source", "Intervals", "First reading (IST)", "Last reading (IST)");
  }
  const local = (iso?:string|null) => iso ? new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Kolkata",day:"2-digit",month:"short",hour:"2-digit",minute:"2-digit"}).format(new Date(iso)) : null;
  try {
    const data = await request("?" + query);
    if (live && !data.start) throw new Error("LiuGong shift data is unavailable.");
    const vehicles = (await applyEquipmentMaster(data.vehicles, "LiuGong")).map(v => ({ ...v, modelNumber: getWorkbookModelName(v.assetType, v.company, v.modelNumber) }));
    const connected = new Set(data.rows?.filter(r => r.daysReported > 0 && r.fuelDays != null).map(r => r.serialNumber));
    const selected = filterVehicles(vehicles, filters).filter(v => !loaders || connected.has(v.trackerId));
    const electric = selected.some(v=>v.electric);
    const onlyElectric = electric && selected.every(v=>v.electric);
    const tippers = selected.some(v=>v.electric && v.assetType==="Tipper");
    const onlyTippers = tippers && selected.every(v=>v.electric && v.assetType==="Tipper");
    if (electric) {
      const index = columns.indexOf("Fuel (L)");
      columns.splice(index, onlyElectric ? 2 : 0, "Energy used (kWh)", ...(live ? ["Charged (kWh)", "Battery (%)"] : ["Charging (h)"]));
      if (onlyElectric && live) columns.splice(columns.indexOf("km/L"),1);
    }
    if (tippers) {
      if (!live) columns.splice(columns.indexOf("Charging (h)"),0,"Charged (kWh)");
      columns.splice(columns.indexOf("Charged (kWh)")+1,0,"Charge events",...(live ? ["Charging status","Gear","Per charge (kWh)"] : []));
      if (live && onlyTippers) {
        const available = (field:keyof DailyRow)=>data.rows?.some(r=>selected.some(v=>v.trackerId===r.serialNumber) && r[field]!=null);
        const optional:Record<string,keyof DailyRow>={"Engine hours":"engineHours","Battery (%)":"batteryPercent","Work (%)":"workPercent","Idling (%)":"idlePercent","Distance (km)":"distanceKm","Lifts":"lifts","Idle source":"idleSource"};
        for (const [label,field] of Object.entries(optional)) if (!available(field) && columns.includes(label)) columns.splice(columns.indexOf(label),1);
      }
    }
    const groups = data.byShift ?? [{shift, rows:data.rows ?? []}];
    if (data.byShift) columns.splice(2,0,"Shift");
    const bySerial = new Map(data.rows?.map(r => [r.serialNumber, r]));
    const reference=tippers && live && !data.byShift && selected.some(v=>bySerial.get(v.trackerId)?.dailyReference);
    if (reference) columns.push("Daily reference date","Daily energy (kWh)","Daily work (h)","Daily idle (h)");
    const tipperRows=selected.filter(v=>v.electric && v.assetType==="Tipper").map(v=>bySerial.get(v.trackerId));
    const coverageFor=(key:keyof DailyRow)=>tipperRows.filter(r=>r?.[key]!=null).length+"/"+tipperRows.length;
    const count = selected.filter(v => ((live ? bySerial.get(v.trackerId)?.intervals : bySerial.get(v.trackerId)?.daysReported) ?? 0) > 0).length;
    const coverage = count ? count + " of " + selected.length + " machines have readings." :
      live ? "No measured intervals yet. Two distinct readings inside the period are required." : "No daily readings received for these dates. Try the previous completed day.";
    return { ...preview, generatedAt: data.generatedAt || preview.generatedAt, notice: loaders ? "LiuGong daily readings only. N/A means fuel is missing or unreliable for one or more selected days. Fuel totals include only machines with complete fuel data." : [coverage, tippers && "LiuGong charging values vary widely across LET600 trucks. Confirm meter scaling before comparing charged kWh. Energy used is reported separately.", tippers && live && ("LET600 meter coverage for energy used " + coverageFor("energyKwh") + ", working hours " + coverageFor("workingHours") + ", idle hours " + coverageFor("idleHours") + ". Dashes mean there are no valid meter pairs in the selected period. " + (reference ? "Daily reference columns show the OEM day indicated, separately from shift totals." : "Select a completed day with All Shifts for daily totals.")), data.notice].filter(Boolean).join(" "),
      period: { date: filters.dateFrom, shift: live ? shift : "ALL_DAY", start: data.start ?? `${filters.dateFrom}T00:00:00+05:30`,
        end: data.end ?? `${filters.dateTo}T23:59:59+05:30`, timezone: "Asia/Kolkata" },
      rows: groups.flatMap(group => selected.map(v => { const r = group.rows.find(item=>item.serialNumber===v.trackerId); return {
        ...(data.byShift ? { Shift:group.shift } : {}),
        ...(reference ? {"Daily reference date":r?.dailyReference?.date ?? null,"Daily energy (kWh)":r?.dailyReference?.energyKwh ?? null,"Daily work (h)":r?.dailyReference?.workingHours ?? null,"Daily idle (h)":r?.dailyReference?.idleHours ?? null} : {}),
        "Door no": v.doorNumber ?? null, "Machine S/N": v.trackerId, "Product group": v.assetType === "Loader" ? "Pay Loader" : v.electric ? "Electric Tipper" : v.assetCategory === "Truck" ? "Mining Truck" : "Excavator",
        Model: v.modelNumber, Site: v.siteName || null, "Engine hours": r?.engineHours ?? null,
        "Working hours": r?.workingHours ?? null, "Idle hours": r?.idleHours ?? null,
        ...(loaders ? {"Fuel days":r?.fuelDays ?? 0} : {}),
        ...(electric ? {"Energy used (kWh)":r?.energyKwh ?? null,
          ...(tippers ? {"Charge events":r?.chargeCount ?? null,...(live ? {"Charging status":r?.chargingStatus ?? null,"Gear":r?.gear ?? null,"Per charge (kWh)":r?.sessionKwh ?? null} : {})} : {}),
          ...(live || tippers ? {"Charged (kWh)":r?.chargedKwh ?? null} : {}),
          ...(live ? {"Battery (%)":r?.batteryPercent ?? null} : {"Charging (h)":r?.chargeHours ?? null})} : {}),
        ...(!onlyElectric ? {"Fuel (L)": v.electric ? null : r?.fuelLitres ?? (loaders ? "N/A" : null), "Avg fuel (L/h)": v.electric ? null : r?.fuelRate ?? (loaders ? "N/A" : null)} : {}),
        "Work (%)": r?.workPercent ?? null, "Idling (%)": r?.idlePercent ?? null,
        ...(live ? {
          "Distance (km)":r?.distanceKm ?? null, ...(!onlyElectric ? {"km/L":v.electric ? null : r?.efficiency ?? null} : {}), "Lifts":r?.lifts ?? null,
          "Idle source":r?.idleSource ?? null, "Intervals":r?.intervals ?? 0,
          "First reading (IST)":local(r?.firstReading), "Last reading (IST)":local(r?.lastSyncAt)
        } : {"Days reported": r?.daysReported ?? 0, "Last sync": r?.lastSyncAt ?? null}),
      }; })),
    };
  } catch (error) { return { ...preview, error: { kind: "upstream", message: (error as Error).message, retryable: true } }; }
}
