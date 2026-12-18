const db = require("../oem/background");
const {key} = require("./equipmentRoster");
const {scaniaRoster} = require("../scania/scaniaRoster");

function annotate(rows, readings, now=Date.now()) {
  return rows.map(row=>{
    const time = readings[key(row.serialNumber)];
    const valid = Number.isFinite(time) && time>0 && time<=now;
    return {...row,subscription:row.subscription || "Auto",
      connection:!valid ? "No readings" : now-time <= 1800000 ? "Connected" : "Stale",
      lastReading:valid ? new Date(time).toISOString() : null};
  });
}
async function collectConnections(rows) {
  const times = new Map(Object.entries((await db.read("last-readings"))?.value || {}));
  function add(serial, value) {
    const time = typeof value === "number" ? value : Date.parse(value);
    if (key(serial) && time <= Date.now() && time > (times.get(key(serial)) || 0)) times.set(key(serial),time);
  }
  await Promise.allSettled([
    require("../volvo/volvoSyncService").getLiveVolvoSnapshot({allowBootstrap:false}).then(snapshot=>{
      for (const v of snapshot.vehicles) add(v.vin,v.eventTime);
    }),
    db.read(require("../volvoCe/sync").key).then(saved=>{
      for (const row of saved?.value || []) for(const id of [row.pin,row.serial,row.chassis]) add(id,row.lastReading);
    }),
    require("../scania/scaniaSyncService").getLiveScaniaSnapshot({allowBootstrap:false}).then(snapshot=>{
      for(const t of snapshot.telemetry) if(t.rawMetrics.scaniaStatus || t.rawMetrics.scaniaPosition) add(t.trackerId,t.timestamp);
      for(const row of scaniaRoster(rows,snapshot.vehicles.map(v=>v.trackerId))) add(row.serial,times.get(row.vin));
    }),
    require("../liugong/store").readLive(Date.now()-3600000,Date.now()).then(batches=>{
      for(const batch of batches) for(const row of batch.rows) {
        for (const metric of Object.values(row)) if (Array.isArray(metric)) add(row.serial,metric[0]);
      }
      const serials = new Map(require("../liugong/roster").reportingEquipment(rows).map(r=>[r.id,r.serialNumber]));
      for(const row of rows) add(row.serialNumber,times.get(key(serials.get(row.id))));
    }),
    db.read("eicher").then(saved=>{
      for(const t of saved?.value.telemetry || []) add(t.trackerId,t.rawMetrics?.gpsTimestamp);
    }),
    db.read("case-equipment").then(saved=>{
      for(const row of saved?.value.equipment || []) add(row.vin,row.lastReading || row.lastReportedTime);
    })
  ]);
  await db.save("last-readings",Object.fromEntries(times));
}
module.exports = {annotate,collectConnections};
