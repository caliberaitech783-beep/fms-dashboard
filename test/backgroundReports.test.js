const test = require("node:test");
const assert = require("node:assert/strict");
const { history,HOUR } = require("../src/lib/oem/background");
const { annotate } = require("../src/lib/vehicles/connection");
const { summarize } = require("../src/lib/scania/storedReport");
const { reportingEquipment } = require("../src/lib/liugong/roster");
const { normalizeEquipment } = require("../src/lib/vehicles/equipmentMaster");
const { selectEquipment } = require("../src/lib/vehicles/equipmentRoster");
test("Volvo catalogue keeps its original timestamp on failure and verifies a successful refresh",async()=>{
  const {refresh}=require("../src/lib/volvo/catalog");
  let snapshot={value:[{vin:"OLD"}],savedAt:"2025-01-01T00:00:00Z"};
  const storage={read:async()=>snapshot,save:async(_,value)=>{snapshot={value,savedAt:new Date().toISOString()};}};
  await assert.rejects(refresh(storage,()=>({fetchAllVehicles:async()=>[]})));
  assert.equal(snapshot.savedAt,"2025-01-01T00:00:00Z");
  const result=await refresh(storage,()=>({fetchAllVehicles:async()=>[{VIN:"NEW"}]}));
  assert.equal(result.updated,true);
  assert.equal((await refresh(storage,()=>{throw Error("unexpected request");})).updated,false);
});
test("Scania retries page-limited periods in smaller windows",async()=>{
  const {fetchWindow}=require("../src/lib/oem/background");
  const result=await fetchWindow({getVehicleStatuses:async query=>{
    const start=Date.parse(query.startTime);
    if (Date.parse(query.stopTime)-start>HOUR/2) throw Object.assign(Error(),{kind:"page_limit"});
    return {records:[start]};
  }},0,HOUR);
  assert.deepEqual(result,[0,HOUR/2]);
});
test("LiuGong separates absent, stale and current readings",()=>{
  const {diagnostics}=require("../src/lib/liugong/live");
  const data=["a","b"].map((pin,i)=>({EquipmentHeader:{pin},EngineSpeed:{dateTime:new Date(HOUR+i*HOUR).toISOString(),EngineSpeed:0}}));
  assert.deepEqual(diagnostics(data,["A","B","C"].map(serialNumber=>({serialNumber})),2*HOUR).map(r=>r.reason),["stale","recent","absent"]);
});
test("Excel import preserves punctuation and door number formatting",async()=>{
  const book = new (require("exceljs").Workbook)();
  book.addWorksheet("Equipment").addRow(["HP-01","ABC","Sasti, OC"]);
  const bytes = await book.xlsx.writeBuffer();
  const {workbookCsv} = require("../src/lib/vehicles/equipmentWorkbook");
  assert.equal(await workbookCsv(bytes.toString("base64")),'"HP-01","ABC","Sasti, OC"');
  await assert.rejects(workbookCsv("invalid"));
});

test("report reads saved hours and queues only gaps, never the next shift",async()=>{
  const jobs=[];
  const result=await history(0,2*HOUR,{
    read:async key=>key==="scania-0"?{value:{completePages:true,end:HOUR,records:[1]}}:null,
    enqueue:async (...args)=>jobs.push(args)
  });
  assert.equal(result.processing,true);
  assert.deepEqual(jobs,[["Scania",HOUR]]);
  assert.deepEqual(result.records,[1]);
  const complete=await history(0,HOUR,{read:async()=>({value:{completePages:true,end:HOUR,records:[1]}})});
  assert.equal(complete.processing,false);
  await assert.rejects(history(0,32*24*HOUR),/31 days/);
});
test("subscription is independent of reading age and survives LiuGong resolution",()=>{
  const vehicle = normalizeEquipment({equipment:"HP-01",serialNumber:"LGIDW105VRN8D0073",subscription:"Not subscribed"});
  const master=annotate([vehicle,{serialNumber:"YS212"},{serialNumber:"YV2"}],{YS212:1,YV2:HOUR},HOUR);
  assert.deepEqual(master.map(r=>r.connection),["No readings","Stale","Connected"]);
  assert.equal(master[0].subscription,"Not subscribed");
  assert.equal(selectEquipment(master,"Scania").length,1);
  assert.equal(reportingEquipment(master).some(r=>r.serialNumber===vehicle.serialNumber),false);
  assert.throws(()=>normalizeEquipment({...vehicle,subscription:"bad"}),/Invalid subscription/);
});
test("Scania totals use only paired readings for efficiency and idle percentage",()=>{
  const result=summarize({meta:{},period:{},rows:[
    {lastUpdatedAt:"t",engineRunningTime:"2:00",idlingTime:"0:30",distanceDrivenKm:20,fuelConsumedLitres:40},
    {lastUpdatedAt:"t",engineRunningTime:"1:00",fuelConsumedLitres:10},{}
  ]}).rows[0];
  assert.equal(result.vehicles,2);
  assert.equal(result.fuelConsumedLitres,50);
  assert.equal(result.efficiencyKmPerLitre,0.5);
  assert.equal(result.idlePercentage,25);
});

test("device list gaps stay visible without converting daily totals to live readings",()=>{
  const {withMachineHealth}=require("../src/lib/vehicles/connection");
  const row = {id:"h",serialNumber:"LGIDW105JTN2D0237",equipment:"HP-30",connection:"No readings"};
  const health = {fetchedAt:new Date().toISOString(),payload:[{serial:row.serialNumber,reason:"not listed"}]};
  assert.equal(withMachineHealth([row],health)[0].connection,"Missing from OEM list");
  assert.equal(withMachineHealth([row],health,Date.now()+HOUR)[0].connection,"No readings");
});
