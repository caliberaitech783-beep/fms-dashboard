const { key, equipmentSite, equipmentOem, volvoRoster, additionalSasti } = require("./equipmentRoster");
const { normalizeEquipment } = require("./equipmentMaster");

const corrections = [
  ["V693", "YV2XG3OG6T8998983B29", "YV2XG30G6T8998983", "site-wcl-gauri-pauni"],
  ["V345", "YV2XBZOG8R8988109*B27*", "YV2XBZ0G8R8988109", "site-ncl-jayant-1"],
];

// Exact old serials prevent a later master edit from being silently replaced.
const remainingCorrections = [
  ["V18", "YV2XTYU0G1M8966032M23", "YV2XTY0GXM8966032", "site-wcl-dhoptala-ocm"],
  ["V19", "YV2XTYU0G1M8966033M23", "YV2XTY0G1M8966033", "site-wcl-dhoptala-ocm"],
  ["V23", "YB2XTY0G5M8966567A24", "YV2XTY0G5M8966567", "site-wcl-majri-ocm"],
  ["V24", "YV2XTY0GNM8966569A24", "YV2XTY0G9M8966569", "site-wcl-dhoptala-ocm"],
  ["V27", "YB2XTY0G4M8966575A24", "YV2XTY0G4M8966575", "site-wcl-majri-ocm"],
  ["V30", "YB2XTY0G1M8966579A24", "YV2XTY0G1M8966579", "site-wcl-dhoptala-ocm"],
  ["V82", "YV2XTYOG7N8972128A25", "YV2XTY0G7N8972128", "site-wcl-majri-ocm"],
  ["V83", "YV2XTYOG5N8972130A25", "YV2XTY0G5N8972130", "site-wcl-majri-ocm"],
  ["V84", "YV2XTYOG9N8972132A25", "YV2XTY0G9N8972132", "site-wcl-dhoptala-ocm"],
  ["V85", "YV2XTYOGON8972133A25", "YV2XTY0G0N8972133", "site-wcl-majri-ocm"],
  ["V86", "YV2XTYOG4N8972135A25", "YV2XTY0G4N8972135", "site-wcl-majri-ocm"],
  ["V94", "YV2XTYOG7N8971691M24", "YV2XTY0G7N8971691", "site-wcl-gauri-pauni"],
  ["V95", "YV2XTYOG6N8972007A25", "YV2XTY0G6N8972007", "site-wcl-gauri-pauni"],
  ["V96", "YV2XTYOGXN8972009A25", "YV2XTY0GXN8972009", "site-wcl-gauri-pauni"],
  ["V182", "YV2XTY0G3P8981337D26", "YV2XTY0G2P8981337", "site-wcl-dhoptala-ocm"],
  ["V356", "YV2XBZ0G7R8987956*C27*", "YV2XBZ0G0R8987956", "site-wcl-majri-ocm"],
];

function planDecember(rows, catalog, batch = corrections) {
  if (!catalog?.length) throw Error("Volvo catalogue unavailable");
  const changes = [];
  for (const [door, old, vin, site] of batch) {
    const matches = rows.filter(r => key(r.serialNumber) === key(old) || key(r.serialNumber) === vin);
    const before = matches[0];
    if (matches.length !== 1 || !new RegExp("^" + door + "(?:\\D|$)").test(before.equipment) ||
        equipmentSite(before)?.id !== site || equipmentOem(before) !== "Volvo" ||
        before.id !== normalizeEquipment(before).id || catalog.some(v => key(v.VIN || v.vin) === key(old))) {
      throw Error("Conflicting Equipment Master mapping for " + door);
    }
    if (batch === remainingCorrections) {
      const vehicle = catalog.find(v => key(v.VIN || v.vin) === vin);
      if (key(vehicle?.CustomerVehicleName || vehicle?.customerVehicleName) !== door ||
          rows.filter(r => key(r.serialNumber).includes(vin.slice(-5))).length !== 1) {
        throw Error("Ambiguous Volvo catalogue match for " + door);
      }
    }
    if (before.serialNumber === vin) continue;
    if (before.serialNumber !== old) throw Error("Unexpected serial number for " + door);
    const after = { ...before, serialNumber: vin };
    after.id = normalizeEquipment(after).id;
    changes.push({ before, after });
  }
  const next = rows.map(row => changes.find(change => change.before === row)?.after || row);
  const roster = volvoRoster(catalog, next);
  const required = batch.map(c => c[2]);
  if (batch === corrections) required.push(...additionalSasti.keys());
  for (const vin of required) {
    const matches = roster.filter(v => v.vin === vin);
    if (catalog.filter(v => key(v.VIN || v.vin) === vin).length !== 1 || matches.length !== 1 ||
        (additionalSasti.has(vin) && matches[0].importedVehicleMaster.siteId !== "site-wcl-sasti-ocm")) {
      throw Error("Volvo subscription or catalogue mismatch");
    }
  }
  const sastiCount = roster.filter(v => v.importedVehicleMaster.siteId === "site-wcl-sasti-ocm").length;
  return { changes, roster, sastiCount };
}
module.exports = { corrections, remainingCorrections, planDecember };
