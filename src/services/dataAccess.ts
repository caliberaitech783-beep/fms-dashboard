import { equipmentMasterService } from "./equipmentMasterService";
import { equipmentFleet } from "./equipmentRosterService";
import { DASHBOARD_SITES, dashboardSiteId } from "../constants/sites";
import { fetchSelectedOemFleet } from "./adapters/volvoRfmsAdapter";
import { getAuthSession } from "../auth/sessionService";
import { apiClient } from "./apiClient";
import type {
  DashboardFilters,
  FleetTelemetryRecord,
  IntegrationSource,
  Report,
  Site,
  Vehicle,
  WhatsAppDeliveryLog,
  WhatsAppReportSchedule,
} from "../types/fleet";
import { getWorkbookMakeName, getWorkbookModelName } from "../constants/modelMake";
import { filterTelemetryRecords, filterVehicles, isLiveOemSource } from "../utils/filters";

export interface PortalData {
  unavailable?: string[];
  sites: Site[];
  vehicles: Vehicle[];
  records: FleetTelemetryRecord[];
  integrations: IntegrationSource[];
  reports: Report[];
  whatsAppSchedules: WhatsAppReportSchedule[];
  whatsAppDeliveryLogs: WhatsAppDeliveryLog[];
}

export function normalizeVehicleModel(vehicle: Vehicle): Vehicle {
  const company = getWorkbookMakeName(vehicle.assetType, vehicle.company);
  const modelNumber = getWorkbookModelName(vehicle.assetType, company, vehicle.modelNumber);
  return {
    ...vehicle,
    siteId: dashboardSiteId(vehicle.siteId),
    company: company as Vehicle["company"],
    modelNumber,
  };
}

export const fleetSources = ["Volvo", "Scania", "Eicher", "Case", "LiuGong", "Other"] as const;
const portalRequests = new Map<string, Promise<PortalData>>();
let masterRequest: { token: string; promise: ReturnType<typeof equipmentMasterService.fleet> } | undefined;
export function invalidatePortalData() { portalRequests.clear(); masterRequest = undefined; }

export function loadMaster() {
  const token = getAuthSession()?.token ?? "";
  if (masterRequest?.token === token) return masterRequest.promise;
  const promise = equipmentMasterService.fleet();
  masterRequest = { token, promise };
  const clear = () => { if (masterRequest?.promise === promise) masterRequest = undefined; };
  void promise.then(() => setTimeout(clear, 30_000), clear);
  return promise;
}
export function getPortalData(company = "All"): Promise<PortalData> {
  const key = `${getAuthSession()?.token ?? ""}|${company}`;
  const pending = portalRequests.get(key);
  if (pending) return pending;
  const promise = company === "All"
    ? Promise.all(fleetSources.map(source => getPortalData(source))).then(parts => ({
        ...parts[0],
        vehicles: parts.flatMap(part => part.vehicles),
        records: parts.flatMap(part => part.records),
        unavailable: parts.flatMap(part => part.unavailable ?? []),
      }))
    : loadPortalData(company);
  portalRequests.set(key, promise);
  const evict = () => { if (portalRequests.get(key) === promise) portalRequests.delete(key); };
  // Reuse the fleet across quick local filter changes. Refresh clears it immediately.
  void promise.then(data => data.unavailable?.length ? evict() : setTimeout(evict, 30_000), evict);
  return promise;
}
async function loadPortalData(company: string): Promise<PortalData> {
  const [fleet, master] = await Promise.all([
    fetchSelectedOemFleet(company).then(async selected => {
      if (selected) return selected;
      const [vehicles, records] = await Promise.all([apiClient.fleet.fetchVehicles(), apiClient.fleet.fetchTelemetry()]);
      return { vehicles, records, unavailable: false };
    }),
    loadMaster(),
  ]);
  const { vehicles, records } = fleet;
  const normalizedVehicles = equipmentFleet(vehicles, master, company === "Other" ? "All" : company)
    .filter(vehicle => company !== "Other" || !fleetSources.some(name => name === vehicle.company))
    .map(normalizeVehicleModel);
  const normalizedVehicleById = new Map(normalizedVehicles.map((vehicle) => [vehicle.id, vehicle]));
  const normalizedRecords = records.filter(record => normalizedVehicleById.has(record.vehicleId)).map((record) => {
    const vehicle = normalizedVehicleById.get(record.vehicleId);
    if (!vehicle) return record;
    return {
      ...record,
      siteId: vehicle.siteId,
      siteName: vehicle.siteName || null,
      vehicleNumber: vehicle.vehicleNumber,
      assetCategory: vehicle.assetCategory,
      company: vehicle.company,
      modelNumber: vehicle.modelNumber,
    };
  });

  return {
    unavailable: fleet.unavailable ? [company] : [],
    sites: DASHBOARD_SITES,
    vehicles: normalizedVehicles,
    records: normalizedRecords,
    integrations: [],
    reports: [],
    whatsAppSchedules: [],
    whatsAppDeliveryLogs: [],
  };
}

export async function getFilteredPortalData(filters: DashboardFilters) {
  const data = await getPortalData(filters.company);
  const filteredVehicles = filterVehicles(data.vehicles, filters);
  const filteredRecords = filterTelemetryRecords(data.records, data.vehicles, filters);
  const filteredVehicleIds = new Set(filteredRecords.map((record) => record.vehicleId));

  return {
    ...data,
    filteredVehicles: filteredVehicles.filter((vehicle) => (
      filteredVehicleIds.has(vehicle.id)
      || isLiveOemSource(vehicle.source)
      || filteredRecords.length === 0
    )),
    filteredRecords,
  };
}
