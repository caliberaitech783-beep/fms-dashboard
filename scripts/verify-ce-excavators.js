// Read-only check in subscribed equipment order.
// Keep identifiers and raw readings out of the workflow log.
const {getFleetPage}=require("../src/lib/volvoCe/client");
const {synchronize}=require("../src/lib/volvoCe/sync");
const machines=require("../src/lib/volvoCe/excavators.json");
const {canonicalPin}=require("../src/lib/volvoCe/identity");

async function verify(equipment) {
  let fleet;
  const fields=new Set();
  const diagnostics=machines.map(()=>[]);
  await synchronize({write:async (_,rows)=>{ fleet=rows; }},async page=>{
    const result=await getFleetPage(page);
    for(const machine of result.equipment) {
      const header=machine.equipmentHeader;
      const index=machines.findIndex(m=>m.pin===canonicalPin(header?.pin17 || header?.chassisId));
      if(index>=0) {
        const age=stamp=>Number.isFinite(Date.parse(stamp))?Math.floor((Date.now()-Date.parse(stamp))/60000):null;
        const meters=[machine.cumulativeOperatingHours,machine.cumulativeIdleHours,machine.cumulativeFuelUsed];
        diagnostics[index].push({
          chassisMatches:header.chassisId?canonicalPin(header.chassisId)===machines[index].pin:null,
          meters:meters.map((field,i)=>field==null?"absent":[typeof field[i===2?"consumed":"hour"],age(field.dateTime)]),
          engineAge:age(machine.engineStatus?.dateTime),levelAge:age(machine.fuelLevel?.dateTime),
          locationAge:age(machine.location?.dateTime)
        });
      }
      for(const name of Object.keys(machine)) {
        if (/^[a-zA-Z]{2,60}$/.test(name)) fields.add(name);
      }
    }
    return result;
  });
  const coverage=machines.map(({pin,alias})=>{
    const chassis="EC480"+pin.slice(-6);
    const machine=fleet.find(m=>m.pin===pin || (alias && m.pin===alias) || m.pin===chassis);
    const entry=equipment.find(m=>[pin,alias].filter(Boolean).includes(m.serialNumber?.trim().toUpperCase()));
    return [!entry?"missing":entry.subscription==="Not subscribed"?"excluded":"listed",
      !machine?"absent":machine.pin===pin?"exact":machine.pin===alias?"alias":"chassis",
      ...(!machine?[]:["hours","idle","litres"].map(k=>{
        const [stamp,value]=machine.meters[k];
        if(value==null) return "missing";
        return Number.isFinite(Date.parse(stamp)) ? Math.floor((Date.now()-Date.parse(stamp))/60000) : "undated";
      }))];
  });
  console.log("CE export coverage",JSON.stringify({count:fleet.length,fields:[...fields],coverage}));
  console.log("CE source diagnostics",JSON.stringify(diagnostics));
  // Mirror the dashboard's seven calendar days in IST. Report availability only.
  const day=86400000, offset=19800000;
  const today=Math.floor((Date.now()+offset)/day)*day-offset;
  const totals=await require("../src/lib/oem/counters").totals("ce",
    new Date(today-6*day),new Date(today+day-60000),undefined,true);
  console.log("CE weekly alignment",JSON.stringify({from:new Date(today-6*day+offset).toISOString().slice(0,10),
    machines:machines.map(({pin,alias})=>{
      const r=totals.get(pin) || totals.get(alias) || totals.get("EC480"+pin.slice(-6));
      return {work:r?.idle!=null && r.coverage.idle.hours>0,rate:r?.litres!=null && r.coverage.fuel.hours>0};
    })}));
}
module.exports={verify};
