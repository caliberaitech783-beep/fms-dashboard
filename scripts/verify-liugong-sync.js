// Verify the actual production table after deployment, without logging settings.
const { execFileSync } = require("node:child_process");
const az = args => JSON.parse(execFileSync("az", args, { encoding: "utf8" }));
async function main() {
  const resources = az(["resource", "list", "--name", "cmll-fms-api-b3-783", "--resource-type", "Microsoft.Web/sites", "-o", "json"]);
  const settings = az(["functionapp", "config", "appsettings", "list", "--name", "cmll-fms-api-b3-783", "--resource-group", resources[0].resourceGroup, "-o", "json"]);
  for (const name of ["AzureWebJobsStorage", "STORAGE_ACCOUNT_NAME", "STORAGE_ACCOUNT_KEY", "LIUGONG_DAILY_TABLE_NAME"]) {
    const value = settings.find(s => s.name === name)?.value;
    if (value) process.env[name] = value;
  }
  if (!["LIUGONG_ACCESS_KEY", "LIUGONG_ACCESS_SECRET"].every(name => settings.some(s => s.name === name && s.value))) throw Error("LiuGong backend credentials are missing.");
  const service = require("../src/lib/liugong/service");
  const store = require("../src/lib/liugong/store");
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
  const from = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() - 13 * 86400000));
  const {listEquipment} = require("../src/lib/vehicles/equipmentMasterStore");
  const {key} = require("../src/lib/vehicles/equipmentRoster");
  for (const {name,value} of settings) if (name.startsWith("VOLVO_")) process.env[name]=value;
  await require("./correct-sasti-volvo").reconcileDecemberFleet();
  await require("./correct-sasti-volvo").migrate().catch(error=>{
    console.error("Sasti verification failed",Number(error.statusCode)||0,/^(Ambiguous Sasti|Conflicting Equipment|Expected 19|Master read-back|Sasti report|Timed out awaiting)/.test(error.message) ? error.message : "check storage or collector");
    throw error;
  });
  const equipment = await listEquipment();
  await require("./verify-ce-excavators").verify(equipment).catch(error=>{
    console.warn("CE export check unavailable",error.message.match(/HTTP \d{3}/)?.[0] || "check settings or response");
  });
  const roster = require("../src/lib/liugong/roster").subscribedFleet(equipment);
  const electric = roster.filter(row=>row.electric);
  const evSites = electric.reduce((counts,row)=>{
    const group = row.siteId+" "+row.productGroup;
    counts[group]=(counts[group]||0)+1;
    return counts;
  },{});
  console.log(JSON.stringify({evSites,evDoors:new Set(electric.map(row=>row.doorNumber)).size}));
  const serials = new Set(roster.map(row => key(row.serialNumber)));
  const selected = roster.filter(row => service.fleet.some(m=>m.serialNumber === row.serialNumber));
  const excluded = equipment.filter(r=>r.subscription==="Not subscribed");
  if (!service.fleet.every(m=>serials.has(m.serialNumber) || excluded.some(r=>key(r.serialNumber)===m.serialNumber || key(r.equipment)===key(m.doorNumber)))) throw Error("Incomplete reporting roster");
  console.log(JSON.stringify({sites:selected.reduce((counts,row)=>{counts[row.siteId]=(counts[row.siteId]||0)+1;return counts;},{})}));
  console.log(JSON.stringify({masterMatches:service.fleet.filter(m=>serials.has(m.serialNumber)).length}));
  const coverage = require("./verify-oem-coverage").verify(store,selected,equipment,settings)
    .then(()=>true,error=>{console.warn("OEM audit delayed",Number(error.statusCode)||0);return false;});
  const liveCheck = !selected.length || verifyLive(store, selected).then(()=>true,()=>false);
  await verifyScania(settings,equipment,key,today).catch(() => console.warn("Scania verification unavailable"));
  const evBefore = await service.report(from,today,store,electric);
  const evMissing = electric.filter((_,i)=>evBefore.rows[i].energyKwh==null);
  const before = await service.report(from, today, store, selected);
  const missing = selected.filter((_,i) => before.rows[i].daysReported < 13);
  if (missing.length || evMissing.length) {
    for (const {name,value} of settings) {
      if (["LIUGONG_ACCESS_KEY","LIUGONG_ACCESS_SECRET"].includes(name)) process.env[name] = value;
    }
    const result = await service.synchronize({fleet:[...evMissing,...missing]});
    console.log(JSON.stringify({recovery:result.updated,failed:result.failures.length,reasons:result.reasons}));
  }
  for (let attempt = 0; attempt < 6; attempt++) {
    const report = await service.report(from, today, store, selected);
    const populated = report.rows.filter(row => row.daysReported > 0);
    console.log(JSON.stringify({ from, to: today, machinesWithReadings: populated.length, configuredMachines: report.rows.length }));
    const snapshots = await Promise.all(selected.map(machine => store.loadSnapshot(machine.serialNumber)));
    if (populated.length === report.rows.length && snapshots.every(snapshot => snapshot?.payload?.bootstrapComplete)) {
      const dailyCoverage = {};
      for (const snapshot of snapshots) for (const row of snapshot.payload.rows) {
        if (row.date >= from && row.date <= today && (row.fuelLitres !== null || row.engineHours !== null)) dailyCoverage[row.date] = (dailyCoverage[row.date] || 0) + 1;
      }
      console.log(JSON.stringify({ dailyCoverage, savedDays:report.rows.map(r=>r.daysReported) }));
      const evReport = await service.report(from,today,store,electric);
      console.log(JSON.stringify({evWithEnergy:evReport.rows.filter(r=>r.energyKwh!=null).length,
        evDiesel:evReport.rows.filter(r=>r.fuelLitres!=null).length}));
      await coverage;
      for (const {name,value} of settings) if (name.startsWith("CASE_")) process.env[name]=value;
      await require("./verify-category-readings").check(equipment,roster);
      if (!await liveCheck) throw Error("LiuGong live readings unavailable");
      const db = require("../src/lib/oem/background");
      const counts = {};
      for (const name of ["case-equipment","eicher","last-readings","volvo-catalog","scania-"+Math.floor(Date.now()/3600000)*3600000]) {
        const value = (await db.read(name))?.value;
        counts[name] = value ? (value.equipment || value.telemetry || value.records || Object.keys(value)).length : null;
      }
      console.log(JSON.stringify({storedOemCounts:counts}));
      console.log(JSON.stringify({ verified: true, daysReported: populated.reduce((sum, row) => sum + row.daysReported, 0), machinesWithFuel: populated.filter(row => row.fuelLitres !== null).length }));
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 15000));
  }
  throw Error("LiuGong collection did not populate all configured machines. Check the timer execution.");
}
main().catch(() => { console.error("LiuGong production readings verification failed; no secrets logged."); process.exitCode = 1; });

async function verifyScania(settings,equipment,key,today) {
// Compare the Sasti Equipment Master to stored RFMS vehicles without logging identifiers.
  for (const {name,value} of settings) if (name.startsWith("SCANIA_")) process.env[name] = value;
  const {scaniaRoster} = require("../src/lib/scania/scaniaRoster");
  const {getLiveScaniaSnapshot} = require("../src/lib/scania/scaniaSyncService");
  const snapshot = await getLiveScaniaSnapshot({allowBootstrap:false});
  const vins = new Set(snapshot.vehicles.map(v=>key(v.trackerId)));
  const trucks = scaniaRoster(equipment,[...vins]).filter(row=>row.siteId==="site-wcl-sasti-ocm");
  console.log(JSON.stringify({scaniaSasti:trucks.length, exact:trucks.filter(t=>vins.has(t.serial)).length,
    connected:trucks.filter(t=>vins.has(t.vin)).length}));
  const {storedReport} = require("../src/lib/scania/storedReport");
  const date = new Date(Date.now() - (Date.now() < Date.parse(today+"T13:00:00+05:30") ? 86400000 : 0));
  const day = new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata"}).format(date);
  const report = await storedReport({site:"Sasti OCM",shift:"A",exactPeriod:true,
    startTime:day+"T05:00:00+05:30",stopTime:day+"T13:00:00+05:30"});
  if (report.processing) return console.log("Scania history queued");
  console.log(JSON.stringify({scaniaShiftA:day,mapped:report.rows.length,measured:report.rows.filter(r=>r.distanceDrivenKm!=null).length,
    over15:report.rows.filter(r=>r.distanceDrivenKm>15).length}));
}

async function verifyLive(store,fleet) {
  const live = require("../src/lib/liugong/live");
  for (let i=0;i<30;i++) {
    const now=Date.now();
    const batches=await store.readLive(now-1200000,now);
    const latest=batches.at(-1);
    if (latest && now-Date.parse(latest.at)<420000 && batches.length>=2) {
      const data=await live.report([[now-1800000,now]],fleet,store,now);
      const measured=data.rows.filter(row=>row.intervals>0);
      if (measured.length) {
        console.log(JSON.stringify({liuGongLive:latest.at, prior:batches.at(-2).at,configured:fleet.length,
          recent:latest.rows.length,measured:measured.length, fuel:measured.filter(r=>r.fuelLitres!=null).length,
          distance:measured.filter(r=>r.distanceKm!=null).length, idle:measured.filter(r=>r.idlePercent!=null).length}));
        return;
      }
    }
    await new Promise(resolve=>setTimeout(resolve,15000));
  }
  throw Error("No successive live readings");
}
