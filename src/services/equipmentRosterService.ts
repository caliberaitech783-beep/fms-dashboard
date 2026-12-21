import { reconcileEicher } from "../utils/eicherMapping";
import type { Vehicle, Company } from '../types/fleet';
import { equipmentMasterService, type EquipmentRecord } from './equipmentMasterService';
import { DASHBOARD_SITES } from '../constants/sites';
import { rosterCategory } from '../utils/filters';
const key = (value: string) => {
  const serial = value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  return /^(YV2|YS2)[A-HJ-NPR-Z0-9]{14}[A-Z][0-9]{2}$/.test(serial) ? serial.slice(0, 17) : serial;
};
export function masterCompany(row: EquipmentRecord, fallback?: Company): Company | undefined {
  const label = `${row.oem} ${row.model}`.toLowerCase();
  const names: Company[] = ['Volvo', 'Scania', 'LiuGong', 'Eicher', 'Case', 'Tata Hitachi', 'Komatsu'];
  const explicit = names.find(name => label.includes(name.toLowerCase()));
  if (explicit) return explicit;
  if (row.serialNumber.startsWith('YV2')) return 'Volvo';
  if (/^(YS2|MYKG)/.test(key(row.serialNumber))) return 'Scania';
  if (/^(LGI|CLG)/.test(row.serialNumber)) return 'LiuGong';
  return fallback;
}
export function siteFor(location: string) {
  const name = key(location);
  const exact = DASHBOARD_SITES.find(site => key(site.name) === name);
  if (exact) return exact;
  const aliases: [RegExp, string][] = [[/SASTI/,'site-wcl-sasti-ocm'],[/DHOPTALA/,'site-wcl-dhoptala-ocm'],[/LALPETH/,'site-wcl-lalpeth-ocm'],[/MAJRI/,'site-wcl-majri-ocm'],[/GAURI|GOURI/,'site-wcl-gauri-pauni'],[/DCH.*EAST|DUDHICHUA.*EAST/,'site-ncl-dch-east'],[/DCH.*WEST|DUDHICHUA/,'site-ncl-dch-west'],[/JAYANT/,'site-ncl-jayant-1']];
  return DASHBOARD_SITES.find(site => site.id === aliases.find(([pattern]) => pattern.test(name))?.[1]);
}
export function equipmentFleet(vehicles: Vehicle[], rows: EquipmentRecord[], selectedCompany = 'All'): Vehicle[] {
  const byVin = new Map(vehicles.map(vehicle => [key(vehicle.equipmentSerial || vehicle.trackerId), vehicle]));
  const aliases=new Map(reconcileEicher(vehicles,rows).filter(r=>r.reason==="Registration").map(r=>[r.match,r.truck]));
  return rows.flatMap(row => {
    if(row.subscription==="Not subscribed") return [];
    const source = byVin.get(key(row.serialNumber)) ?? aliases.get(row);
    const company = masterCompany(row, source?.company);
    // Keep historical Scania reports available during live feed gaps.
    if (!source && !(company === 'Scania' && selectedCompany === 'Scania')) return [];
    if (!company || (selectedCompany !== 'All' && company.toLowerCase() !== selectedCompany.toLowerCase())) return [];
    const site = siteFor(row.location);
    const category = source ? rosterCategory(source, row.category) : 'Truck';
    const sources: Partial<Record<Company, Vehicle['source']>> = {Volvo:'VOLVO_RFMS_LIVE',Scania:'SCANIA_RFMS_LIVE',LiuGong:'LIUGONG_NBI_LIVE',Eicher:'EICHER_VECV_LIVE',Case:'CASE_EQUIPMENT_LIVE'};
    return [{ id: source?.id || `equipment-${row.id}`, source: sources[company],
      vehicleNumber: row.equipment, doorNumber: row.equipment, trackerId: source?.trackerId || row.serialNumber,
      company, assetCategory: category, assetType: source ? source.assetType : "Truck",
      modelNumber: row.model || source?.modelNumber || null, siteId: site?.id || null, siteName: row.location || null,
      contractType: site?.contractType || null, electric: source?.electric, fuelMeasurementUnit: source?.electric ? "Unknown" : category === 'Truck' ? 'km/L' : 'L/hr',
      caseIssue: source?.caseIssue, trackerProvider: source?.trackerProvider || company, status: source?.status || 'unknown', active: true,
      capacityM3: source?.capacityM3 || null, commissioningDate: source?.commissioningDate || null,
      fuelTankCapacityLitres: source?.fuelTankCapacityLitres || null, standardFuelNorm: source?.standardFuelNorm || null } as Vehicle];
  });
}
export async function applyEquipmentMaster(vehicles: Vehicle[], company = 'All') {
  return equipmentFleet(vehicles, await equipmentMasterService.fleet(), company);
}
