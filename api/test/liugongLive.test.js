const test=require("node:test");
const assert=require("node:assert/strict");
const {normalize,summarize,windows,report}=require("../src/lib/liugong/live");
const {fleet}=require("../src/lib/liugong/service");
const serial=fleet[0].serialNumber;
const date="2026-12-17";
const ranges=windows(date,date,"C");
const start=ranges[0][0];
function point(min,engine,fuel,km,speed=0) {
  const t=start+min*60000;
  return {serial,engine:[t,engine],fuel:[t,fuel],km:[t,km],rpm:[t,750],speed:[t,speed]};
}
test("night shift and custom windows use IST and validate dates",()=>{
  assert.equal(new Date(start).toISOString(),"2026-12-17T15:30:00.000Z");
  assert.deepEqual(windows(date,"2026-12-18","custom","21:00","05:00"),ranges);
  assert.equal(windows(date,date,"All").length,3);
  assert.throws(()=>windows(date,"2027-02-01","A"));
  assert.throws(()=>windows(date,date,"custom","12:00","10:00"));
});
test("only recent authorized measurements are persisted, no location or sentinel values",()=>{
  const datetime=new Date(start).toISOString();
  const row={EquipmentHeader:{PIN:serial},Location:{},FuelConsumed:{datetime,FuelConsumed:0},
    CumulativeHours:{datetime,Hour:123}, Speed:{datetime,Speed:-1}};
  assert.deepEqual(normalize([row,{...row,EquipmentHeader:{PIN:"unknown"}}],start),
    [{serial,engine:[start,123],fuel:[start,0]}]);
  assert.deepEqual(normalize([row],start+16*60000),[]);
});
test("intervals exclude previous shifts, remove duplicates and handle resets per metric",()=>{
  const a=point(0,33,300,500), b=point(5,33.05,302,501,5), c=point(10,33.15,304,502);
  const row=summarize(serial,[point(-1,0,0,0),c,b,a,a],ranges);
  assert.equal(row.engineHours,0.15);
  assert.equal(row.fuelLitres,4);
  assert.equal(row.efficiency,0.5);
  assert.equal(row.idleSource,"Estimated");
  assert.equal(row.idleHours,0.083);
  assert.equal(summarize(serial,[a,a],ranges).fuelLitres,null);
  assert.equal(summarize(serial,[a,point(5,34,2,501),c],ranges).fuelLitres,null);
  assert.equal(summarize(serial,[a,point(90,34,305,503)],ranges).idleHours,null);
});
test("saved shift readings return all configured machines and separate A/B/C",async()=>{
  const rows=[point(0,1,20,1),point(5,1.05,21,2)];
  const data=await report(windows(date,date,"All"),fleet,{readLive:async()=>[{rows}]},start+600000);
  assert.equal(data.rows.length,28);
  assert.equal(data.rows[1].fuelLitres,null);
  assert.deepEqual(data.byShift.map(g=>g.rows[0].fuelLitres),[null,null,1]);
});
