const { listEquipment } = require("../lib/vehicles/equipmentMasterStore");
const { volvoRoster, rosterRevision } = require("../lib/vehicles/equipmentRoster");
const { requestReport, processReportJobs, persistedHistoryClient, collectRecentHistory } = require("../lib/volvo/volvoReportJobs");
const { app } = require("@azure/functions");
const { timingSafeEqual } = require("node:crypto");
const store = require("../lib/authStore");
const { safeErrorMessage } = require("../lib/tracking/masking");
const {
  createVolvoClientFromEnv,
  findVolvoSiteAssignment,
  normalizeVolvoVehicle,
  parseVolvoSiteMap,
} = require("../lib/volvo/volvoRfmsClient");
const {
  buildDriverStandstillRows,
  fetchReportHistoryCandidates,
  parseDriverMap,
  reportHistoryStrategy,
  resolveRecentReportDate,
} = require("../lib/volvo/driverStandstillReport");
const { findFrozenDriverReport } = require("../lib/volvo/frozenDriverReports");
const {
  clearVolvoLiveCache,
  getLiveVolvoSnapshot,
  synchronizeVolvo,
} = require("../lib/volvo/volvoSyncService");
const {
  clearVolvoDriverCache,
  driverNameMap,
  emptyDriverDirectory,
  findDriverDetails,
  getLiveVolvoDriverDirectory,
} = require("../lib/volvo/volvoDriverService");
const {
  clearVolvoScoresCache,
  getVolvoScores,
} = require("../lib/volvo/volvoScoresService");
const { getReportWindow, getShiftWindow } = require("../lib/tracking/shiftResolver");
const {
  importedSiteAssignment,
  makeNoDataLiveVehicle,
} = require("../lib/vehicles/vehicleMasterIntegration");

let cachedSnapshot = null;
let pendingSnapshot = null;
let cachedMasterVehicles = null;
const { createVolvoReportCache } = require("../lib/volvo/volvoReportCache");
const driverReportCache = createVolvoReportCache({
  liveTtlMs: Number(process.env.VOLVO_RFMS_DRIVER_REPORT_CACHE_MS || 300_000),
});

function allowedOrigin(request) {
  const configured = (process.env.ALLOWED_ORIGINS || "https://fms.cmll.in")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  const origin = request.headers.get("origin");
  return origin && configured.includes(origin) ? origin : configured[0] || "https://fms.cmll.in";
}

function response(request, status, body) {
  return {
    status,
    jsonBody: body,
    headers: {
      "Access-Control-Allow-Origin": allowedOrigin(request),
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type,Authorization",
      "Access-Control-Max-Age": "86400",
      "Cache-Control": "private, no-store",
      Vary: "Origin",
    },
  };
}

function bearerToken(request) {
  const authorization = request.headers.get("authorization") || "";
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  return match ? match[1] : null;
}

async function requireActor(request) {
  const token = bearerToken(request);
  if (!token) {
    throw Object.assign(new Error("Authentication required."), { statusCode: 401, isPortalAuth: true });
  }
  const payload = store.verifyToken(token);
  const actor = await store.getUser(payload.sub);
  if (!actor || !actor.isActive) {
    throw Object.assign(new Error("Authentication required."), { statusCode: 401, isPortalAuth: true });
  }
  return actor;
}

function portalStatus(liveVehicle) {
  if (!liveVehicle || liveVehicle.isStale) return "offline";
  if (liveVehicle.movementState === "MOVING") return "running";
  if (liveVehicle.movementState === "STANDSTILL") return "idle";
  if (liveVehicle.movementState === "PARKED") return "stopped";
  return "stopped";
}

function vehicleVin(vehicle) {
  return String(vehicle?.vin || vehicle?.VIN || "").trim();
}

function maskVin(vin) {
  const normalized = String(vin || "").trim();
  if (!normalized) return null;
  return normalized.length <= 6 ? normalized : `${"*".repeat(normalized.length - 6)}${normalized.slice(-6)}`;
}

function canViewPreciseVolvoData(actor) {
  return ["Super Admin", "Management", "Fleet Manager"].includes(actor?.role);
}

function liveVehicleToTelemetry(vehicle, liveVehicle, driverDetails = null) {
  if (!liveVehicle?.eventTime) return null;
  const distanceKm = Number.isFinite(liveVehicle.odometerKm) ? liveVehicle.odometerKm : null;
  const engineHours = Number.isFinite(liveVehicle.engineHours) ? liveVehicle.engineHours : null;
  const runningHours = Number.isFinite(liveVehicle.lifetimeRunningSeconds)
    ? liveVehicle.lifetimeRunningSeconds / 3600
    : null;
  const idleHours = Number.isFinite(liveVehicle.lifetimeStandstillSeconds)
    ? liveVehicle.lifetimeStandstillSeconds / 3600
    : null;
  const availableHours = runningHours !== null || idleHours !== null
    ? (runningHours || 0) + (idleHours || 0)
    : null;
  const fuelConsumedLitres = Number.isFinite(liveVehicle.totalFuelLitres)
    ? liveVehicle.totalFuelLitres
    : null;
  const truckEfficiencyKmPerLitre = distanceKm !== null && fuelConsumedLitres > 0
    ? distanceKm / fuelConsumedLitres
    : null;
  const idlePercentage = idleHours !== null && availableHours > 0
    ? idleHours / availableHours * 100
    : null;
  const runningPercentage = runningHours !== null && availableHours > 0
    ? runningHours / availableHours * 100
    : null;
  const location = liveVehicle.latitude !== null && liveVehicle.longitude !== null
    ? `${liveVehicle.latitude}, ${liveVehicle.longitude}`
    : null;
  return {
    id: `volvo-live-${vehicle.trackerId}-${new Date(liveVehicle.eventTime).getTime()}`,
    source: "VOLVO_RFMS_LIVE",
    vehicleId: vehicle.id,
    vehicleNumber: vehicle.vehicleNumber,
    driverId: liveVehicle.maskedDriverId || null,
    driverName: driverDetails?.name || null,
    driverMobile: null,
    trackerId: vehicle.trackerId,
    timestamp: liveVehicle.eventTime,
    date: liveVehicle.eventTime.slice(0, 10),
    shift: "UNKNOWN",
    siteId: vehicle.siteId,
    siteName: vehicle.siteName,
    assetCategory: vehicle.assetCategory,
    assetType: vehicle.assetType,
    company: vehicle.company,
    modelNumber: vehicle.modelNumber,
    location,
    odometerKm: liveVehicle.odometerKm,
    distanceKm,
    engineHours,
    runningHours,
    idleHours,
    stoppedHours: null,
    offlineHours: liveVehicle.isStale && Number.isFinite(liveVehicle.dataAgeSeconds)
      ? liveVehicle.dataAgeSeconds / 3600
      : 0,
    availableHours,
    fuelConsumedLitres,
    fuelFilledLitres: null,
    fuelLevelLitres: null,
    fuelLevelPercent: liveVehicle.fuelPercent,
    trips: null,
    capacityM3: vehicle.capacityM3,
    productionM3: null,
    leadKm: null,
    status: vehicle.status,
    truckEfficiencyKmPerLitre,
    hemmFuelRateLitrePerHour: null,
    fuelPerTrip: null,
    fuelPerM3: null,
    idlePercentage,
    runningPercentage,
    utilizationPercentage: null,
    rawMetrics: {
      vin: liveVehicle.vin,
      eventType: liveVehicle.eventType,
      eventContext: liveVehicle.eventContext,
      eventTime: liveVehicle.eventTime,
      receivedTime: liveVehicle.receivedTime,
      ignitionState: liveVehicle.ignitionState,
      movementState: liveVehicle.movementState,
      speedKph: liveVehicle.speedKph,
      fuelPercent: liveVehicle.fuelPercent,
      adBluePercent: liveVehicle.adBluePercent,
      ambientTemperatureC: liveVehicle.ambientTemperatureC,
      latitude: liveVehicle.latitude,
      longitude: liveVehicle.longitude,
      heading: liveVehicle.heading,
      altitudeMetres: liveVehicle.altitudeMetres,
      positionTime: liveVehicle.positionTime,
      currentStandstillStartedAt: liveVehicle.currentStandstillStartedAt,
      currentStandstillSeconds: liveVehicle.currentStandstillSeconds,
      lifetimeStandstillSeconds: liveVehicle.lifetimeStandstillSeconds,
      lifetimeStandstillFuelLitres: liveVehicle.lifetimeStandstillFuelLitres,
      lifetimeRunningSeconds: liveVehicle.lifetimeRunningSeconds,
      lifetimeRunningHours: runningHours,
      lifetimeRunningFuelLitres: liveVehicle.lifetimeRunningFuelLitres,
      lifetimeIdleHours: idleHours,
      lifetimeEfficiencyKmPerLitre: truckEfficiencyKmPerLitre,
      lifetimeOdometerKm: liveVehicle.odometerKm,
      lifetimeEngineHours: liveVehicle.engineHours,
      lifetimeFuelLitres: liveVehicle.totalFuelLitres,
      grossWeightKg: liveVehicle.grossWeightKg,
      maskedDriverId: liveVehicle.maskedDriverId || null,
      driverName: driverDetails?.name || null,
      driverTimeActivityCount: driverDetails?.driverTime?.activityCount ?? null,
      driverTimeDtjActivityCount: driverDetails?.driverTime?.dtjActivityCount ?? null,
      freshness: liveVehicle.freshness,
      dataAgeSeconds: liveVehicle.dataAgeSeconds,
      locationAgeSeconds: liveVehicle.locationAgeSeconds,
      isStale: liveVehicle.isStale,
      eventHistory: liveVehicle.eventHistory,
    },
  };
}

async function loadMasterVehicles(client) {
  const cacheMilliseconds = Number(process.env.VOLVO_VEHICLE_POLL_MS || 21_600_000);
  if (cachedMasterVehicles && Date.now() - cachedMasterVehicles.cachedAt < cacheMilliseconds) {
    return cachedMasterVehicles.value;
  }
  try {
    const value = await client.fetchAllVehicles();
    cachedMasterVehicles = { cachedAt: Date.now(), value };
    return value;
  } catch (error) {
    if (cachedMasterVehicles?.value?.length) return cachedMasterVehicles.value;
    throw error;
  }
}

const oemDb = require("../lib/oem/background");
async function savedDrivers() {
  const saved = await oemDb.read("volvo-drivers");
  return saved ? {...saved.value,byId:new Map(saved.value.byId)} : emptyDriverDirectory();
}
async function refreshDirectory() {
  const saved = await oemDb.read("volvo-catalog");
  if (!saved || Date.now()-Date.parse(saved.savedAt)>Number(process.env.VOLVO_VEHICLE_POLL_MS || 21600000)) {
    const vehicles = await loadMasterVehicles(createVolvoClientFromEnv());
    if (vehicles.length) await oemDb.save("volvo-catalog",vehicles);
  }
}
async function loadSnapshot() {
  const equipment = await listEquipment();
  const revision = rosterRevision(equipment);
  const cacheMilliseconds = Number(process.env.VOLVO_RFMS_CACHE_MS || 300_000);
  if (cachedSnapshot && cachedSnapshot.revision === revision && Date.now() - cachedSnapshot.cachedAt < cacheMilliseconds) {
    return cachedSnapshot.value;
  }
  if (pendingSnapshot) {
    return pendingSnapshot;
  }

  pendingSnapshot = (async () => {
    const siteMap = parseVolvoSiteMap(process.env.VOLVO_RFMS_SITE_MAP_JSON);
    const [rawVehicles, liveSnapshot, driverDirectory] = await Promise.all([
      String(process.env.USE_MOCK_VOLVO_DATA || "").toLowerCase() === "true"
        ? Promise.resolve([])
        : oemDb.read("volvo-catalog").then(saved=>saved?.value || []).catch(() => []),
      getLiveVolvoSnapshot({ allowBootstrap: false }),
      savedDrivers().catch(() => emptyDriverDirectory()),
    ]);
    const apiMasterVehicles = rawVehicles.length ? rawVehicles : liveSnapshot.vehicles.map((vehicle) => ({
      vin: vehicle.vin,
      CustomerVehicleName: vehicle.vin,
      Brand: "VOLVO TRUCKS",
      Type: "TRUCK",
      Model: null,
    }));
    const selectedVehicles = volvoRoster(apiMasterVehicles, equipment);
    const liveByVin = new Map(liveSnapshot.vehicles.map((vehicle) => [vehicle.vin, vehicle]));
    const statusOptions = {
      now: new Date(),
      maxAgeMinutes: Number(process.env.VOLVO_RFMS_LIVE_MAX_AGE_MINUTES || 120),
    };
    const vehicles = selectedVehicles.map((vehicle) => {
      const liveVehicle = liveByVin.get(vehicleVin(vehicle)) || null;
      const importedVehicle = vehicle.importedVehicleMaster || null;
      const normalized = normalizeVolvoVehicle(vehicle, null, {
        ...statusOptions,
        siteAssignment: importedSiteAssignment(vehicle) || findVolvoSiteAssignment(vehicle, siteMap),
      });
      return {
        ...normalized,
        oemCatalogAvailable: vehicle.oemCatalogAvailable,
        active: importedVehicle ? importedVehicle.active : normalized.active,
        serviceStatus: importedVehicle?.serviceStatus || null,
        rawSiteName: importedVehicle?.rawSiteName || null,
        status: portalStatus(liveVehicle),
      };
    });
    const selectedVehicleIds = new Set(vehicles.map((vehicle) => vehicle.trackerId));
    const vehicleByVin = new Map(vehicles.map((vehicle) => [vehicle.trackerId, vehicle]));
    const telemetry = liveSnapshot.vehicles
      .filter((liveVehicle) => selectedVehicleIds.has(liveVehicle.vin))
      .map((liveVehicle) => liveVehicleToTelemetry(
        vehicleByVin.get(liveVehicle.vin),
        liveVehicle,
        findDriverDetails(driverDirectory, liveVehicle.driverId),
      ))
      .filter(Boolean);
    const fetchedAt = new Date().toISOString();
    const groupConnected = Boolean(liveSnapshot.meta.lastSuccessfulSyncAt ||
      liveSnapshot.meta.positionsLastSyncedAt
      && (liveSnapshot.meta.snapshotStatusLastSyncedAt || liveSnapshot.meta.accumulatedStatusLastSyncedAt),
    );
    const value = {
      source: "VOLVO_RFMS_LIVE",
      fetchedAt: liveSnapshot.meta.fetchedAt,
      vehicles,
      telemetry,
      summary: {
        authorizedVehicles: vehicles.length,
        liveReportingVehicles: vehicles.filter((vehicle) => vehicle.status !== "offline").length,
        statusRecords: telemetry.length,
      },
      integration: {
        id: "live-integration-volvo",
        company: "Volvo",
        sourceType: "API",
        status: groupConnected && vehicles.length ? "connected" : "delayed",
        lastSyncAt: liveSnapshot.meta.lastSuccessfulSyncAt || fetchedAt,
        nextSyncAt: new Date(Date.now() + cacheMilliseconds).toISOString(),
        recordsSyncedToday: telemetry.length,
        errorMessage: groupConnected ? null : "Awaiting the first successful Volvo Group synchronization.",
        driverRecords: driverDirectory.driverCount,
        driverTimes: driverDirectory.driverTimeCount,
        driverLastSyncAt: driverDirectory.fetchedAt,
      },
    };
    cachedSnapshot = { cachedAt: Date.now(), revision, value };
    return value;
  })();

  try {
    return await pendingSnapshot;
  } catch (error) {
    if (cachedSnapshot?.value && cachedSnapshot.revision === revision) return cachedSnapshot.value;
    throw error;
  } finally {
    pendingSnapshot = null;
  }
}

async function handle(request, context, selectBody) {
  if (request.method === "OPTIONS") {
    return response(request, 204, null);
  }

  try {
    await requireActor(request);
    const snapshot = await loadSnapshot();
    return response(request, 200, selectBody(snapshot));
  } catch (error) {
    const secrets = [
      process.env.VOLVO_RFMS_USERNAME,
      process.env.VOLVO_RFMS_PASSWORD,
    ];
    context.error("Volvo RFMS request failed", safeErrorMessage(error, secrets));
    const status = error.statusCode === 401 ? 401 : error.statusCode === 503 ? 503 : 502;
    return response(request, status, {
      message: status === 401 ? "Authentication required." : "Volvo RFMS connection is unavailable.",
    });
  }
}

function currentKolkataDate() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function subtractCalendarDays(dateText, days) {
  const date = new Date(`${dateText}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

function scoreDate(value, name) {
  const normalized = String(value || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
    throw Object.assign(new Error(`${name} must use YYYY-MM-DD format.`), { statusCode: 400 });
  }
  const parsed = new Date(`${normalized}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== normalized) {
    throw Object.assign(new Error(`${name} is not a valid date.`), { statusCode: 400 });
  }
  return normalized;
}

function defaultScoresStart(stopTime) {
  const date = new Date(`${stopTime}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() - 7);
  return date.toISOString().slice(0, 10);
}

async function handleScores(request, context) {
  if (request.method === "OPTIONS") return response(request, 204, null);
  try {
    const actor = await requireActor(request);
    if (!["Super Admin", "Management", "Fleet Manager"].includes(actor.role)) {
      throw Object.assign(new Error("Permission denied."), { statusCode: 403, isPortalAuth: true });
    }
    const stopTime = scoreDate(request.query.get("stoptime") || currentKolkataDate(), "stoptime");
    const startTime = scoreDate(request.query.get("starttime") || defaultScoresStart(stopTime), "starttime");
    if (startTime > stopTime) {
      throw Object.assign(new Error("starttime must not be after stoptime."), { statusCode: 400 });
    }
    const driverIdType = String(
      request.query.get("driverIdType") || process.env.VOLVO_SCORES_DRIVER_ID_TYPE || "pin",
    ).trim() || "pin";
    const force = String(request.query.get("refresh") || "").toLowerCase() === "true";
    return response(request, 200, await getVolvoScores({
      startTime,
      stopTime,
      driverIdType,
      force,
    }));
  } catch (error) {
    const secrets = [
      process.env.VOLVO_SCORES_API_USERNAME,
      process.env.VOLVO_SCORES_API_PASSWORD,
      process.env.VOLVO_DRIVER_API_USERNAME,
      process.env.VOLVO_DRIVER_API_PASSWORD,
      process.env.VOLVO_API_USERNAME,
      process.env.VOLVO_API_PASSWORD,
    ];
    context.error("Volvo Scores request failed", safeErrorMessage(error, secrets));
    const upstreamAuthFailure = !error.isPortalAuth && [401, 403].includes(error.statusCode);
    const status = upstreamAuthFailure ? 502 : [400, 401, 403, 429, 503].includes(error.statusCode)
      ? error.statusCode
      : 502;
    return response(request, status, {
      message: upstreamAuthFailure
        ? "Volvo Scores authorization failed. Check the server-side credentials and subscription."
        : status === 401
          ? "Authentication required."
          : status === 403
            ? "Permission denied."
            : status === 400
              ? safeErrorMessage(error, secrets)
              : "Volvo Scores data is temporarily unavailable.",
    });
  }
}

function scheduleSiteName(value) {
  const normalized = String(value || "").trim().toLowerCase();
  if (!normalized || normalized === "all") return "Gauri";
  if (normalized.includes("sasti")) return "Sasti";
  if (normalized.includes("dhoptala")) return "Dhoptala";
  if ((normalized.includes("dch") || normalized.includes("dudhichua")) && normalized.includes("east")) return "DCH East";
  if ((normalized.includes("dch") || normalized.includes("dudhichua")) && normalized.includes("west")) return "DCH West";
  if (normalized.includes("dch") || normalized.includes("dudhichua")) return "Dudhichua";
  if (normalized.includes("lalpeth")) return "Sasti";
  if (normalized.includes("gauri") || normalized.includes("gouri")) return "Gauri";
  if (normalized.includes("majri")) return "Majri";
  if (normalized.includes("jayant")) return "Jayant";
  return value;
}

function matchesSite(vehicle, requestedSite) {
  const normalized = String(requestedSite || "").trim().toLowerCase();
  if (!normalized || normalized === "all") return true;
  return [vehicle.siteId, vehicle.siteName]
    .filter(Boolean)
    .some((value) => {
      const candidate = String(value).trim().toLowerCase();
      return candidate === normalized || candidate.includes(normalized) || normalized.includes(candidate);
    });
}

async function loadDriverStandstillReport(request) {
  const requestedDate = String(request.query.get("date") || currentKolkataDate()).trim();
  const shift = String(request.query.get("shift") || "A").trim().toUpperCase();
  const requestedSite = String(request.query.get("site") || "Gauri").trim();
  const requestedStartTime = String(request.query.get("startTime") || "").trim();
  const requestedStopTime = String(request.query.get("stopTime") || "").trim();
  const reportSite = requestedSite.toLowerCase() === "all" ? "Gauri" : requestedSite;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(requestedDate) || !["A", "B", "C"].includes(shift)) {
    throw Object.assign(new Error("A valid date and Shift A, B, or C are required."), { statusCode: 400 });
  }

  const hasCustomTimeRange = Boolean(requestedStartTime || requestedStopTime);
  const dateResolution = hasCustomTimeRange
    ? {
      date: requestedDate,
      requestedDate,
      fallbackApplied: false,
    }
    : resolveRecentReportDate(
      requestedDate,
      currentKolkataDate(),
      Number(process.env.VOLVO_RFMS_REPORT_HISTORY_DAYS || 13),
    );
  let date = dateResolution.date;

  let window = getReportWindow(
    scheduleSiteName(reportSite),
    date,
    shift,
    requestedStartTime,
    requestedStopTime,
  );
  if (!window.active) {
    throw Object.assign(new Error(
      window.validationError || "The selected site does not have a configured shift schedule.",
    ), { statusCode: 400 });
  }

  const frozenReport = findFrozenDriverReport({
    date,
    site: scheduleSiteName(reportSite),
    window,
  });
  if (frozenReport) {
    return {
      reportType: "Driverwise Standstill Tracking",
      generatedAt: frozenReport.generatedAt,
      oem: "Volvo",
      columns: frozenReport.columns,
      rows: frozenReport.rows,
      summary: frozenReport.summary,
      live: false,
      frozen: true,
      source: "VOLVO_CONNECT_FROZEN_REPORT",
      period: {
        date,
        requestedDate,
        fallbackApplied: false,
        shift,
        site: frozenReport.site,
        start: window.shiftStart,
        end: window.shiftEnd,
        timezone: window.timezone,
        customTimeRange: true,
      },
      siteFilterApplied: true,
      driverSource: "FROZEN_COMPLETED_REPORT",
      historyRecords: null,
      siteVehicleCount: frozenReport.rows.length,
      reportedVehicleCount: frozenReport.rows.length,
      notice: "Completed Volvo report frozen after the full-day period. These values will not change.",
    };
  }

  return driverReportCache.getOrLoad({
    scope: `${date}|${shift}|${reportSite.toLowerCase()}|${rosterRevision(await listEquipment())}`,
    start: window.shiftStart,
    end: window.shiftEnd,
  }, async () => {
    const snapshot = await loadSnapshot();
    const siteVehicles = snapshot.vehicles.filter((vehicle) => matchesSite(vehicle, reportSite));
    const siteFilterApplied = siteVehicles.length > 0;
    const selectedVehicles = siteVehicles;
    // Keep subscribed trucks visible without querying VINs absent from the OEM catalog.
    const historyVehicles = selectedVehicles.filter(vehicle => vehicle.oemCatalogAvailable !== false);
    const fallbackDriverMap = parseDriverMap(process.env.VOLVO_RFMS_DRIVER_MAP_JSON);
    let driverDirectory = emptyDriverDirectory();
    let liveDriverConnected = false;
    try {
      driverDirectory = await savedDrivers();
      liveDriverConnected = driverDirectory.driverCount > 0;
    } catch {
      liveDriverConnected = false;
    }
    const buildRows = (statuses, reportWindow) => buildDriverStandstillRows({
      vehicles: selectedVehicles,
      statuses,
      shiftStart: reportWindow.shiftStart,
      shiftEnd: reportWindow.shiftEnd,
      shiftName: shift,
      driverMap: new Map([...fallbackDriverMap, ...driverNameMap(driverDirectory)]),
      now: new Date(),
      // A truck may report multiple drivers during one shift. The report is a
      // fleet view, so combine those intervals into one exact row per Volvo VIN.
      groupByVehicle: true,
      metricProfile: "volvo-manager",
    });
    let statuses = [];
    let rows = [];
    let availabilityFallbackApplied = false;
    const client = createVolvoClientFromEnv();
    const fallbackDays = window.customTimeRange
      ? 0
      : Math.max(0, Number(process.env.VOLVO_RFMS_REPORT_FALLBACK_DAYS || 1));
    const historyStrategy = reportHistoryStrategy(reportSite, {
      concurrency: Number(process.env.VOLVO_RFMS_DRIVER_REPORT_CONCURRENCY || 6),
      vehicleRequestThreshold: Number(process.env.VOLVO_RFMS_DIRECT_VIN_REPORT_LIMIT || 20),
      majriConcurrency: Number(process.env.VOLVO_RFMS_MAJRI_REPORT_CONCURRENCY || 12),
    });
    const historyOptions = {
      maxPages: Number(process.env.VOLVO_RFMS_HISTORICAL_MAX_PAGES || 120),
      concurrency: historyStrategy.concurrency,
      requestDelayMs: Number(process.env.VOLVO_RFMS_DRIVER_REPORT_REQUEST_DELAY_MS || 0),
      retryAttempts: Number(process.env.VOLVO_RFMS_DRIVER_REPORT_RETRY_ATTEMPTS || 3),
      retryDelayMs: Number(process.env.VOLVO_RFMS_DRIVER_REPORT_RETRY_DELAY_MS || 250),
      // A missing VIN makes fleet totals incorrect. Fail the request after retries
      // instead of caching and presenting a partial historical report.
      continueOnError: false,
    };
    if (historyVehicles.length) {
      const candidates = Array.from({ length: fallbackDays + 1 }, (_, dayOffset) => {
        const candidateDate = subtractCalendarDays(dateResolution.date, dayOffset);
        return {
          date: candidateDate,
          window: window.customTimeRange
            ? window
            : getShiftWindow(scheduleSiteName(reportSite), candidateDate, shift),
        };
      });
      const history = await fetchReportHistoryCandidates(persistedHistoryClient(client, undefined, historyVehicles), historyVehicles, {
        ...historyOptions,
        // Sasti shares the hourly fleet snapshots already collected by the timer.
        vehicleRequestThreshold: /sasti/i.test(reportSite) ? 0 : historyStrategy.vehicleRequestThreshold,
        candidates,
        buildRows,
        now: new Date(),
      });
      statuses = history.statuses;
      rows = history.rows;
      if (history.rows.length && history.candidate) {
        date = history.candidate.date;
        window = history.candidate.window;
        availabilityFallbackApplied = history.candidateIndex > 0;
      }
    }
    const columns = [
      "Vehicles",
      "Drivers",
      "Total time (hh:mm)",
      "Driving (km)",
      "Diesel engine on (l)",
      "Avg diesel engine on (km/l)",
      "Standstill (%)",
      "Standstill (hh:mm)",
      "Engine load % time of Total time (%)",
      "Coasting (%)",
      "Avg diesel (l/h)",
    ];
    const reportRows = rows.map((row) => ({
      "Vehicles": row.vehicle,
      "Drivers": row.driver,
      "Total time (hh:mm)": row.totalTime,
      "Driving (km)": row.drivingKm,
      "Diesel engine on (l)": row.dieselEngineOnLitres,
      "Avg diesel engine on (km/l)": row.averageDieselEngineKmPerLitre,
      "Fuel consumed (litres)": row.fuelLitres,
      "Standstill (%)": row.standstillPercent,
      "Standstill (hh:mm)": row.standstillTime,
      "Engine load % time of Total time (%)": row.engineLoadPercent,
      "Coasting (%)": row.coastingPercent,
      "Avg diesel (l/h)": row.averageDieselLitresPerHour,
    }));
    const measuredVins = new Set(rows.map(row => String(row.vin).toUpperCase()));
    for (const vehicle of selectedVehicles) {
      if (measuredVins.has(String(vehicle.trackerId).toUpperCase())) continue;
      reportRows.push({ ...Object.fromEntries(columns.map(column => [column, null])),
        Vehicles: vehicle.vehicleNumber, Drivers: "Unknown", "Fuel consumed (litres)": null });
    }
    const notices = [];
    if (reportRows.length > rows.length) notices.push(`${reportRows.length} Equipment Master vehicles shown; ${rows.length} have measured shift data. Missing OEM readings are shown as dashes, not zero.`);
    if (dateResolution.fallbackApplied) {
      notices.push(`The selected demo date ${requestedDate} is outside Volvo's live history window. Showing ${date} instead.`);
    }
    if (availabilityFallbackApplied) {
      notices.push(`No complete Volvo intervals were available for ${dateResolution.date}. Showing the latest available Shift ${shift} data from ${date}.`);
    }
    if (!siteFilterApplied) {
      notices.push(`No Volvo vehicles have a ${scheduleSiteName(reportSite)} site assignment. Configure the Volvo VIN-to-site mapping to load this report.`);
    }
    if (!liveDriverConnected) {
      notices.push("Live Volvo driver details are temporarily unavailable; masked driver identifiers are shown where available.");
    }

    const value = {
      reportType: "Driverwise Standstill Tracking",
      generatedAt: new Date().toISOString(),
      columns,
      rows: reportRows,
      live: true,
      source: "VOLVO_RFMS_HISTORY",
      period: {
        date,
        requestedDate,
        fallbackApplied: dateResolution.fallbackApplied || availabilityFallbackApplied,
        shift,
        site: scheduleSiteName(reportSite),
        start: window.shiftStart,
        end: window.shiftEnd,
        timezone: window.timezone,
        customTimeRange: window.customTimeRange,
      },
      siteFilterApplied,
      driverSource: liveDriverConnected ? "VOLVO_GROUP_DRIVER_API" : "MASKED_IDENTIFIER_FALLBACK",
      driverRecords: driverDirectory.driverCount,
      driverTimes: driverDirectory.driverTimeCount,
      historyRecords: statuses.length,
      siteVehicleCount: selectedVehicles.length,
      reportedVehicleCount: reportRows.length,
      notice: notices.length ? notices.join(" ") : null,
      unsupportedMetrics: {
        iShiftPerformanceTimePercent: "Requires a Volvo Connect analytics field or formula; it is not in standard RFMS 2.1 accumulated data.",
        aboveEconomyPercent: "Requires Volvo's economy-band definition or analytics endpoint; it is not a standard RFMS field.",
      },
    };
    return value;
  });
}

async function handleDriverReport(request, context) {
  if (request.method === "OPTIONS") return response(request, 204, null);
  try {
    const actor = await requireActor(request);
    if (!["Super Admin", "Management", "Fleet Manager"].includes(actor.role)) {
      throw Object.assign(new Error("Permission denied."), { statusCode: 403, isPortalAuth: true });
    }
    const saved = await requestReport(request.query);
    return response(request, saved.status, saved.report);
  } catch (error) {
    const secrets = [process.env.VOLVO_RFMS_USERNAME, process.env.VOLVO_RFMS_PASSWORD];
    context.error("Volvo driver standstill report failed", safeErrorMessage(error, secrets));
    const status = [400, 401, 403, 429, 503].includes(error.statusCode) ? error.statusCode : 502;
    const retryAfterSeconds = status === 429 ? Math.max(1, Math.ceil((error.retryAfterMs || 60_000) / 1000)) : undefined;
    const result = response(request, status, {
      message: status === 401 ? "Authentication required." : safeErrorMessage(error, secrets),
      ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
    });
    if (retryAfterSeconds) {
      result.headers["Retry-After"] = String(retryAfterSeconds);
      result.headers["Access-Control-Expose-Headers"] = "Retry-After";
    }
    return result;
  }
}

function clearSnapshotCaches() {
  cachedSnapshot = null;
  clearVolvoLiveCache();
  clearVolvoDriverCache();
  clearVolvoScoresCache();
  driverReportCache.clear();
}

function safeSecretEquals(actual, expected) {
  const left = Buffer.from(String(actual || ""));
  const right = Buffer.from(String(expected || ""));
  return left.length > 0 && left.length === right.length && timingSafeEqual(left, right);
}

function requestSyncSecret(request) {
  const authorization = request.headers.get("authorization") || "";
  const bearer = authorization.match(/^Bearer\s+(.+)$/i)?.[1] || "";
  return request.headers.get("x-volvo-sync-secret") || bearer;
}

function volvoSecrets() {
  return [
    process.env.VOLVO_CLIENT_ID,
    process.env.VOLVO_CLIENT_SECRET,
    process.env.VOLVO_API_KEY,
    process.env.VOLVO_API_USERNAME,
    process.env.VOLVO_API_PASSWORD,
    process.env.VOLVO_RFMS_USERNAME,
    process.env.VOLVO_RFMS_PASSWORD,
    process.env.VOLVO_DRIVER_API_USERNAME,
    process.env.VOLVO_DRIVER_API_PASSWORD,
    process.env.VOLVO_SCORES_API_USERNAME,
    process.env.VOLVO_SCORES_API_PASSWORD,
    process.env.VOLVO_SYNC_SECRET,
  ];
}

function volvoFailureResponse(request, context, error, label) {
  context.error(label, safeErrorMessage(error, volvoSecrets()));
  const upstreamAuthFailure = !error.isPortalAuth && [401, 403].includes(error.statusCode);
  const status = upstreamAuthFailure ? 502 : [400, 401, 403, 429, 503].includes(error.statusCode) ? error.statusCode : 502;
  return response(request, status, {
    message: upstreamAuthFailure
      ? "Volvo API authorization failed. Check the server-side API subscription, credentials and vehicle permissions."
      : status === 401
        ? "Authentication required."
        : status === 403
          ? "Permission denied."
          : "Volvo vehicle data is temporarily unavailable.",
  });
}

async function handleLiveVehicles(request, context) {
  if (request.method === "OPTIONS") return response(request, 204, null);
  try {
    const actor = await requireActor(request);
    const [liveSnapshot, portalSnapshot, driverDirectory] = await Promise.all([
      getLiveVolvoSnapshot({ allowBootstrap: false }),
      loadSnapshot(),
      savedDrivers().catch(() => emptyDriverDirectory()),
    ]);
    const liveByVin = new Map(liveSnapshot.vehicles.map((vehicle) => [vehicle.vin, vehicle]));
    const canViewPrecise = canViewPreciseVolvoData(actor);
    const vehicles = portalSnapshot.vehicles.map((portalVehicle) => {
      const vehicle = liveByVin.get(portalVehicle.trackerId) || makeNoDataLiveVehicle(portalVehicle);
      const driver = findDriverDetails(driverDirectory, vehicle.driverId);
      return {
        ...vehicle,
        vin: canViewPrecise ? vehicle.vin : maskVin(vehicle.vin),
        displayVin: maskVin(vehicle.vin),
        driverId: canViewPrecise ? vehicle.driverId : null,
        maskedDriverId: vehicle.maskedDriverId || null,
        driverName: driver?.name || null,
        driverMobile: canViewPrecise ? driver?.phone || null : null,
        driverTime: driver?.driverTime || null,
        latitude: canViewPrecise ? vehicle.latitude : null,
        longitude: canViewPrecise ? vehicle.longitude : null,
        heading: canViewPrecise ? vehicle.heading : null,
        altitudeMetres: canViewPrecise ? vehicle.altitudeMetres : null,
        master: portalVehicle ? {
          vehicleNumber: portalVehicle.vehicleNumber,
          model: portalVehicle.modelNumber,
          siteId: portalVehicle.siteId,
          siteName: portalVehicle.siteName,
          contractType: portalVehicle.contractType,
          commissioningDate: portalVehicle.commissioningDate,
          serviceStatus: portalVehicle.serviceStatus || null,
          rawSiteName: portalVehicle.rawSiteName || null,
        } : null,
      };
    });
    const returnedSummary = vehicles.reduce((summary, vehicle) => {
      if (vehicle.movementState === "MOVING") summary.moving += 1;
      else if (vehicle.movementState === "STANDSTILL") summary.standstill += 1;
      else if (vehicle.movementState === "PARKED") summary.parked += 1;
      else summary.unknown += 1;
      if (vehicle.isStale) summary.stale += 1;
      if (vehicle.eventType === "NO_LIVE_DATA" || vehicle.freshness?.state === "no-data") summary.noData += 1;
      return summary;
    }, {
      total: vehicles.length,
      moving: 0,
      standstill: 0,
      parked: 0,
      unknown: 0,
      stale: 0,
      noData: 0,
    });
    return response(request, 200, {
      ...liveSnapshot,
      generatedAt: liveSnapshot.meta.fetchedAt,
      lastSuccessfulSyncAt: liveSnapshot.meta.lastSuccessfulSyncAt,
      vehicles,
      summary: {
        ...returnedSummary,
        stopped: returnedSummary.standstill + returnedSummary.parked,
      },
      sync: {
        status: portalSnapshot.integration.status === "connected" ? "healthy" : "degraded",
        positionsLastSyncedAt: liveSnapshot.meta.positionsLastSyncedAt
          || liveSnapshot.meta.lastSuccessfulSyncAt,
        statusLastSyncedAt: liveSnapshot.meta.snapshotStatusLastSyncedAt
          || liveSnapshot.meta.accumulatedStatusLastSyncedAt
          || liveSnapshot.meta.lastSuccessfulSyncAt,
        driversLastSyncedAt: driverDirectory.fetchedAt,
        driverRecords: driverDirectory.driverCount,
        driverTimes: driverDirectory.driverTimeCount,
      },
    });
  } catch (error) {
    return volvoFailureResponse(request, context, error, "Volvo live vehicle request failed");
  }
}

async function handleManualRefresh(request, context) {
  if (request.method === "OPTIONS") return response(request, 204, null);
  try {
    const actor = await requireActor(request);
    if (!["Super Admin", "Management", "Fleet Manager"].includes(actor.role)) {
      throw Object.assign(new Error("Permission denied."), { statusCode: 403, isPortalAuth: true });
    }
    const sync = await synchronizeVolvo({ force: true });
    clearSnapshotCaches();
    return response(request, 200, {
      ok: true,
      sync,
      snapshot: await getLiveVolvoSnapshot({ allowBootstrap: false, force: true }),
    });
  } catch (error) {
    return volvoFailureResponse(request, context, error, "Volvo manual synchronization failed");
  }
}

async function handleInternalSync(request, context) {
  if (request.method === "OPTIONS") return response(request, 204, null);
  const expected = process.env.VOLVO_SYNC_SECRET;
  if (!expected || !safeSecretEquals(requestSyncSecret(request), expected)) {
    return response(request, 401, { message: "Authentication required." });
  }
  try {
    const sync = await synchronizeVolvo();
    clearSnapshotCaches();
    return response(request, 200, { ok: true, sync });
  } catch (error) {
    return volvoFailureResponse(request, context, error, "Volvo internal synchronization failed");
  }
}

app.http("volvoVehicles", {
  route: "integrations/volvo/vehicles",
  authLevel: "anonymous",
  methods: ["GET", "OPTIONS"],
  handler: (request, context) => handle(request, context, (snapshot) => snapshot),
});

app.http("volvoStatus", {
  route: "integrations/volvo/status",
  authLevel: "anonymous",
  methods: ["GET", "OPTIONS"],
  handler: (request, context) => handle(request, context, (snapshot) => snapshot.integration),
});

app.http("volvoDriverStandstillReport", {
  route: "integrations/volvo/driver-standstill",
  authLevel: "anonymous",
  methods: ["GET", "OPTIONS"],
  handler: handleDriverReport,
});

app.http("volvoScores", {
  route: "integrations/volvo/scores",
  authLevel: "anonymous",
  methods: ["GET", "OPTIONS"],
  handler: handleScores,
});

app.http("volvoLiveVehicles", {
  route: "vehicles/live",
  authLevel: "anonymous",
  methods: ["GET", "OPTIONS"],
  handler: handleLiveVehicles,
});

app.http("volvoManualRefresh", {
  route: "integrations/volvo/refresh",
  authLevel: "anonymous",
  methods: ["POST", "OPTIONS"],
  handler: handleManualRefresh,
});

app.http("volvoInternalSync", {
  route: "internal/volvo-sync",
  authLevel: "anonymous",
  methods: ["POST", "OPTIONS"],
  handler: handleInternalSync,
});

app.timer("volvoScheduledSync", {
  schedule: "0 */5 * * * *",
  handler: async (_timer, context) => {
    const configured = Boolean(
      process.env.VOLVO_API_USERNAME
      || process.env.VOLVO_CLIENT_ID
      || process.env.VOLVO_RFMS_USERNAME
      || String(process.env.USE_MOCK_VOLVO_DATA || "").toLowerCase() === "true",
    );
    if (!configured) return;
    try {
      await synchronizeVolvo();
      await refreshDirectory().catch(()=>context.warn("Volvo catalog refresh delayed"));
      await getLiveVolvoDriverDirectory().then(directory=>oemDb.save("volvo-drivers",
        {...directory,byId:[...directory.byId]})).catch(()=>context.warn("Volvo driver refresh delayed"));
      clearSnapshotCaches();
    } catch (error) {
      context.error("Scheduled Volvo synchronization failed", safeErrorMessage(error, volvoSecrets()));
    }
  },
});

// Timer leases plus persisted per-job claims coordinate workers across restarts/instances.
app.timer("volvoReportCollector", {
  schedule: "*/10 * * * * *",
  handler: async (_timer, context) => {
    if (!(process.env.VOLVO_API_USERNAME || process.env.VOLVO_CLIENT_ID || process.env.VOLVO_RFMS_USERNAME)) return;
    const background = require("../lib/volvo/volvoBackgroundStore");
    const startedAt = new Date().toISOString();
    try {
      await background.write("collector-status", {startedAt,status:"running"});
      const result = await processReportJobs(loadDriverStandstillReport);
      context.log("Volvo report collector", result);
      if (!result.retryInMs) await collectRecentHistory(createVolvoClientFromEnv());
      await background.write("collector-status", {startedAt,finishedAt:new Date().toISOString(),status:result.retryInMs ? "waiting" : "ready",...result});
    }
    catch (error) {
      await background.write("collector-status", {startedAt,finishedAt:new Date().toISOString(),status:"waiting",upstreamStatus:error.statusCode || 500}).catch(() => {});
      context.error("Volvo report collector unavailable", error.statusCode || 500);
    }
  },
});

app.http("volvoCollectionStatus", {
  route:"internal/volvo-collection-status", authLevel:"function", methods:["GET"],
  handler:async () => {
    const background = require("../lib/volvo/volvoBackgroundStore");
    const [heartbeat,cursor,jobs] = await Promise.all([background.read("collector-status"),background.get("CONTROL","HISTORY_CURSOR"),background.jobs()]);
    return {jsonBody:{collector:heartbeat?.value || null,historyThrough:cursor?.through || null,queued:jobs.filter(job=>["running","queued"].includes(job.status)).length,completed:jobs.filter(job=>job.status==="complete").length}};
  },
});

module.exports = { loadDriverStandstillReport };
