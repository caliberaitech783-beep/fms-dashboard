import type { EquipmentRecord } from "../services/equipmentMasterService";

// Chassis aliases confirmed in the Volvo operating-mode export.
export const ceChassis = new Map([
  "VCEC480DE00286415","VCEC480DA00286331","VCEC480DL00286427","VCEC480DV00286411",
  "VCEC480DC00286424","VCEC480DE00276810","VCEC480DJ00286406","VCEC480DJ00286423",
  "VCEC480DC00286410","VCEC480DT00276812",
].map(pin => [pin,"EC480"+pin.slice(-6)]));

const key = (value: unknown) => String(value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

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
