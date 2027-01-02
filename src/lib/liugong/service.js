const fleet = require("./fleet.json");
const store = require("./store");
const number = value => value === null || value === undefined || value === "" || !Number.isFinite(Number(value)) || Number(value) < 0 ? null : Number(value);
const round = value => value === null ? null : Math.round(value * 100) / 100;
const ratio = (a, b, scale = 1) => a !== null && b > 0 ? round(a / b * scale) : null;
const day = date => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(date);
function vehicles(selectedFleet = fleet) {
  return selectedFleet.map(m => ({ id: `liugong-${m.serialNumber}`, vehicleNumber: m.serialNumber, doorNumber: m.doorNumber,
    source: "LIUGONG_NBI_LIVE", trackerId: m.serialNumber, trackerProvider: "LiuGong NBI",
    company: "LiuGong", assetCategory: m.productGroup === "Mining Truck" ? "Truck" : "HEMM",
    electric: !!m.electric, assetType: m.productGroup === "Pay Loader" ? "Loader" : m.productGroup === "Mining Truck" ? (m.electric ? "Tipper" : "Haul Pack") : "Excavator", modelNumber: m.model,
    siteId: m.siteId !== undefined ? m.siteId : (m.location === "Sasti" ? "site-wcl-sasti-ocm" : "site-wcl-gauri-pauni"),
    siteName: m.siteName ?? (m.location === "Sasti" ? "Sasti OCM" : "Gauri Pauni OCM"), contractType: null,
    fuelMeasurementUnit: m.electric ? "Unknown" : m.productGroup === "Mining Truck" ? "km/L" : "L/hr",
    status: "unknown", active: true, capacityM3: null, commissioningDate: null,
    fuelTankCapacityLitres: null, standardFuelNorm: null }));
}
function rowsFrom(value) {
  if (!value || typeof value !== "object") return [];
  for (const key of ["rows", "data", "list", "records"]) {
    if (Array.isArray(value[key])) return value[key];
    if (value[key] && typeof value[key] === "object") {
      const rows = rowsFrom(value[key]); if (rows.length) return rows;
    }
  }
  return [];
}
function normalizeDaily(row, electric = false) {
  const s = row.static || row.statistics || row;
  const date = String(s.dateFormate || row.public?.dateFormate || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  return { date, engineHours: number(s.workingHours), workingHours: number(s.jobHours),
    idleHours: number(s.idleTime ?? s.engineIdleTime), fuelLitres: electric ? null : number(s.oilConsumes),
    ...(electric ? {energyCounter:number(s.cumulativeEnergyConsumption),hoursCounter:number(s.cumulativeWorkingHours),chargedKwh:number(s.charCapa),chargeCount:number(s.charTimes),energyKwh:number(s.energyConsumes),chargeHours:number(s.chargeTime)} : {}) };
}
function loaderReading(raw) {
  const row = normalizeDaily(raw);
  if (!row) return null;
  const data = raw.static || raw.statistics || raw;
  const counter = number(data.cumulativeOilConsumption);
  // Zero and the fixed 32767.5 meter value occurred on days with positive hours.
  if (!(row.fuelLitres > 0) || counter === 0 || counter === 32767.5) row.fuelLitres = null;
  return row;
}

function loaderSummary(rows, from, to) {
  const days = 1 + (Date.parse(to) - Date.parse(from)) / 86400000;
  const valid = rows.filter(r => r.fuelLitres > 0 && r.engineHours > 0);
  const complete = valid.length === days;
  return { ...summarize(rows), fuelDays: valid.length,
    ...(!complete ? {fuelLitres:null, fuelRate:null} : {}) };
}

function summarize(rows) {
  const sum = key => { const values = rows.map(r => r[key]).filter(Number.isFinite); return values.length ? round(values.reduce((a,b) => a+b,0)) : null; };
  const engineHours = sum("engineHours"), workingHours = sum("workingHours"), idleHours = sum("idleHours"), fuelLitres = sum("fuelLitres");
  // Rates require matching inputs on every included day.
  const complete = keys => rows.length && rows.every(r => keys.every(k => r[k] !== null));
  return { engineHours, workingHours, idleHours, fuelLitres,
    fuelRate: complete(["fuelLitres", "engineHours"]) ? ratio(fuelLitres, engineHours) : null,
    workPercent: complete(["workingHours", "engineHours"]) ? ratio(workingHours, engineHours, 100) : null,
    idlePercent: complete(["idleHours", "engineHours"]) ? ratio(idleHours, engineHours, 100) : null };
}
function electricTotals(rows) {
  const sum = field => {
    const values = rows.map(row=>row[field]).filter(Number.isFinite);
    return values.length ? round(values.reduce((a,b)=>a+b,0)) : null;
  };
  return {chargedKwh:sum("chargedKwh"),chargeCount:sum("chargeCount"),energyKwh:sum("energyKwh"), chargeHours:sum("chargeHours")};
}
let token, expires = 0;
// Serialize daily and live requests, including login, within the timer host.
let queue = Promise.resolve(), nextRequest = 0;
function post(...args) {
  const job = queue.then(async () => {
    await new Promise(resolve => setTimeout(resolve, Math.max(0, nextRequest - Date.now())));
    nextRequest = Date.now() + 5300;
    return send(...args);
  });
  queue = job.catch(() => {});
  return job;
}
async function send(path, body, authenticated = true) {
  const response = await fetch(`https://ilinkopenapi.liugong.com/service${path}`, {
    method: "POST", signal: AbortSignal.timeout(30000),
    headers: { "Content-Type": "application/json", ...(authenticated ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok || (Number(data.code) !== 200 && !Array.isArray(data.Fleet?.Equipment))) {
    if (response.status === 401 || Number(data.code) === 401) expires = 0;
    throw Object.assign(new Error("LiuGong request failed"), {code: Number(data.code) || response.status});
  }
  return data;
}
let login;
async function authenticate(request) {
  if (token && expires > Date.now()) return;
  if (!login) login = (async () => {
    const auth = await request("/auth/login", { accessKey: process.env.LIUGONG_ACCESS_KEY, accessSecret: process.env.LIUGONG_ACCESS_SECRET }, false);
    token = typeof auth.data === "string" ? auth.data : auth.data?.access_token || auth.data?.token || auth.data?.accessToken || auth.token;
    if (!token) throw new Error("LiuGong authentication returned no token.");
    expires = Date.now() + 11 * 3600000;
  })().finally(() => { login = null; });
  await login;
}
async function deviceList() {
  await authenticate(post);
  return rowsFrom(await post("/open/OpenOutImp/devList",{}));
}
async function liveEquipment(selected = fleet) {
  if (!process.env.LIUGONG_ACCESS_KEY || !process.env.LIUGONG_ACCESS_SECRET) throw Error("LiuGong is not configured");
  await authenticate(post);
  const data = await post("/open/v2/getAllDeviceRealTimeDataV3UpTwo", { deviceList: selected.map(m => m.serialNumber) });
  if (!Array.isArray(data.Fleet?.Equipment)) throw Error("Missing LiuGong live fleet");
  return data.Fleet.Equipment;
}
async function synchronize(options = {}) {
  const storage = options.store || store, now = options.now || new Date();
  const request = options.request || post;
  const pause = options.pause || (() => new Promise(resolve => setTimeout(resolve, 5200)));
  if (!process.env.LIUGONG_ACCESS_KEY || !process.env.LIUGONG_ACCESS_SECRET) return { configured: false };
  await authenticate(request);
  // DailyData partitions by UTC date. Re-read the rolling fortnight even after bootstrap
  // so a prolonged outage or late OEM publication repairs itself.
  const startTime = Date.parse(day(new Date(now.getTime() - 13 * 86400000)) + "T00:00:00Z");
  const firstDate = new Date(startTime).toISOString().slice(0,10);
  let updated = 0;
  const failures = [];
  const reasons = {};
  for (const m of options.fleet || fleet) {
    try {
      const data = await request("/open/v2/getDailyData", {
        deviceList: [m.serialNumber], startTime, endTime: now.getTime(),
      });
      const fresh = rowsFrom(data)
        .filter(row => !row.public?.overallUnitSn || row.public.overallUnitSn === m.serialNumber)
        .map(row => m.dailyOnly ? loaderReading(row) : normalizeDaily(row,m.electric))
        .filter(row => row && row.date >= firstDate && row.date <= day(now) && (hasReading(row) || row.energyCounter!=null || row.hoursCounter!=null));
      if (!fresh.length) throw Object.assign(new Error("No readings"), {code:"empty"});
      const prior = await storage.loadSnapshot(m.serialNumber);
      const byDate = new Map((prior?.payload?.rows || []).map(r => [r.date, r]));
      for (const row of fresh.sort((a,b)=>a.date.localeCompare(b.date))) {
        const previous = byDate.get(row.date);
        if (previous && !m.dailyOnly) for (const field of metrics) row[field] ??= previous[field] ?? null;
        if (/^LGILGP33/.test(m.serialNumber)) {
          const priorDay=byDate.get(new Date(Date.parse(row.date+"T00:00Z")-86400000).toISOString().slice(0,10));
          for (const [meter,target,max] of [["energyCounter","energyKwh",Infinity],["hoursCounter","engineHours",24]]) {
            if (row[target]!=null || !Number.isFinite(row[meter]) || !Number.isFinite(priorDay?.[meter])) continue;
            const delta=row[meter]-priorDay[meter];
            if (delta>=0 && delta<=max) row[target]=round(delta);
          }
          if (row.engineHours!=null && row.engineHours<=24) {
            if (row.workingHours!=null && row.workingHours<=row.engineHours) row.idleHours ??= round(row.engineHours-row.workingHours);
            if (row.idleHours!=null && row.idleHours<=row.engineHours) row.workingHours ??= round(row.engineHours-row.idleHours);
          }
        }
        byDate.set(row.date, row);
      }
      const rows = [...byDate.values()].sort((a,b) => a.date.localeCompare(b.date)).slice(-90);
      await storage.saveSnapshot(m.serialNumber, { rows, bootstrapComplete: true }, { fetchedAt: now.toISOString(), recordCount: rows.length });
      updated++;
    } catch (error) {
      failures.push(m.serialNumber);
      const reason = error.code || error.statusCode || error.name;
      reasons[reason] = (reasons[reason] || 0) + 1;
    }
    await pause();
  }
  return { configured: true, updated, failures, reasons };
}
const metrics = ["engineHours", "workingHours", "idleHours", "fuelLitres", "energyKwh", "chargeHours", "chargedKwh", "chargeCount"];
const hasReading = row => metrics.some(field => Number.isFinite(row[field]));
async function report(from, to, storage = store, selectedFleet = fleet) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from || "") || !/^\d{4}-\d{2}-\d{2}$/.test(to || "") || from > to)
    throw Object.assign(new Error("Valid start and end dates are required."), { statusCode: 400 });
  const snapshots = await Promise.all(selectedFleet.map(m => storage.loadSnapshot(m.serialNumber)));
  return { generatedAt: new Date().toISOString(), vehicles: vehicles(selectedFleet),
    rows: selectedFleet.map((m,i) => { const snapshot = snapshots[i];
      const rows = (snapshot?.payload?.rows || []).filter(r => r.date >= from && r.date <= to && hasReading(r));
      return { serialNumber: m.serialNumber, ...(m.dailyOnly ? loaderSummary(rows, from, to) : summarize(rows)),
        ...(m.electric ? {fuelLitres:null, fuelRate:null, ...electricTotals(rows)} : {}), daysReported: rows.length,
        lastSyncAt: snapshot?.fetchedAt || null }; }),
    notice: `${snapshots.some(s => s?.payload?.rows?.length) ? "" : "No saved readings yet. Backend daily synchronization is pending or failed. "}LiuGong daily totals only. Today may be incomplete. Missing days are not estimated; distance, km/L and driver data are unavailable. Historical coverage grows as daily data is collected.` };
}
module.exports = { loaderReading, loaderSummary, deviceList, liveEquipment, fleet, vehicles, normalizeDaily, summarize, synchronize, report, rowsFrom };
