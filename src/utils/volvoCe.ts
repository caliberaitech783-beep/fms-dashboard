import type { EquipmentRecord } from "../services/equipmentMasterService";

import excavators from "../../api/src/lib/volvoCe/excavators.json" with { type: "json" };

export const ceChassis = new Map(excavators.map(({pin}) => [pin,"EC480"+pin.slice(-6)]));

const key = (value: unknown) => String(value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

export function cePin(value:string) {
  const code=key(value);
  return excavators.find(m=>m.alias===code || ceChassis.get(m.pin)===code)?.pin ?? code;
}

export function ceRoster(master:EquipmentRecord[]) {
  return excavators.flatMap(({pin,equipment})=>{
    const entry=master.find(r=>key(r.serialNumber)===pin) ?? master.find(r=>cePin(r.serialNumber)===pin);
    return entry && entry.subscription!=="Not subscribed" ? [{...entry,equipment,serialNumber:pin}] : [];
  });
}

export function matchCeEquipment(machine: { pin: string; serial: string | null; chassis: string | null }, roster: EquipmentRecord[]) {
  for (const id of [machine.pin, machine.chassis, machine.serial]) {
    const code = key(id);
    if (!code) continue;
    const matches = roster.filter(row => key(row.serialNumber) === code && (/^VCE/.test(code) || /volvo/i.test(row.oem)));
    if (matches.length) return matches.length === 1 ? matches[0] : undefined;
    if (id !== machine.serial && !/^VCE/.test(key(machine.pin))) {
      const aliases = roster.filter(row => ceChassis.get(key(row.serialNumber)) === code);
      if (aliases.length === 1) return aliases[0];
    }
  }
}
