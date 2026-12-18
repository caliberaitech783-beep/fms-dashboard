const db = require("../src/lib/oem/background");
const { setTimeout: wait } = require("node:timers/promises");
const { key,volvoRoster } = require("../src/lib/vehicles/equipmentRoster");
const { storedReport } = require("../src/lib/scania/storedReport");

async function checkMachines(store,fleet) {
  const now = Date.now();
  const original = Date.parse("2026-12-18T05:00:10.850Z");
  const [prior,current,health] = await Promise.all([
    store.readLive(original-300000,original),store.readLive(now-86400000,now),store.loadSnapshot("live-health")
  ]);
  const sample = prior.find(row=>Math.floor(Date.parse(row.at)/300000)===Math.floor(original/300000));
  const latest = current.at(-1);
  const missing = batch=>batch ? fleet.filter(m=>!batch.rows.some(r=>r.serial===m.serialNumber)) : [];
  const gaps = new Set([...missing(sample),...missing(latest)]);
  const detail = [...gaps].map(m=>{
    const status = health?.payload.find(row=>row.serial===m.serialNumber);
    const seen = current.filter(batch=>batch.rows.some(row=>row.serial===m.serialNumber));
    return {door:m.doorNumber,reason:status?.reason,sourceTime:status?.last,
      lastSample:seen.at(-1)?.at,samples:seen.length};
  });
  console.log(JSON.stringify({machineCheck:latest?.at,original:sample?.at,
    originalMissing:missing(sample).map(m=>m.doorNumber),missingNow:missing(latest).map(m=>m.doorNumber),detail}));
}

async function verify(store,fleet,equipment,settings) {
  for(const {name,value} of settings) if(name.startsWith("VOLVO_")) process.env[name]=value;
  const current = Math.floor(Date.now()/db.HOUR)*db.HOUR;
  const day = new Date(current+19800000-86400000).toISOString().slice(0,10);
  const input = {site:"Sasti OCM",shift:"A",exactPeriod:true,
    startTime:day+"T05:00:00+05:30",stopTime:day+"T13:00:00+05:30"};
  const hours = new Set([...db.hours(current-24*db.HOUR,current),
    ...db.hours(Date.parse(input.startTime),Date.parse(input.stopTime))]);
  const start = Date.now();
  let catalog, total=0, empty=0;
  while (Date.now()-start<320000) {
    if (!catalog) {
      catalog = await db.read("volvo-catalog");
      if (!catalog || Date.now()-Date.parse(catalog.savedAt)>21600000) {
        try {
          await require("../src/lib/volvo/catalog").refresh();
          catalog = await db.read("volvo-catalog");
        } catch(error) { console.warn("Catalogue retry",Number(error.statusCode)||0);catalog=null; }
      }
      if (catalog) {
        const roster=volvoRoster(catalog.value,equipment).filter(v=>v.importedVehicleMaster.siteId==="site-wcl-sasti-ocm");
        console.log(JSON.stringify({catalogVerified:catalog.savedAt,vehicles:new Set(catalog.value.map(v=>key(v.vin||v.VIN||v.Vin))).size,
          sasti:roster.length,matched:roster.filter(v=>v.oemCatalogAvailable).length,unmatched:roster.filter(v=>!v.oemCatalogAvailable).map(v=>v.CustomerVehicleName)}));
      }
    }
    const pending = [...hours];
    for(let i=0;i<pending.length;i+=4) await Promise.all(pending.slice(i,i+4).map(async hour=>{
      const saved = await db.read("scania-"+hour);
      if (saved?.value.completePages && saved.value.end>=hour+db.HOUR) {
        total+=saved.value.records.length;
        if (!saved.value.records.length) empty++;
        hours.delete(hour);
      } else await db.enqueue("Scania",hour).catch(()=>{});
    }));
    console.log(JSON.stringify({hoursPending:hours.size,total,empty}));
    if (!hours.size && catalog && (await store.loadSnapshot("live-health"))) break;
    await wait(20000);
  }
  await checkMachines(store,fleet);
  const table = await require("../src/lib/vehicles/equipmentMasterStore").getTable();
  let pendingJobs=0;
  for await (const job of table.listEntities({queryOptions:{filter:"PartitionKey eq 'PENDING-Scania'"}})) if (Number(job.args)<current) pendingJobs++;
  console.log(JSON.stringify({pendingJobs}));
  const report=await storedReport(input);
  console.log(JSON.stringify({historyVerified:!hours.size,queued:report.processing||false,
    sastiMeasured:report.rows?.filter(r=>r.distanceDrivenKm!=null).length,over15:report.rows?.filter(r=>r.distanceDrivenKm>15).length}));
}
module.exports={verify};
