const test = require("node:test");
const assert = require("node:assert/strict");
const {subscribedFleet} = require("../src/lib/liugong/roster");
const service = require("../src/lib/liugong/service");
const live = require("../src/lib/liugong/live");
const master = [
  {serialNumber:"LGILGP33ZTNBT1234",model:"LET600",equipment:"EV1",location:"Dhoptala OC (2nd)",category:"VEHICLE"},
  {serialNumber:"CLG856HEZTL123456",equipment:"PL1",location:"Gauri Pauni OC (2nd)",category:"EQUIPMENT"}
];
const ev = subscribedFleet(master).filter(v=>v.electric);
test("EVs follow subscribed Equipment Master doors, sites and categories",()=>{
  const vehicles=service.vehicles(ev);
  assert.deepEqual(vehicles.map(v=>[v.doorNumber,v.siteId,v.assetCategory,v.assetType]),[
    ["EV1","site-wcl-dhoptala-ocm","Truck","Tipper"],["PL1","site-wcl-gauri-pauni","HEMM","Loader"]]);
  assert.equal(subscribedFleet([{...master[0],subscription:"Not subscribed"}]).some(v=>v.electric),false);
});
test("EV daily consumption is separate from charging, cumulative values and diesel",async()=>{
  const date="2026-12-17";
  const day=service.normalizeDaily({static:{dateFormate:date,energyConsumes:120,cumulativeEnergyConsumption:1500,chargeTime:2,oilConsumes:0}},true);
  const {rows}=await service.report(date,date,{loadSnapshot:async()=>({payload:{rows:[day]}})},ev);
  assert.equal(rows[0].energyKwh,120);
  assert.equal(rows[0].chargeHours,2);
  assert.equal(rows[0].fuelLitres,null);
});
test("EV shifts use separate timestamped meters without treating charging state as battery percent",()=>{
  const t=Date.parse("2026-12-17T04:00Z");
  const points=[0,1].flatMap(i=>{
    const now=t+i*300000, dateTime=new Date(now).toISOString();
    return live.normalize([{EquipmentHeader:{PIN:ev[0].serialNumber},
      batteryPackSoc:{batteryPackSoc:3,dateTime},
      cumulativeChargeCapacity:{dateTime,units:"kwh",cumulativeChargeCapacity:20+i}}],
      now,ev);
  });
  const row=live.summarize(ev[0].serialNumber,points,[[t,t+300000]]);
  assert.equal(row.chargedKwh,1);
  assert.equal(row.energyKwh,null);
  assert.equal(row.batteryPercent,null);
});

test("LET600 shows charge events and status separately from energy used and battery percent",()=>{
 const t=Date.parse("2026-12-18T10:00Z");
 const samples=[0,1].flatMap(i=>{
   const now=t+i*300000, dateTime=new Date(now).toISOString();
   return live.normalize([{EquipmentHeader:{PIN:ev[0].serialNumber},
     batteryPackSoc:{dateTime,batteryPackSoc:1,description:"Parked Charging"},
     currentGear:{dateTime,description:"Neutral Gear"},
     cumulativeChargingTimes:{dateTime,cumulativeChargingTimes:String(30+i),units:"times"},
     capacityPerCharg:{dateTime,capacityPerCharg:10+i,units:"kwh"}
   }],now,ev);
 });
 const r=live.summarize(ev[0].serialNumber,samples,[[t,t+300000]]);
 assert.equal(r.chargingStatus,"Parked Charging");
 assert.equal(r.gear,"Neutral Gear");
 assert.equal(r.chargeCount,1);
 assert.equal(r.sessionKwh,11);
 assert.equal(r.batteryPercent,null);
 assert.equal(r.chargedKwh,null);
 assert.equal(r.energyKwh,null);
 const day=service.normalizeDaily({static:{dateFormate:"2026-12-18",charCapa:971,charTimes:2,energyConsumes:861}},true);
 assert.deepEqual([day.chargedKwh,day.chargeCount,day.energyKwh],[971,2,861]);
});

test("LET600 night shift uses consumption and productive meters independently of charging",async()=>{
 const ranges=live.windows("2026-12-17","2026-12-17","C");
 const t=ranges[0][0],serial=ev[0].serialNumber;
 const points=[-1,0,1,9].flatMap(i=>{
   const now=t+i*3600000,dateTime=new Date(now).toISOString();
   return live.normalize([{EquipmentHeader:{PIN:serial},
     BatteryCumulativeDisChargedenergy:{dateTime,units:"kWh",BatteryCumulativeDisChargedenergy:300+i*20},
     CumulativeHours:{dateTime,Hour:50+i},
     CumulativeOperatingHours:{dateTime,Hour:40+i*0.75},
     cumulativeChargeCapacity:{dateTime,units:"kwh",cumulativeChargeCapacity:100+i*10}
   }],now,ev);
 });
 const r=live.summarize(serial,points,ranges);
 assert.deepEqual([r.energyKwh,r.chargedKwh,r.workingHours,r.idleHours],[20,10,0.75,0.25]);
 const day={date:"2026-12-16",energyKwh:990,workingHours:10,idleHours:5};
 const data=await live.report(ranges,[ev[0]],{readLive:async()=>[{rows:points.slice(0,2)}],loadSnapshot:async()=>({payload:{rows:[day]}})},t+3600000);
 assert.deepEqual(data.rows[0].dailyReference,day);
 assert.equal(data.rows[0].energyKwh,null);
 assert.equal(data.rows[0].workingHours,null);
 points[2].energy[1]=1;
 assert.equal(live.summarize(serial,points,ranges).energyKwh,null);
});
test("LET600 idle and work deltas use aligned meter timestamps and reject impossible totals",()=>{
 const ranges=live.windows("2026-12-18","2026-12-18","A"),t=ranges[0][0];
 const rows=[0,1].map(i=>({work:[t+i*3600000,4+i*0.5],idle:[t+i*3600000,2+i*0.25]}));
 const r=live.summarize(ev[0].serialNumber,rows,ranges);
 assert.deepEqual([r.engineHours,r.workingHours,r.idleHours],[0.75,0.5,0.25]);
 rows[1].idle[1]=3;
 assert.equal(live.summarize(ev[0].serialNumber,rows,ranges).workingHours,null);
});

test("daily fallback differences use consecutive dates only and survive reset",async t=>{
 const original=process.env;
 process.env={...original,LIUGONG_ACCESS_KEY:"test",LIUGONG_ACCESS_SECRET:"test"};
 t.after(()=>{process.env=original;});
 let saved;
 const input=[["15",100,30],["16",230,35],["17",10,2],["19",60,6]];
 await service.synchronize({fleet:[ev[0]],now:new Date("2026-12-19T12:00Z"),pause:async()=>{},
   request:async path=>path.includes("login")?{data:"test"}:{data:input.map(([day,cumulativeEnergyConsumption,cumulativeWorkingHours])=>({static:{
     dateFormate:"2026-12-"+day,cumulativeEnergyConsumption,cumulativeWorkingHours,idleTime:2}}))},
   store:{loadSnapshot:async()=>null,saveSnapshot:async(_,data)=>{saved=data.rows;}}});
 assert.deepEqual(saved.map(r=>r.energyKwh),[null,130,null,null]);
 assert.equal(saved[1].workingHours,3);
});
