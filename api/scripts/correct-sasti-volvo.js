const { getTable,listEquipment } = require("../src/lib/vehicles/equipmentMasterStore");
const { plan,corrections,site } = require("../src/lib/vehicles/sastiVolvoCorrection");
const { key } = require("../src/lib/vehicles/equipmentRoster");
const { requestReport } = require("../src/lib/volvo/volvoReportJobs");
const { setTimeout: wait } = require("node:timers/promises");

async function lookup(table,rowKey) {
  try { return await table.getEntity("EQUIPMENT",rowKey); }
  catch(error) { if (error.statusCode!==404) throw error; }
}
async function applyChanges(table,marker,changes) {
  const audit = {partitionKey:"EQUIPMENT",updatedBy:marker,updatedAt:new Date().toISOString()};
  const actions = [];
  for (const {before,after} of changes) {
    const prior = await lookup(table,before.id);
    const target = await lookup(table,after.id);
    if (prior && (prior.deleted || JSON.stringify(JSON.parse(prior.recordJson))!==JSON.stringify(before)))
      throw Error("Master changed during reconciliation");
    if (target && !target.deleted) throw Error("VIN already assigned");
    const old = {...audit,rowKey:before.id,deleted:true,replacedBy:after.id,recordJson:JSON.stringify(before)};
    const next = {...audit,rowKey:after.id,deleted:false,recordJson:JSON.stringify(after)};
    actions.push(prior ? ["update",old,"Merge",{etag:prior.etag}] : ["create",old]);
    actions.push(target ? ["update",next,"Replace",{etag:target.etag}] : ["create",next]);
  }
  // Use a non-record tombstone as an atomic one-time migration marker.
  actions.push(["create",{...audit,rowKey:marker,deleted:true,corrected:changes.length}]);
  await table.submitTransaction(actions);
}
async function migrate() {
  const table = await getTable();
  const marker = "sasti-volvo-20261218";
  const applied = await lookup(table,marker);
  if (applied?.verified) {
    if (applied.snapshotsVerified || Date.now()>Date.parse("2026-12-30T00:00:00Z")) return;
    const date = "2026-12-18";
    const master = await listEquipment();
    const client = require("../src/lib/volvo/volvoRfmsClient").createVolvoClientFromEnv();
    const vehicles = require("../src/lib/vehicles/equipmentRoster").importedRoster(master,"Volvo")
      .filter(v=>v.siteId===site && ["V952","V957"].includes(key(v.vehicleNumber)));
    console.log(JSON.stringify({sastiCheck:client.mode||"rfms",originMatches:new URL(client.statusesUrl||client.vehicleStatusUrl||client.baseUrl).origin==="https://api.volvotrucks.com",
      machines:vehicles.map(v=>[v.vehicleNumber,key(v.vin).endsWith(key(v.vehicleNumber)==="V952"?"8902696":"8902867")])}));
    const query = new URLSearchParams({date,shift:"A",site,startTime:date+"T05:00:00+05:30",stopTime:date+"T10:00:00+05:30"});
    for (let i=0;i<28;i++) {
      const {report} = await requestReport(query);
      if (!report.processing) {
        const targets = report.rows.filter(r=>["V952","V957"].includes(key(r.Vehicles)));
        console.log(JSON.stringify({sastiRows:report.rows.length,measured:report.rows.filter(r=>r["Driving (km)"]!=null).length,
          targets:targets.map(r=>[r.Vehicles,r["Driving (km)"]!=null]),single:report.notice.includes("only one snapshot"),partial:report.notice.includes("partial totals"),retry:report.snapshotRetry,period:report.period.start}));
        if (report.rows.length!==19 || targets.length!==2 || report.snapshotRetry ||
            targets.find(r=>key(r.Vehicles)==="V952")?.["Driving (km)"]==null)
          throw Error("Sasti report snapshot verification failed");
        await table.updateEntity({partitionKey:"EQUIPMENT",rowKey:marker,snapshotsVerified:true},"Merge");
        return;
      }
      await wait(10000);
    }
    throw Error("Timed out awaiting Sasti snapshots");
  }
  await require("../src/lib/volvo/catalog").refresh();
  const {value:catalog} = await require("../src/lib/oem/background").read("volvo-catalog");
  const rows = await listEquipment();
  const {changes} = plan(rows,catalog);
  if (applied && changes.length) throw Error("Unexpected change after VIN correction");
  if (!applied) await applyChanges(table,marker,changes);
  const saved = await listEquipment();
  const check = plan(saved,catalog);
  if (check.changes.length || saved.length!==rows.length) throw Error("Master read-back failed");
  console.log(JSON.stringify({sastiCorrection:changes.length,matched:check.roster.length,masterCount:saved.length}));
  const today = new Date(Date.now()+19800000).toISOString().slice(0,10);
  const date = Date.now()>=Date.parse(today+"T10:00:00+05:30") ? today :
    new Date(Date.now()+19800000-86400000).toISOString().slice(0,10);
  const query = new URLSearchParams({date,shift:"A",site,startTime:date+"T05:00:00+05:30",stopTime:date+"T10:00:00+05:30"});
  for(let i=0;i<28;i++) {
    const {report} = await requestReport(query);
    if (!report.processing) {
      const doors = new Map(report.rows.map(r=>[key(r.Vehicles),r]));
      if (report.rows.length!==19 || check.roster.some(v=>!doors.has(key(v.CustomerVehicleName))))
        throw Error("Sasti report does not contain all 19 trucks");
      console.log(JSON.stringify({sastiRows:report.rows.length,date,measured:report.rows.filter(r=>r["Driving (km)"]!=null).length,
        corrected:corrections.map(([door])=>[door,doors.get(door)["Driving (km)"]])}));
      await table.updateEntity({partitionKey:"EQUIPMENT",rowKey:marker,verified:true},"Merge");
      return;
    }
    await wait(10000);
  }
  throw Error("Timed out awaiting saved Sasti report");
}
async function reconcileDecemberFleet() {
  const {corrections, remainingCorrections} = require('../src/lib/vehicles/volvoDecemberCorrections');
  await reconcileBatch('volvo-fleet-20261224', corrections);
  await reconcileBatch('volvo-vins-20261224-16', remainingCorrections);
}
async function reconcileBatch(marker, batch) {
  const table = await getTable();
  const applied = await lookup(table,marker);
  if (applied?.verified) return;
  await require('../src/lib/volvo/catalog').refresh();
  const {planDecember} = require('../src/lib/vehicles/volvoDecemberCorrections');
  const catalog = (await require('../src/lib/oem/background').read('volvo-catalog'))?.value;
  const rows = await listEquipment();
  const {changes} = planDecember(rows,catalog,batch);
  if (!applied) await applyChanges(table,marker,changes);
  const saved = await listEquipment();
  const check = planDecember(saved,catalog,batch);
  if (check.changes.length || saved.length!==rows.length) throw Error('Master read-back failed');
  await table.updateEntity({partitionKey:'EQUIPMENT',rowKey:marker,verified:true},'Merge');
  console.log(JSON.stringify({volvoCorrections:changes.length,masterCount:saved.length,
    volvoCount:check.roster.length,sastiCount:check.sastiCount}));
}
module.exports={migrate,reconcileDecemberFleet};
