const { createHash } = require("node:crypto");
const FIELDS = ["equipment", "serialNumber", "category", "model", "oem", "location", "roadStatus", "driver"];
const ROAD_STATUSES = ["On road", "Off road", "Unknown"];
function normalizeEquipment(input) {
  if (!input || typeof input !== "object") throw Object.assign(new Error("Invalid equipment record."), { statusCode: 400 });
  const row = Object.fromEntries(FIELDS.map(key => [key, String(input[key] ?? "").trim()]));
  if (!row.equipment || !row.serialNumber) throw Object.assign(new Error("Equipment / door number and serial number are required."), { statusCode: 400 });
  if (Object.values(row).some(value => value.length > 200)) throw Object.assign(new Error("Equipment fields must be 200 characters or fewer."), { statusCode: 400 });
  row.serialNumber = row.serialNumber.toUpperCase();
  row.subscription = String(input.subscription || "Auto");
  if (!["Auto", "Subscribed", "Not subscribed"].includes(row.subscription)) throw Object.assign(new Error("Invalid subscription."), { statusCode: 400 });
  row.roadStatus ||= "Unknown";
  if (!ROAD_STATUSES.includes(row.roadStatus)) throw Object.assign(new Error("Road status must be On road, Off road or Unknown."), { statusCode: 400 });
  row.id = createHash("sha256").update(row.serialNumber).digest("hex");
  return row;
}
function importedEquipment(row) {
  const source = row.sourceColumns || {};
  const serialNumber = row.vin || "";
  const record = {
    id: serialNumber ? createHash("sha256").update(serialNumber.trim().toUpperCase()).digest("hex") : `imported-${row.rowKey}`,
    driver: source.Driver || source["Driver Name"] || source.driverName || "",
    equipment: row.vehicleNumber || "", serialNumber, model: row.vehicleModel || "",
    location: row.siteName || row.rawSiteName || "", category: source.Category || source["Product Group"] || "",
    oem: source.OEM || source.Company || "", roadStatus: "Unknown",
  };
  return Object.fromEntries(Object.entries(record).map(([key, value]) => [key, String(value)]));
}
function mergeEquipment(imported, entities) {
  const rows = new Map(imported.map(row => { const record = importedEquipment(row); return [record.id, record]; }));
  for (const entity of entities) {
    if (entity.deleted) rows.delete(entity.rowKey);
    else { const record = JSON.parse(entity.recordJson); rows.set(record.id, record); }
  }
  return [...rows.values()];
}
function syncEquipment(rows, imported) {
  const sources = new Map(imported.map(row => { const record = importedEquipment(row); return [record.id, record]; }));
  return rows.flatMap(row => {
    const source = sources.get(row.id);
    if (!source) return [];
    const next = { ...row, model: source.model || row.model, driver: source.driver || row.driver || "" };
    return next.model !== row.model || next.driver !== (row.driver || "") ? [next] : [];
  });
}
function equipmentSites(imported, entities) {
  const { resolveImportedSite } = require("./vehicleMasterIntegration");
  const sourceIds = new Map(imported.map(row => [importedEquipment(row).id, row.siteId || resolveImportedSite(row.rawSiteName)?.id]));
  const overrides = new Set(entities.filter(row => !row.deleted).map(row => row.rowKey));
  const groups = new Map();
  for (const row of mergeEquipment(imported, entities)) {
    const name = row.location.trim();
    if (!name || name === "-") continue;
    // Exact known site IDs first avoids the legacy Jayant 2 import alias.
    const known = { "jayant 1": "site-ncl-jayant-1", "jayant 2": "site-ncl-jayant-2" };
    const id = known[name.toLowerCase()] || resolveImportedSite(name)?.id || sourceIds.get(row.id);
    if (!id) continue;
    const candidates = groups.get(id) || new Map();
    const candidate = candidates.get(name) || { name, count: 0, edited: false };
    candidate.count++; candidate.edited ||= overrides.has(row.id);
    candidates.set(name, candidate); groups.set(id, candidates);
  }
  return [...groups].map(([id, candidates]) => ({ id, name: [...candidates.values()].sort((a, b) => Number(b.edited) - Number(a.edited) || b.count - a.count || a.name.localeCompare(b.name))[0].name }));
}
module.exports = { normalizeEquipment, importedEquipment, mergeEquipment, syncEquipment, equipmentSites };
