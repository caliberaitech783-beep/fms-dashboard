import type { FleetTelemetryRecord, Vehicle } from "../../types/fleet";

export interface CaseEngine {
  at: string | null;
  positionAt?: string | null;
  running: boolean | null;
  hours: number | null;
  fuel: number | null;
  def: number | null;
  issue: string | null;
}

// A roster sync is not an engine event. Never use fetch time to refresh a stale reading.
export function caseTelemetry(vehicle: Vehicle, engine: CaseEngine | null, now = Date.now()): FleetTelemetryRecord | null {
  if (!engine?.at) return null;
  const age = (now - Date.parse(engine.at)) / 60000;
  if (!Number.isFinite(age) || age < 0) return null;
  const stale = age > 30;
  return {
    id: vehicle.id + "-" + engine.at, source: "CASE_EQUIPMENT_LIVE",
    vehicleId: vehicle.id, vehicleNumber: vehicle.vehicleNumber, trackerId: vehicle.trackerId,
    timestamp: engine.at, date: new Date(Date.parse(engine.at) + 19800000).toISOString().slice(0,10),
    shift: "UNKNOWN", siteId: null, siteName: null, assetCategory: vehicle.assetCategory,
    assetType: vehicle.assetType, company: "Case", modelNumber: vehicle.modelNumber,
    location: null, odometerKm: null, distanceKm: null, engineHours: null, runningHours: null,
    idleHours: null, stoppedHours: null, offlineHours: null, availableHours: null,
    fuelConsumedLitres: null, fuelFilledLitres: null, fuelLevelLitres: null, fuelLevelPercent: engine.fuel,
    trips: null, capacityM3: null, productionM3: null, leadKm: null,
    status: stale || engine.running === null ? "unknown" : engine.running ? "running" : "stopped",
    truckEfficiencyKmPerLitre: null, hemmFuelRateLitrePerHour: null, fuelPerTrip: null, fuelPerM3: null,
    idlePercentage: null, runningPercentage: null, utilizationPercentage: null,
    rawMetrics: {
      positionTime: engine.positionAt,
      eventType: engine.running === null ? "Telemetry only" : engine.running ? "Engine running" : "Engine stopped", eventTime: engine.at,
      isStale: stale, freshnessState: stale ? "stale" : age > 10 ? "delayed" : "fresh",
      lifetimeEngineHours: engine.hours, fuelPercent: engine.fuel, adBluePercent: engine.def,
    },
  };
}
