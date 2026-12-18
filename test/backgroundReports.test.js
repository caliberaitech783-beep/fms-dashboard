const test = require("node:test");
const assert = require("node:assert/strict");
const { history,HOUR } = require("../src/lib/oem/background");
const { annotate } = require("../src/lib/vehicles/connection");
const { summarize } = require("../src/lib/scania/storedReport");
const { reportingEquipment } = require("../src/lib/liugong/roster");
const { normalizeEquipment } = require("../src/lib/vehicles/equipmentMaster");
const { selectEquipment } = require("../src/lib/vehicles/equipmentRoster");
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
    read:async key=>key==="scania-0"?{value:{end:HOUR,records:[1]}}:null,
    enqueue:async (...args)=>jobs.push(args)
  });
  assert.equal(result.processing,true);
  assert.deepEqual(jobs,[["Scania",HOUR]]);
  assert.deepEqual(result.records,[1]);
  const complete=await history(0,HOUR,{read:async()=>({value:{end:HOUR,records:[1]}})});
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
