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
