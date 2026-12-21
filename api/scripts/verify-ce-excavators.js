// Read-only check of the ten machines in the Gauri Pauni export, in workbook order.
// Keep identifiers and raw readings out of the workflow log.
const {getFleetPage}=require("../src/lib/volvoCe/client");
const {synchronize}=require("../src/lib/volvoCe/sync");
const pins=["VCEC480DE00286415","VCEC480DA00286331","VCEC480DL00286427","VCEC480DV00286411",
  "VCEC480DC00286424","VCEC480DE00276810","VCEC480DJ00286406","VCEC480DJ00286423",
  "VCEC480DC00286410","VCEC480DT00276812"];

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
  const coverage=pins.map(pin=>{
    const chassis="EC480"+pin.slice(-6);
    const machine=fleet.find(m=>m.pin===pin || m.chassis===chassis || m.pin===chassis);
    const entry=equipment.find(m=>m.serialNumber?.trim().toUpperCase()===pin);
    return [!entry?"missing":entry.subscription==="Not subscribed"?"excluded":"listed",
      ...(!machine?["absent"]:["hours","idle","litres"].map(k=>{
        const [stamp,value]=machine.meters[k];
        if(value==null) return "missing";
        return Number.isFinite(Date.parse(stamp)) ? Math.floor((Date.now()-Date.parse(stamp))/60000) : "undated";
      }))];
  });
  console.log("CE export coverage",JSON.stringify({count:fleet.length,fields:[...fields],coverage}));
}
module.exports={verify};
