const { XMLParser } = require("fast-xml-parser");
const { bearerValue, equipmentUrl, timeoutMs, validateConfiguration } = require("./caseClient");

const parser = new XMLParser({
  ignoreAttributes: false, removeNSPrefix: true, parseTagValue: false, processEntities: false,
});
function parseDocument(text) {
  if (!text.trimStart().startsWith("<")) return JSON.parse(text);
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw Error("Unexpected XML declaration");
  return parser.parse(text);
}

function instant(value) {
  const date = Date.parse(value);
  return Number.isFinite(date) && /(?:Z|[+-]\d\d:\d\d)$/i.test(value) ? new Date(date).toISOString() : null;
}
function numeric(value, max = Infinity) {
  if (!["number", "string"].includes(typeof value) || !String(value).trim()) return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n <= max ? n : null;
}
function timeOf(row) {
  return instant(row?.datetime ?? row?.["@_datetime"] ?? row?.dateTime ?? row?.DateTime ?? row?.["@_dateTime"]);
}

function latestEngine(rows, now = Date.now()) {
  let latest = null;
  for (const row of [rows].flat()) {
    if (!row || (Number(row.EngineNumber) > 1)) continue;
    const at = timeOf(row);
    if (!at || Date.parse(at) > now || (latest && latest.at >= at)) continue;
    const value = String(row.Running).trim().toLowerCase();
    if (["true","1","on","running"].includes(value)) latest = { at, running: true };
    if (["false","0","off","stopped"].includes(value)) latest = { at, running: false };
  }
  return latest;
}

function normalizeSnapshot(payload, vin) {
  const body = payload.SingleEquipment ?? payload.Fleet ?? payload;
  const machines = body.Equipment ?? body;
  const item = [machines].flat().find(row => {
    const header = row?.EquipmentHeader;
    return String(header?.VIN || header?.SerialNumber || "").trim().toUpperCase() === vin.toUpperCase();
  });
  if (!item) return { issue: "VIN mismatch" };
  const engine = latestEngine(item.EngineStatus);
  const lastSignal = [item.Location,item.CumulativeOperatingHours,item.FuelRemaining,item.DEFRemaining,item.FuelUsedLast24,item.Distance]
    .map(timeOf).filter(at => at && Date.parse(at) <= Date.now()).sort().pop();
  return {
    at: engine?.at || lastSignal || null, running: engine?.running ?? null,
    positionAt: timeOf(item.Location),
    hours: numeric(item.CumulativeOperatingHours?.Hour),
    fuel: numeric(item.FuelRemaining?.Percent, 100),
    def: numeric(item.DEFRemaining?.Percent, 100),
    issue: !engine ? "No timestamped engine signal" : null,
  };
}

// One VIN per request so a machine without consent cannot block the rest of the fleet.
async function withSnapshots(payload, {env = process.env, fetchImpl = globalThis.fetch} = {}) {
  const config = validateConfiguration(env);
  const root = new URL(equipmentUrl(env));
  root.search = "";
  root.pathname = root.pathname.replace(/\/equipment$/i, "/Fleet/Equipment/");
  const equipment = [];
  let paused = false;
  const now = Date.now();
  const iso = n => new Date(n).toISOString().replace(/\.\d+Z$/, "Z");
  async function request(path, accept) {
    const res = await fetchImpl(new URL(path, root).href, {
      redirect: "error",
      signal: AbortSignal.timeout(Math.min(10000, timeoutMs(env))),
      headers: {
        Accept: accept,
        Authorization: "Bearer " + bearerValue(config.accessToken),
        "Ocp-Apim-Subscription-Key": config.subscriptionKey,
      },
    });
    if (res.status === 429 || res.status === 401) paused = true;
    if (!res.ok) return {issue: "HTTP " + res.status};
    const body = await res.text();
    return {data: body.trim() ? parseDocument(body) : {}};
  }

  async function load(item) {
    const vin = String(item.vin || "").trim();
    if (!/^[a-z0-9_-]+$/i.test(vin)) return {issue: "Invalid VIN"};
    if (paused) return {issue: "Snapshot deferred"};
    let snapshot;
    try {
      const response = await request(vin, "application/xml");
      if (response.issue) return {issue: "Snapshot " + response.issue};
      snapshot = normalizeSnapshot(response.data, vin);
    } catch {
      return {issue: "Snapshot unavailable"};
    }
    if (paused || snapshot.issue === "VIN mismatch" || (snapshot.running !== null && Date.parse(snapshot.at) >= now - 30*60000)) return snapshot;
    // Ask for engine events independently when the single-equipment snapshot lacks recent state.
    const path = vin + "/EngineCondition/" + iso(now - 30*60000) + "/" + iso(now) + "/";
    try {
      const response = await request(path + "1", "application/json");
      if (response.issue) return {...snapshot, issue:"Engine history " + response.issue};
      const body = response.data.EngineStatusMessages ?? response.data;
      let latest = latestEngine(body.EngineStatus ?? body.EngineCondition, now);
      const last = [body.Links].flat().find(link => link?.rel === "last");
      // Read only the page number. Never forward credentials to a URL returned by a machine.
      const page = Number(String(last?.href || "").split("?")[0].split("/").pop());
      if (page > 1 && Number.isInteger(page) && page <= 100 && !paused) {
        const tail = await request(path + page, "application/json");
        if (tail.issue) return {...snapshot,issue:"Engine history " + tail.issue};
        const result = tail.data.EngineStatusMessages ?? tail.data;
        const end = latestEngine(result.EngineStatus ?? result.EngineCondition, now);
        if (end && (!latest || end.at > latest.at)) latest = end;
      }
      if (latest && (snapshot.running === null || !snapshot.at || latest.at > snapshot.at)) return {...snapshot,...latest,issue:null};
      return snapshot;
    } catch {
      return {...snapshot,issue:"Engine history unavailable"};
    }
  }
  for (let i = 0; i < payload.equipment.length; i += 4) {
    const batch = payload.equipment.slice(i, i + 4);
    equipment.push(...await Promise.all(batch.map(async item => ({...item, engine: await load(item)}))));
  }
  return {...payload, equipment};
}
module.exports = { normalizeSnapshot, parseDocument, withSnapshots };
