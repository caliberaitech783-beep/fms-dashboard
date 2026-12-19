import type { Vehicle } from "../types/fleet";
import type { EquipmentRecord } from "../services/equipmentMasterService";

const key = (s:string) => s.toUpperCase().replace(/[^A-Z0-9]/g,"");
const registration = (s:string) => key(s).match(/[A-Z]{2}\d{2}[A-Z]{1,3}\d{4}/)?.[0];
export function reconcileEicher(fleet:Vehicle[], master:EquipmentRecord[]) {
  const trucks=fleet.filter(v=>v.company==="Eicher" && key(v.trackerId));
  const vins=new Set(trucks.map(v=>key(v.trackerId)));
  const rows=master.filter(m=>/eicher/i.test(m.oem+" "+m.model));
  return trucks.map(truck=>{
    const vin=key(truck.trackerId);
    const exact=master.filter(m=>key(m.serialNumber)===vin);
    const plate=registration(truck.vehicleNumber);
    const candidates=plate ? rows.filter(m=>registration(m.equipment)===plate) : [];
    const unique=candidates.length===1 && trucks.filter(t=>registration(t.vehicleNumber)===plate).length===1;
    const candidate=unique ? candidates[0] : undefined;
    const serial=candidate && key(candidate.serialNumber);
    const alias=serial && !vins.has(serial) && (
      (serial.length!==17 && /^MC2[A-Z0-9]{14}$/.test(vin)) ||
      (serial.length===17 && vin.length===17 && [...vin].filter((c,i)=>c!==serial[i]).length===1)
    );
    const match=exact.length===1 ? exact[0] : !exact.length && alias ? candidate : undefined;
    const reason=exact.length>1 ? "Duplicate VIN" : match?.subscription==="Not subscribed" ? "Not subscribed" :
      match ? exact.length ? "VIN" : "Registration" : candidate ? "Check VIN" : candidates.length ? "Duplicate registration" : "No match";
    return {truck,match,candidate,reason};
  });
}
