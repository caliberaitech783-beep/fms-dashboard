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
  const checks={
    async liugong(){
      const live=require("../src/lib/liugong/live");
      const data=await live.report([[start,start+8*h]],fleet);
      for(const name of new Set(fleet.map(m=>(m.electric?"EV ":"")+m.productGroup))){
        const rows=data.rows.filter((r,i)=>(fleet[i].electric?"EV ":"")+fleet[i].productGroup===name);
        report("LiuGong "+name,rows,["engineHours","fuelLitres","distanceKm","energyKwh","chargedKwh","batteryPercent"],{paired:rows.filter(r=>r.intervals>0).length});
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
        const data=await db.caseReport(period);
        if(data || i===12){
          const rows=data?.rows||[];
          report("CASE",rows,["workingHours","totalFuel","idleHours"],{pending:!data,matched:rows.filter(r=>linked.has(key(r.machine))).length});return;
        }
        await wait(10000);
      }
    },
    async eicher(){
      const saved=await db.read("eicher");
      const live=saved.value.telemetry;
      report("Eicher live",live,["odometerKm","fuelConsumedLitres","engineHours"],{saved:saved.savedAt,matched:live.filter(r=>linked.has(key(r.trackerId))).length});
      report("Eicher period",[...(await totals("eicher",from,to)).values()],["km","litres","hours"]);
    },
    async ce(){
      const saved=await require("../src/lib/volvo/volvoBackgroundStore").read(require("../src/lib/volvoCe/sync").key);
      report("Volvo CE live",saved.value,["hours","litres","idle"],{saved:saved.savedAt,matched:saved.value.filter(r=>[r.pin,r.serial,r.chassis].some(id=>linked.has(key(id)))).length});
      report("Volvo CE period",[...(await totals("ce",from,to)).values()],["hours","litres","idle"]);
    }
  };
  await Promise.all(Object.entries(checks).map(async ([category,run])=>{
    try{await run();}catch(e){console.warn(JSON.stringify({category,failed:true,status:Number(e.statusCode)||0}));}
  }));
}
module.exports={check};
