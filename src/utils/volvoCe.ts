import type { EquipmentRecord } from "../services/equipmentMasterService";

const key = (value: unknown) => String(value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

export function matchCeEquipment(machine: { pin: string; serial: string | null; chassis: string | null }, roster: EquipmentRecord[]) {
  for (const id of [machine.pin, machine.chassis, machine.serial]) {
    const code = key(id);
    if (!code) continue;
    const matches = roster.filter(row => key(row.serialNumber) === code && (/^VCE/.test(code) || /volvo/i.test(row.oem)));
    if (matches.length) return matches.length === 1 ? matches[0] : undefined;
  }
}
