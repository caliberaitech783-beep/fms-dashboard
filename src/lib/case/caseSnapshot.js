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
function normalizeSnapshot(payload, vin) {
  const body = payload.SingleEquipment ?? payload.Fleet ?? payload;
  const machines = body.Equipment ?? body;
  const item = [machines].flat().find(row => {
    const header = row?.EquipmentHeader;
    return String(header?.VIN || header?.SerialNumber || "").trim().toUpperCase() === vin.toUpperCase();
  });
  if (!item) return { issue: "VIN mismatch" };
  const engine = [item.EngineStatus].flat().find(row => row && (!row.EngineNumber || Number(row.EngineNumber) === 1));
  const at = instant(engine?.datetime ?? engine?.["@_datetime"] ?? engine?.dateTime);
  const value = String(engine?.Running).trim().toLowerCase();
  const running = ["true", "1", "on", "running"].includes(value) ? true
    : ["false", "0", "off", "stopped"].includes(value) ? false : null;
  return {
    at, running,
    hours: numeric(item.CumulativeOperatingHours?.Hour),
    fuel: numeric(item.FuelRemaining?.Percent, 100),
    def: numeric(item.DEFRemaining?.Percent, 100),
    issue: running === null || !at ? "No timestamped engine signal" : null,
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
  async function load(item) {
    const vin = String(item.vin || "").trim();
    if (!/^[a-z0-9_-]+$/i.test(vin)) return {issue: "Invalid VIN"};
    if (paused) return {issue: "Snapshot deferred"};
    try {
      const res = await fetchImpl(new URL(vin, root).href, {
        redirect: "error",
        signal: AbortSignal.timeout(Math.min(10000, timeoutMs(env))),
        headers: {
          Accept: "application/xml",
          Authorization: "Bearer " + bearerValue(config.accessToken),
          "Ocp-Apim-Subscription-Key": config.subscriptionKey,
        },
      });
      if (res.status === 429 || res.status === 401) paused = true;
      if (!res.ok) return {issue: "Snapshot HTTP " + res.status};
      return normalizeSnapshot(parseDocument(await res.text()), vin);
    } catch {
      return {issue: "Snapshot unavailable"};
    }
  }
  for (let i = 0; i < payload.equipment.length; i += 4) {
    const batch = payload.equipment.slice(i, i + 4);
    equipment.push(...await Promise.all(batch.map(async item => ({...item, engine: await load(item)}))));
  }
  return {...payload, equipment};
}
module.exports = { normalizeSnapshot, parseDocument, withSnapshots };
