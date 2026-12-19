// Production deployment check. Log only aggregates, never identifiers or credentials.
const db=require("../src/lib/oem/background");
const {key,equipmentSite}=require("../src/lib/vehicles/equipmentRoster");
const {totals}=require("../src/lib/oem/counters");
const {setTimeout:wait}=require("node:timers/promises");
async function check(equipment,fleet) {
  const now=Date.now(), h=db.HOUR;
  const start=Math.floor((now+0.5*h)/(8*h))*8*h-0.5*h;
  const date=new Date(start+5.5*h).toISOString().slice(0,10);
  const shift=({5:"A",13:"B",21:"C"})[new Date(start+5.5*h).getUTCHours()];
  const from=new Date(start).toISOString(),to=new Date(start+8*h).toISOString();
  const master=equipment.filter(r=>r.subscription!=="Not subscribed" && equipmentSite(r));
  const linked=new Set(master.map(r=>key(r.serialNumber)).filter(Boolean));
  const report=(category,rows,fields,extra={})=>console.log(JSON.stringify({category,shift,date,rows:rows.length,
    ...Object.fromEntries(fields.map(f=>[f,rows.filter(r=>r[f]!=null).length])),...extra}));
  report("Diesel payloader inventory",master.filter(r=>/loader|856H/i.test(r.category+" "+r.model) && !/electric|EV|856\s*HE/i.test(r.category+" "+r.model)),[]);
  for(const make of ["eicher","ce"]){
    for(const offset of [-8,0]){
      const begin=start+offset*h;
      const meters=await totals(make,new Date(begin).toISOString(),new Date(begin+8*h).toISOString());
      report(make+" fuel coverage",[...meters.values()],["litres","hours"],{from:new Date(begin).toISOString(),positive:[...meters.values()].filter(m=>m.litres>0).length,
        linkedFuel:[...meters].filter(([id,m])=>linked.has(key(id)) && m.litres!=null).length});
    }
  }
  const checks={
    async liugong(){
      const live=require("../src/lib/liugong/live");
      const data=await live.report([[start,start+8*h]],fleet);
      for(const name of new Set(fleet.map(m=>(m.electric?"EV ":"")+m.productGroup))){
        const rows=data.rows.filter((r,i)=>(fleet[i].electric?"EV ":"")+fleet[i].productGroup===name);
        report("LiuGong "+name,rows,["engineHours","workingHours","idleHours","fuelLitres","distanceKm","energyKwh","chargedKwh","batteryPercent"],{dailyReferences:rows.filter(r=>r.dailyReference?.energyKwh!=null && r.dailyReference?.workingHours!=null && r.dailyReference?.idleHours!=null).length,paired:rows.filter(r=>r.intervals>0).length});
      }
    },
    async scania(){
      const data=await require("../src/lib/scania/storedReport").storedReport({site:"Sasti OCM",shift,exactPeriod:true,startTime:from,stopTime:new Date(now).toISOString()});
      report("Scania Sasti",data.rows||[],["distanceDrivenKm"],{pending:!!data.processing,over15:data.rows?.filter(r=>r.distanceDrivenKm>15).length});
    },
    async volvo(){
      const query=new URLSearchParams({date,shift,site:"site-wcl-sasti-ocm",startTime:from,stopTime:new Date(now).toISOString()});
      for(let i=0;i<13;i++){
        const result=(await require("../src/lib/volvo/volvoReportJobs").requestReport(query)).report;
        if(!result.processing || i===12 || result.rows.length){
          report("Volvo Sasti",result.rows,["Driving (km)","Diesel engine on (l)","Total time (hh:mm)"],{pending:!!result.processing});return;
        }
        await wait(10000);
      }
    },
    async case(){
      const period=require("../src/lib/case/caseReportClient").validateDateRange(from,to);
      for(let i=0;i<13;i++){
        let data=await db.caseReport(period).catch(()=>null);
        if (!data && i===12) {
          try {
            await db.collectCase(period);
            data=(await db.read("case-"+JSON.stringify(period)))?.value;
          } catch(e) {
            console.warn(JSON.stringify({category:"CASE recovery",status:e.upstreamStatus||e.statusCode,kind:e.kind}));
          }
        }
        if(data || i===12){
          const rows=data?.rows||[];
          report("CASE",rows,["workingHours","totalFuel","idleHours"],{pending:!data,partial:rows.filter(r=>r.partial).length,matched:rows.filter(r=>linked.has(key(r.machine))).length});return;
        }
        await wait(10000);
      }
    },
    async eicher(){
      const saved=await db.read("eicher");
      const live=saved.value.telemetry;
      report("Eicher live",live,["odometerKm","fuelConsumedLitres","engineHours"],{saved:saved.savedAt,matched:live.filter(r=>linked.has(key(r.trackerId))).length});
      const reasons={};
      for(const r of live){
        const vin=key(r.trackerId);
        const matches=equipment.filter(m=>key(m.serialNumber)===vin);
        const reg=key(r.rawMetrics?.registrationNumber);
        const reason=linked.has(vin)?"linked":matches.some(m=>m.subscription!=="Not subscribed")?"unknownSite":
          matches.length?"unsubscribed":reg && equipment.some(m=>key(m.equipment)===reg)?"registrationOnly":"missingVIN";
        reasons[reason]=(reasons[reason]||0)+1;
      }
      report("Eicher mapping",live,[],{...reasons,short:live.filter(r=>key(r.trackerId).length!==17).length,
        fuelStamped:live.filter(r=>r.rawMetrics?.meters?.litres?.[0]).length});
      report("Eicher period",[...(await totals("eicher",from,to)).values()],["km","litres","hours"]);
    },
    async ce(){
      const saved=await require("../src/lib/volvo/volvoBackgroundStore").read(require("../src/lib/volvoCe/sync").key);
      report("Volvo CE live",saved.value,["hours","litres","idle"],{saved:saved.savedAt,stamped:saved.value.filter(m=>m.meters?.hours?.[0]).length,matched:saved.value.filter(r=>[r.pin,r.serial,r.chassis].some(id=>linked.has(key(id)))).length});
      report("Volvo CE period",[...(await totals("ce",from,to)).values()],["hours","litres","idle"]);
    }
  };
  await Promise.all(Object.entries(checks).map(async ([category,run])=>{
    try{await run();}catch(e){console.warn(JSON.stringify({category,failed:true,status:Number(e.statusCode)||0}));}
  }));
}
module.exports={check};
