const { test } = require('node:test');
const assert = require('node:assert/strict');
const {volvoRoster, importedRoster, rosterRevision, equipmentSite} = require('../src/lib/vehicles/equipmentRoster');
const {mergeEquipment,normalizeEquipment} = require('../src/lib/vehicles/equipmentMaster');
test('Equipment Master maps all 19 connected trucks even when only nine have metric data',()=>{
 const equipment=Array.from({length:19},(_,i)=>({serialNumber:`YV2TEST${String(i).padStart(10,'0')}`,equipment:['V957','V604','V947','V502','V605','V948','V590','V500','V952','V956','V949','V946','V503','V950','V501','V603','V606','V945','V944'][i],model:'Volvo FMX',location:'Sasti OC',oem:'',category:'Truck'}));
 const api=equipment.map((r,i)=>({vin:r.serialNumber,CustomerVehicleName:'old',...(i<9 ? {rawMetric:12} : {})}));
 api.push({vin:'YV2UNSUBSCRIBED',CustomerVehicleName:'outside'});
 const rows=volvoRoster(api,equipment);
 assert.equal(rows.length,19);
 assert.equal(new Set(rows.map(r=>r.vin)).size,19);
 assert.equal(rows[0].CustomerVehicleName,'V957');
 assert.equal(rows[0].rawMetric,12);
 assert.equal(rows[18].rawMetric,undefined);
 assert.ok(rows.every(r=>r.importedVehicleMaster.siteId==='site-wcl-sasti-ocm'));
});
test('master reassignment and deletion override historical OEM site and membership',()=>{
 const imported=[{vin:'YV2TEST',vehicleNumber:'old',vehicleModel:'Volvo FMX',rawSiteName:'Sasti'}];
 const edited=normalizeEquipment({serialNumber:'YV2TEST',equipment:'DN 953',model:'Volvo FMX',location:'Dhoptala OC (2nd)'});
 const rows=mergeEquipment(imported,[{rowKey:edited.id,recordJson:JSON.stringify(edited)}]);
 assert.equal(volvoRoster([{vin:'YV2TEST'}],rows)[0].importedVehicleMaster.siteId,'site-wcl-dhoptala-ocm');
 assert.equal(volvoRoster([{vin:'YV2TEST'}],mergeEquipment(imported,[{rowKey:edited.id,deleted:true}])).length,0);
});
test('OEM memberships do not leak across brands and unassigned sites remain unassigned',()=>{
 const rows=[{serialNumber:'YS2TEST',oem:'Scania',location:'Sasti OC'}, {serialNumber:'YV2TEST',location:''}];
 assert.equal(importedRoster(rows,'Volvo').length,1);
 assert.equal(importedRoster(rows,'Volvo')[0].siteId,null);
 assert.equal(equipmentSite({location:'Dudhichua OC'}).id,'site-ncl-dch-west');
});
test('roster revision is order-independent and changes after remapping or deleting a vehicle',()=>{
 const a={serialNumber:'A',location:'Sasti OC'},b={serialNumber:'B',location:'Majri OC'};
 assert.equal(rosterRevision([a,b]),rosterRevision([b,a]));
 assert.notEqual(rosterRevision([a,b]),rosterRevision([a]));
 assert.notEqual(rosterRevision([a,b]),rosterRevision([{...a,location:'Dhoptala OC (2nd)'},b]));
});

test('LiuGong report reads only the Equipment Master fleet and preserves an unassigned site',async()=>{
 const service=require('../src/lib/liugong/service');
 const calls=[];
 const fleet=[{serialNumber:'LGINEW',doorNumber:'HP-99',model:'DW105A',productGroup:'Mining Truck',siteId:null,siteName:''}];
 const report=await service.report('2026-10-14','2026-10-14',{loadSnapshot:async vin=>{calls.push(vin);return null;}},fleet);
 assert.deepEqual(calls,['LGINEW']);
 assert.equal(report.vehicles.length,1);
 assert.equal(report.vehicles[0].siteId,null);
 assert.equal(report.rows[0].fuelLitres,null);
});


test('truck VIN suffixes match subscribed API VINs without including unconnected inventory',()=>{
 const rows=[
  {serialNumber:'YV2XBZ0GXS8994984D28',equipment:'V501',model:'Volvo FMX',location:'Sasti OC'},
  {serialNumber:'YV2XG30G8T8902867',equipment:'V957',model:'Volvo FMX',location:'Sasti OC'},
  {serialNumber:'YV2XTY0GXP8982610F26',equipment:'V253',model:'Volvo FMX',location:'Sasti OC'},
  {serialNumber:'VCEC550EK00380210',equipment:'VPC72',oem:'Volvo',location:'Sasti OC'}
 ];
 const result=volvoRoster([{vin:'YV2XBZ0GXS8994984'},{vin:'YV2XG30G8T8902867'}],rows);
 assert.deepEqual(result.map(r=>r.CustomerVehicleName),['V501','V957']);
 assert.equal(result[0].vin,'YV2XBZ0GXS8994984');
});

test('Sasti includes exactly the approved 19 even when three are absent from the OEM catalog',()=>{
 const doors=['V957','V604','V947','V502','V605','V948','V590','V500','V952','V956','V949','V946','V503','V950','V501','V603','V606','V945','V944'];
 const missing=new Set(['V945','V946','V948']);
 const master=[...doors,...Array.from({length:7},(_,i)=>`V${252+i}`),'VPC72'].map((door,i)=>({equipment:door,serialNumber:`VIN${i}`,oem:'Volvo',location:'Sasti OC'}));
 const api=master.filter(r=>!missing.has(r.equipment)).map(r=>({vin:r.serialNumber}));
 const result=volvoRoster(api,master);
 assert.deepEqual(result.map(r=>r.CustomerVehicleName),doors);
 assert.deepEqual(result.filter(r=>!r.oemCatalogAvailable).map(r=>r.CustomerVehicleName).sort(),[...missing].sort());
 assert.ok(result.filter(r=>!r.oemCatalogAvailable).every(r=>r.rawMetric===undefined));
});

test("Sasti VIN correction requires an unambiguous catalogue and keeps all master details",()=>{
 const {guardImport,plan,corrections}=require("../src/lib/vehicles/sastiVolvoCorrection");
 const doors=["V957","V604","V947","V502","V605","V948","V590","V500","V952","V956","V949","V946","V503","V950","V501","V603","V606","V945","V944"];
 const rows=doors.map(door=>normalizeEquipment({equipment:door,location:"Sasti OC",oem:"Volvo",driver:"driver",
   serialNumber:corrections.find(c=>c[0]===door)?.[1] || door,subscription:"Subscribed"}));
 const catalog=doors.map(door=>({vin:corrections.find(c=>c[0]===door)?.[2] || door}));
 const {changes,roster}=plan(rows,catalog);
 assert.equal(changes.length,3);
 assert.equal(roster.length,19);
 for(const {before,after} of changes) {
   assert.throws(()=>guardImport(before),/Outdated/);
   guardImport(after);
   assert.equal(after.id,normalizeEquipment(after).id);
   assert.deepEqual({...after,id:before.id,serialNumber:before.serialNumber},before);
 }
 const saved=rows.map(row=>changes.find(c=>c.before===row)?.after || row);
 assert.equal(plan(saved,catalog).changes.length,0);
 assert.throws(()=>plan([...rows,{...changes[0].after,equipment:"other"}],catalog),/Conflicting/);
 assert.throws(()=>plan(rows,catalog.filter(v=>v.vin!==changes[0].after.serialNumber)),/Ambiguous/);
});

test("December Volvo update preserves master details, corrects two VINs and limits Sasti additions",()=>{
 const {planDecember,corrections}=require("../src/lib/vehicles/volvoDecemberCorrections");
 const {guardImport}=require("../src/lib/vehicles/sastiVolvoCorrection");
 const rows=[
  ["V693-98983",corrections[0][1],"Gauri Pauni OC (2nd)"],
  ["V345 - 2361369",corrections[1][1],"Jayant OC"],
  ["V1049-03746","YV2XG30G8V8903746L29","Sasti OC"],
  ["V1050-03748","YV2XG30G1V8903748L29","Sasti OC"],
  ["V10490","OTHER","Sasti OC"],
 ].map(([equipment,serialNumber,location])=>normalizeEquipment({equipment,serialNumber,location,oem:"Volvo",driver:"assigned"}));
 const catalog=["YV2XG30G6T8998983","YV2XBZ0G8R8988109","YV2XG30G8V8903746","YV2XG30G1V8903748","OTHER"].map(VIN=>({VIN}));
 const {changes,roster,sastiCount}=planDecember(rows,catalog);
 assert.equal(changes.length,2);
 assert.equal(sastiCount,2);
 assert.deepEqual(roster.map(r=>r.vin),catalog.slice(0,4).map(v=>v.VIN));
 for(const {before,after} of changes){
  assert.throws(()=>guardImport(before),/Outdated/);
  guardImport(after);
  assert.deepEqual(after,normalizeEquipment({...before,serialNumber:after.serialNumber}));
 }
 const saved=rows.map(row=>changes.find(c=>c.before===row)?.after||row);
 assert.equal(planDecember(saved,catalog).changes.length,0);
 assert.throws(()=>planDecember([...rows,changes[0].after],catalog),/Conflicting/);
 assert.throws(()=>planDecember(rows,catalog.slice(1)),/mismatch/);
 assert.throws(()=>planDecember(rows,[...catalog,catalog[2]]),/mismatch/);
 assert.throws(()=>planDecember(rows.map((r,i)=>i===2?{...r,subscription:"Not subscribed"}:r),catalog),/mismatch/);
});

test("16 Volvo VIN replacements require matched doors and preserve all other master fields",()=>{
 const {planDecember,remainingCorrections:batch}=require("../src/lib/vehicles/volvoDecemberCorrections");
 const {guardImport}=require("../src/lib/vehicles/sastiVolvoCorrection");
 const sites={"site-wcl-majri-ocm":"Majri OC","site-wcl-gauri-pauni":"Gauri Pauni OC (2nd)","site-wcl-dhoptala-ocm":"Dhoptala OC (2nd)"};
 const rows=batch.map(([door,serialNumber,,site])=>normalizeEquipment({equipment:door+" - plate",serialNumber,location:sites[site],oem:"Volvo",driver:"assigned",subscription:"Auto"}));
 const catalog=batch.map(([CustomerVehicleName,,VIN])=>({CustomerVehicleName,VIN}));
 const {changes,roster}=planDecember(rows,catalog,batch);
 assert.equal(changes.length,16);
 assert.equal(new Set(roster.map(v=>v.vin)).size,16);
 for(const {before,after} of changes){
   assert.throws(()=>guardImport(before),/Outdated/);
   guardImport(after);
   assert.deepEqual(after,normalizeEquipment({...before,serialNumber:after.serialNumber}));
 }
 assert.equal(planDecember(changes.map(c=>c.after),catalog,batch).changes.length,0);
 assert.throws(()=>planDecember(rows,catalog.slice(1),batch),/Ambiguous/);
 assert.throws(()=>planDecember(rows,catalog.map((v,i)=>i?v:{...v,CustomerVehicleName:"V180"}),batch),/Ambiguous/);
 assert.throws(()=>planDecember([...rows,changes[0].after],catalog,batch),/Conflicting/);
});
