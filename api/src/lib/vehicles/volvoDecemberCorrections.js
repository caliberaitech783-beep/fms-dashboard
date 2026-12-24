const { key, equipmentSite, equipmentOem, volvoRoster, additionalSasti } = require("./equipmentRoster");
const { normalizeEquipment } = require("./equipmentMaster");

const corrections = [
  ["V693", "YV2XG3OG6T8998983B29", "YV2XG30G6T8998983", "site-wcl-gauri-pauni"],
  ["V345", "YV2XBZOG8R8988109*B27*", "YV2XBZ0G8R8988109", "site-ncl-jayant-1"],
];

function planDecember(rows, catalog) {
  if (!catalog?.length) throw Error("Volvo catalogue unavailable");
  const changes = [];
  for (const [door, old, vin, site] of corrections) {
    const matches = rows.filter(r => key(r.serialNumber) === key(old) || key(r.serialNumber) === vin);
    const before = matches[0];
    if (matches.length !== 1 || !new RegExp("^" + door + "(?:\\D|$)").test(before.equipment) ||
        equipmentSite(before)?.id !== site || equipmentOem(before) !== "Volvo" ||
        before.id !== normalizeEquipment(before).id || catalog.some(v => key(v.VIN || v.vin) === key(old))) {
      throw Error("Conflicting Equipment Master mapping for " + door);
    }
    if (before.serialNumber === vin) continue;
    if (before.serialNumber !== old) throw Error("Unexpected serial number for " + door);
    const after = { ...before, serialNumber: vin };
    after.id = normalizeEquipment(after).id;
    changes.push({ before, after });
  }
  const next = rows.map(row => changes.find(change => change.before === row)?.after || row);
  const roster = volvoRoster(catalog, next);
  for (const vin of [...corrections.map(c => c[2]), ...additionalSasti.keys()]) {
    const matches = roster.filter(v => v.vin === vin);
    if (catalog.filter(v => key(v.VIN || v.vin) === vin).length !== 1 || matches.length !== 1 ||
        (additionalSasti.has(vin) && matches[0].importedVehicleMaster.siteId !== "site-wcl-sasti-ocm")) {
      throw Error("Volvo subscription or catalogue mismatch");
    }
  }
  const sastiCount = roster.filter(v => v.importedVehicleMaster.siteId === "site-wcl-sasti-ocm").length;
  return { changes, roster, sastiCount };
}
module.exports = { corrections, planDecember };
