const { importedRoster, key } = require("../vehicles/equipmentRoster");

// Indian Scania RFMS and registration VINs can encode different model/year
// characters. The Connected Fleet workbook identifies the chassis by 7 digits.
function chassis(vin) {
  return /^MYKG[A-Z0-9]{6}\d{7}$/.test(vin) ? vin.slice(-7) : null;
}

function uniqueChassis(vins) {
  const map = new Map();
  for (const vin of new Set(vins)) {
    const id = chassis(vin);
    if (id) map.set(id, map.has(id) ? null : vin);
  }
  return map;
}

function scaniaRoster(equipment, apiVins) {
  const connected = new Set(apiVins.map(key).filter(Boolean));
  const rows = importedRoster(equipment, "Scania", [...connected]);
  const api = uniqueChassis(connected);
  const master = uniqueChassis(rows.map(row => key(row.vin)));
  return rows.map(row => {
    const serial = key(row.vin);
    const id = chassis(serial);
    const alias = id && master.get(id) === serial && api.get(id);
    return { ...row, serial, vin: connected.has(serial) ? serial : alias || serial };
  });
}

function linkSnapshot(snapshot, equipment) {
  const rows = scaniaRoster(equipment, snapshot.vehicles.map(v => v.trackerId));
  const byVin = new Map(rows.map(row => [row.vin, row]));
  // Preserve the actual API identifier and vehicle ID for telemetry joins.
  return { ...snapshot, vehicles: snapshot.vehicles.map(vehicle => {
    const row = byVin.get(key(vehicle.trackerId));
    return row ? { ...vehicle, equipmentSerial: row.serial } : vehicle;
  }) };
}
module.exports = { scaniaRoster, linkSnapshot };
