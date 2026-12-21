// Read-only check in subscribed equipment order.
// Keep identifiers and raw readings out of the workflow log.
const {getFleetPage}=require("../src/lib/volvoCe/client");
const {synchronize}=require("../src/lib/volvoCe/sync");
const machines=require("../src/lib/volvoCe/excavators.json");

async function verify(equipment) {
  let fleet;
  const fields=new Set();
  await synchronize({write:async (_,rows)=>{ fleet=rows; }},async page=>{
    const result=await getFleetPage(page);
    for(const machine of result.equipment) {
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
}
module.exports={verify};
