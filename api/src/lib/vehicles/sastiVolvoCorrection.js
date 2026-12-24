const { additionalSasti, key, equipmentSite, equipmentOem, volvoRoster } = require("./equipmentRoster");
const { normalizeEquipment } = require("./equipmentMaster");
const site = "site-wcl-sasti-ocm";
// Confirmed in the Sasti Volvo subscription export and fleet reconciliation.
const corrections = [
  ["V945","YV2XG30G0T8902701","YV2XG30G7T8902701"],
  ["V946","YV2XG30G0T8902702","YV2XG30G9T8902702"],
  ["V948","YV2XG30G0T8902704","YV2XG30G2T8902704"],
];
function guardImport(row) {
  const december = require('./volvoDecemberCorrections');
  const match = [...corrections,...december.corrections,...december.remainingCorrections].find(([,old])=>key(row.serialNumber)===key(old));
  if (match) throw Object.assign(Error("Outdated VIN for "+match[0]+". Use "+match[2]+" from the Volvo catalogue."),{statusCode:400});
}
function plan(rows,catalog) {
  const vins = catalog.map(v=>key(v.vin || v.VIN || v.Vin));
  const changes = [];
  for (const [door,old,vin] of corrections) {
    const matches = rows.filter(row=>key(row.equipment)===door && equipmentSite(row)?.id===site && equipmentOem(row)==="Volvo");
    if (matches.length!==1 || vins.includes(old) || vins.filter(value=>value===vin).length!==1)
      throw Error("Ambiguous Sasti mapping for "+door);
    const before = matches[0];
    if (before.serialNumber===vin) continue;
    if (before.serialNumber!==old || rows.some(row=>key(row.serialNumber)===vin))
      throw Error("Conflicting Equipment Master VIN for "+door);
    const after = {...before,serialNumber:vin,id:normalizeEquipment({...before,serialNumber:vin}).id};
    changes.push({before,after});
  }
  const next = rows.map(row=>changes.find(change=>change.before===row)?.after || row);
  const roster = volvoRoster(catalog,next).filter(v=>v.importedVehicleMaster.siteId===site && !additionalSasti.has(v.vin));
  if (roster.length!==19 || new Set(roster.map(v=>v.vin)).size!==19 ||
      new Set(roster.map(v=>key(v.CustomerVehicleName))).size!==19 || roster.some(v=>!v.oemCatalogAvailable))
    throw Error("Expected 19 distinct Sasti Volvo catalogue matches");
  return {changes,roster};
}
module.exports = { plan,guardImport,corrections,site };
