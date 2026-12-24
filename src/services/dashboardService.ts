import { dashboardPeriodRecords, startDashboardPeriod } from "./dashboardPeriodService";
import { filterVehicles, filterTelemetryRecords } from "../utils/filters";
import { DASHBOARD_SITES } from "../constants/sites";
import { withModelEfficiency } from "../utils/modelEfficiency";
import { dashboardRankings } from "../utils/dashboardRankings";
import type { DashboardOverview, KpiMetric, NamedMetric } from "../types/dashboard";
import type { DashboardFilters, FleetTelemetryRecord, Site, Vehicle } from "../types/fleet";
import {
  aggregateByCategory,
  aggregateByCompany,
  aggregateByModel,
  aggregateByShift,
  aggregateBySite,
  aggregateDashboardKpis,
  aggregateRunningIdleTrend,
  aggregateTrendByDate,
  generateAlerts,
  getVehiclePerformanceRows,
} from "../utils/calculations";
import {
  formatEfficiency,
  formatLitres,
  formatNumber,
} from "../utils/formatters";
import { ALERT_THRESHOLDS } from "../constants/thresholds";
import { fleetSources, getPortalData, loadMaster, normalizeVehicleModel } from "./dataAccess";
import { cumulativeIdling, reportTelemetry } from "../utils/dashboardPeriods";
import { masterCompany, siteFor } from "./equipmentRosterService";

export const dashboardService = {
  async getOverview(filters: DashboardFilters, onProgress?: (overview: DashboardOverview) => void, signal?: AbortSignal): Promise<DashboardOverview> {
    const now = new Date();
    const sources = filters.company === "All" ? fleetSources.filter(name => name !== "Other" && (filters.fleetGroup !== "Trucks" || name !== "Case")) : [filters.company];
    // Start only reports for OEMs actually assigned to this site. Do not wait
    // for driver details, positions or the other live feeds to request them.
    const reports = new Map<string, ReturnType<typeof startDashboardPeriod>>();
    const prepare = async () => {
      if (filters.company !== "All") {
        reports.set(filters.company, startDashboardPeriod(filters, now));
      } else if (filters.siteId !== "All" && filters.assetCategory !== "HEMM") {
        const master = await loadMaster();
        signal?.throwIfAborted();
        for (const company of ["Volvo", "Scania"] as const) {
          if (master.some(row => masterCompany(row) === company && siteFor(row.location)?.id === filters.siteId)) {
            reports.set(company, startDashboardPeriod({ ...filters, company }, now));
          }
        }
      }
    };
    let eicherLive: FleetTelemetryRecord[] = [];
    const parts = sources.map(name => ({
      name, vehicles: [] as Vehicle[], records: [] as FleetTelemetryRecord[], notice: "", done: false, liveReady: false,
    }));
    const render = () => {
      const waiting = parts.filter(part => !part.done).map(part => part.name);
      const messages = new Set(parts.map(part => part.notice).filter(Boolean));
      if (waiting.length) messages.add(`Partial totals · Updating ${waiting.join(", ")}…`);
      const overview = buildOverview(filters, parts.flatMap(part => part.vehicles), parts.flatMap(part => part.records), [...messages].join(" "));
      if (filters.company === "Volvo" && parts[0].liveReady && parts[0].vehicles.length) {
        const online = parts[0].vehicles.filter(v => v.status === "running" || v.status === "idle" || v.status === "stopped");
        overview.kpis[0].subLabel = formatNumber(online.length) + " connected";
      }
      if (filters.company === "Eicher") overview.eicherLiveLocations = buildEicherLiveLocations(eicherLive,parts.flatMap(part=>part.vehicles));
      if (parts.some(part => !part.liveReady && part.records.length)) {
        const running = overview.kpis.find(kpi => kpi.label === "Running Vehicles");
        if (running) running.value = "–";
      }
      return overview;
    };
    // Coalesce responses from the same tick without blocking on the slowest OEM.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const publish = () => {
      if (timer || !onProgress || signal?.aborted) return;
      timer = setTimeout(() => {
        timer = undefined;
        if (!signal?.aborted && parts.some(part => part.vehicles.length)) onProgress(render());
      }, 40);
    };
    const prepared = prepare();
    // A saved shift can arrive well before the provider's live vehicle directory.
    // Match it only to this site's roster and replace the entire preview on live arrival.
    const showReport = async (part: typeof parts[number]) => {
      await prepared;
      const report = reports.get(part.name);
      if (!report || !onProgress) return;
      const [preview, master] = await Promise.all([report, loadMaster()]);
      if (!preview?.rows.length || signal?.aborted || part.liveReady) return;
      const company = part.name;
      if (company !== "Volvo" && company !== "Scania") return;
      const roster = master.flatMap<Vehicle>(row => {
        if (masterCompany(row) !== company) return [];
        const site = siteFor(row.location);
        if (!site || site.id !== filters.siteId) return [];
        return [normalizeVehicleModel({
          id: `equipment-${row.id}`, vehicleNumber: row.equipment, trackerId: row.serialNumber,
          source: company === "Volvo" ? "VOLVO_RFMS_LIVE" : "SCANIA_RFMS_LIVE",
          company, assetCategory: "Truck", assetType: "Truck", modelNumber: row.model || null,
          siteId: site.id, siteName: site.name, contractType: site.contractType || null,
          status: "unknown", active: true, fuelMeasurementUnit: "km/L", trackerProvider: company,
          capacityM3: null, commissioningDate: null, fuelTankCapacityLitres: null, standardFuelNorm: null,
        })];
      });
      const vehicles = filterVehicles(roster, filters);
      const records = reportTelemetry(preview, vehicles);
      if (!records.length) return;
      const matched = new Set(records.map(row => row.vehicleId));
      part.vehicles = vehicles.filter(vehicle => matched.has(vehicle.id));
      part.records = records;
      part.notice = `Showing ${company} shift report while loading live status.`;
      publish();
    };
    try {
      await Promise.all(parts.map(async part => {
        void showReport(part).catch(() => { /* The live path handles report errors. */ });
        const [data] = await Promise.all([getPortalData(part.name), prepared]);
        signal?.throwIfAborted();
        if (part.name === "Eicher") eicherLive = data.records;
        part.liveReady = true;
        part.records = [];
        part.notice = "";
        part.vehicles = filterVehicles(data.vehicles, filters);
        if (data.unavailable?.length) part.notice = `${part.name} unavailable. Totals are partial.`;
        if (part.vehicles.length) {
          publish();
          const selected = filterTelemetryRecords(data.records, data.vehicles, filters);
          const result = await dashboardPeriodRecords(filters, part.vehicles, data.records, selected, (records, notice) => {
            part.records = records;
            part.notice = notice ?? "";
            publish();
          }, signal, now, reports.get(part.name));
          part.records = result.records;
          part.notice = [data.unavailable?.length ? part.name + " live status unavailable." : "", result.notice].filter(Boolean).join(" ");
        }
        part.done = true;
        publish();
      }));
      signal?.throwIfAborted();
      return render();
    } finally {
      clearTimeout(timer);
    }
  },
};

function buildOverview(filters: DashboardFilters, filteredVehicles: Vehicle[], filteredRecords: FleetTelemetryRecord[], notice: string): DashboardOverview {
    const byVehicle = new Map<string, FleetTelemetryRecord[]>();
    for (const record of filteredRecords) {
      const group = byVehicle.get(record.vehicleId);
      if (group) group.push(record);
      else byVehicle.set(record.vehicleId, [record]);
    }
    const performanceRows = getVehiclePerformanceRows(filteredRecords, filteredVehicles).map(row => {
      const parts = byVehicle.get(row.vehicle.id) ?? [];
      const rate = parts[0]?.rawMetrics.averageDiesel;
      return {
        ...row,
        efficiency: row.vehicle.company === "LiuGong" ? (typeof rate === "number" ? rate : null) : row.efficiency,
        hasFuel: parts.some(record=>record.fuelConsumedLitres!=null),
        hasDistance: parts.some(record => Number.isFinite(record.distanceKm)),
        idlePercentage: cumulativeIdling(parts),
      };
    });
    const kpiValues = aggregateDashboardKpis(filteredRecords, filteredVehicles, filters);
    const daily = filters.company === "LiuGong";
    const truckRecords = filteredRecords.filter(record => record.assetCategory === "Truck" && record.distanceKm != null && record.fuelConsumedLitres != null && record.fuelConsumedLitres > 0);
    const fuel = truckRecords.reduce((sum, record) => sum + (record.fuelConsumedLitres ?? 0), 0);
    const distance = truckRecords.reduce((sum, record) => sum + (record.distanceKm ?? 0), 0);
    kpiValues.averageTruckEfficiency = fuel > 0 ? distance / fuel : null;
    const alerts = generateAlerts(filteredRecords, filteredVehicles, ALERT_THRESHOLDS);
    const siteNameMap = new Map(DASHBOARD_SITES.map((site) => [site.id, site.name]));
    const statusDistribution = ["running", "idle", "stopped", "offline", "maintenance", "unknown"].map((status) => ({
      status,
      value: filteredVehicles.filter((vehicle) => vehicle.status === status).length,
    }));

    const kpis = buildKpis(kpiValues, filters.company === "Eicher" && !filteredRecords.length, filteredRecords.some(row => row.fuelConsumedLitres !== null));
    if (filters.company === "Scania" && filteredVehicles.length && filteredVehicles.every(v => v.status === "unknown")) {
      kpis[1] = {label:"Running Vehicles", value:"-", subLabel:"Live status unavailable", tone:"neutral"};
    }
    if (daily) {
      const totals = (field: "engineHours" | "idleHours") => {
        const values = filteredRecords.flatMap(row => row[field] == null ? [] : [row[field]]);
        return values.length ? formatNumber(values.reduce((a,b) => a+b, 0), 2) + " h" : "-";
      };
      kpis[1] = {label:"Machines reporting", value:formatNumber(filteredRecords.length), subLabel:"With period readings", tone:"neutral"};
      kpis[3] = {label:"Engine hours", value:totals("engineHours"), subLabel:"Selected period", tone:"neutral"};
      kpis[4] = {label:"Idle hours", value:totals("idleHours"), subLabel:"Selected period", tone:"neutral"};
    }
    if (daily && filters.assetCategory === "Truck" && filters.shift !== "All") {
      const pairs = filteredRecords.filter(r=>r.truckEfficiencyKmPerLitre!=null && r.distanceKm!=null && r.fuelConsumedLitres!=null && r.fuelConsumedLitres>0);
      const litres = pairs.reduce((sum,r)=>sum+r.fuelConsumedLitres!,0);
      const km = pairs.reduce((sum,r)=>sum+r.distanceKm!,0);
      kpis[4] = {label:"Avg Truck Efficiency", value:formatEfficiency(litres ? km/litres : null,"km/L"), subLabel:"With distance and fuel",tone:"neutral"};
    }
    return {
      details: [...performanceRows,...filteredVehicles.filter(v=>v.company==="Eicher" && !byVehicle.has(v.id)).map(vehicle=>({
        vehicle,hasFuel:false,hasDistance:false,fuelConsumedLitres:0,distanceKm:0,runningHours:0,idleHours:0,trips:0,productionM3:0,efficiency:null,fuelPerM3:null
      }))],
      liuGongDaily: daily,
      hasDailyReadings: daily && filteredRecords.length > 0,
      kpis,
      periodNotice: notice,
      fleetIdlingPercentage: cumulativeIdling(filteredRecords),
      productionFuelTrend: aggregateTrendByDate(filteredRecords),
      shiftComparison: aggregateByShift(filteredRecords).map((metric) => ({
        ...metric,
        shift: metric.name.replace("Shift ", ""),
      })),
      sitePerformance: withSiteNames(aggregateBySite(filteredRecords.filter((row) => row.assetCategory === "Truck")), siteNameMap).map((metric) => withModelEfficiency(metric, "Truck")),
      companyPerformance: aggregateByCompany(filteredRecords, filteredVehicles),
      modelPerformance: ["Truck", "HEMM"].flatMap((category) => {
        const categoryVehicles = filteredVehicles.filter(v => daily || v.company !== "LiuGong")
          .filter((vehicle) => vehicle.assetCategory === category)
          .map((vehicle) => category === "Truck" && vehicle.company === "Scania" && !vehicle.modelNumber?.trim()
            ? { ...vehicle, modelNumber: "500-XT" }
            : vehicle);
        const ids = new Set(categoryVehicles.map((vehicle) => vehicle.id));
        return aggregateByModel(filteredRecords.filter(record => ids.has(record.vehicleId) && (!daily || Number.isFinite(record.rawMetrics.averageDiesel))), categoryVehicles)
          .map((metric) => withModelEfficiency(metric, daily ? "HEMM" : category)).sort((a, b) => b.fuelConsumedLitres - a.fuelConsumedLitres).slice(0, 12);
      }),
      statusDistribution,
      categoryFuel: aggregateByCategory(filteredRecords, filteredVehicles),
      runningIdleTrend: aggregateRunningIdleTrend(filteredRecords),
      ...dashboardRankings(performanceRows.map(row => !daily && row.vehicle.company === "LiuGong" ? {...row, efficiency:null} : row)),
      criticalAlerts: alerts.filter((alert) => alert.severity === "critical").slice(0, 10),
      integrationHealth: [],
      eicherLiveLocations: filters.company === "Eicher"
        ? buildEicherLiveLocations(filteredRecords, filteredVehicles)
        : undefined,
    };
}

function buildEicherLiveLocations(records: FleetTelemetryRecord[], vehicles: Vehicle[]) {
  const eicherVehicles = vehicles.filter((vehicle) => vehicle.source === "EICHER_VECV_LIVE");
  const latestByVehicle = latestRecordsByVehicle(records.filter((record) => record.source === "EICHER_VECV_LIVE"));

  return eicherVehicles
    .map((vehicle) => {
      const latestRecord = latestByVehicle.get(vehicle.id);
      const raw = latestRecord?.rawMetrics ?? {};
      return {
        vehicleId: vehicle.id,
        registrationNumber: rawString(raw, "registrationNumber") || vehicle.vehicleNumber,
        chassisNumber: rawString(raw, "chassisNumber") || vehicle.trackerId,
        status: rawString(raw, "vehicleStatus") || latestRecord?.status || vehicle.status,
        latitude: rawNumber(raw, "latitude"),
        longitude: rawNumber(raw, "longitude"),
        speedKph: rawNumber(raw, "speedKph"),
        odometerKm: rawNumber(raw, "odometerKm") ?? latestRecord?.odometerKm ?? null,
        vehicleDirection: rawNumber(raw, "vehicleDirection") ?? rawNumber(raw, "heading"),
        deviceId: rawString(raw, "deviceId"),
        currentLocation: rawString(raw, "currentLocation") || latestRecord?.location || null,
        gpsTimestamp: rawString(raw, "gpsTimestamp") || latestRecord?.timestamp || null,
        lastSuccessfulUpdate: rawString(raw, "lastSuccessfulUpdate"),
      };
    })
    .sort((left, right) => left.registrationNumber.localeCompare(
      right.registrationNumber,
      undefined,
      { numeric: true },
    ));
}

function latestRecordsByVehicle(records: FleetTelemetryRecord[]): Map<string, FleetTelemetryRecord> {
  const latest = new Map<string, FleetTelemetryRecord>();
  records.forEach((record) => {
    const current = latest.get(record.vehicleId);
    if (!current || record.timestamp > current.timestamp) {
      latest.set(record.vehicleId, record);
    }
  });
  return latest;
}

function rawString(metrics: Record<string, unknown>, key: string): string | null {
  const value = metrics[key];
  const text = value === null || value === undefined ? "" : String(value).trim();
  return text || null;
}

function rawNumber(metrics: Record<string, unknown>, key: string): number | null {
  const value = metrics[key];
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function buildKpis(
  values: ReturnType<typeof aggregateDashboardKpis>,
  eicherLocationOnly = false,
  hasFuelData = true,
): KpiMetric[] {
  const periodLabel = "Selected shift / period consumption";
  const eicherUnavailable = "Awaiting paired meter readings";
  const notSupplied = eicherLocationOnly ? eicherUnavailable : null;

  return [
    { label: "Total Vehicles", value: formatNumber(values.totalVehicles), subLabel: "Filtered fleet", tone: "neutral" },
    { label: "Running Vehicles", value: formatNumber(values.runningVehicles), subLabel: "Live operating", tone: "good" },
    { label: "Total Fuel Consumed", value: eicherLocationOnly || !hasFuelData ? "-" : formatLitres(values.totalFuelConsumed), subLabel: notSupplied ?? periodLabel, tone: "info" },
    { label: "Avg Truck Efficiency", value: eicherLocationOnly ? "-" : formatEfficiency(values.averageTruckEfficiency, "km/L"), subLabel: notSupplied ?? "Selected shift / period · Trucks", tone: "good" },
    { label: "Avg Equipment Fuel Rate", value: eicherLocationOnly ? "-" : formatEfficiency(values.averageHemmFuelRate, "L/hr"), subLabel: notSupplied ?? "Equipment category only", tone: "info" },
  ];
}

function withSiteNames(metrics: NamedMetric[], siteNameMap: Map<string, Site["name"]>): NamedMetric[] {
  return metrics.map((metric) => ({
    ...metric,
    name: siteNameMap.get(metric.name) ?? metric.name,
  }));
}
