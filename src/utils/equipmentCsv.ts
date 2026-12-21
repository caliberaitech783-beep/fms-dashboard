import type { EquipmentRecord } from "../services/equipmentMasterService";
export const equipmentColumns = [
  ["equipment", "Equipment / Door no"], ["serialNumber", "Serial number / VIN"],
  ["category", "Category"], ["model", "Model"], ["oem", "Make"],
  ["location", "Location"], ["subscription", "Subscription"],
] as const;

// The API replaces entire records. Keep fields outside the editable columns.
export function preserveEquipmentDetails(values: EquipmentRecord[], existing: EquipmentRecord[]) {
  const serial = (row: EquipmentRecord) => row.serialNumber.trim().toUpperCase();
  const bySerial = new Map(existing.map(row => [serial(row), row]));
  return values.map(row => {
    const previous = bySerial.get(serial(row));
    return previous ? { ...row, ...(row.subscription || !previous.subscription ? {} : { subscription: previous.subscription }), roadStatus: previous.roadStatus, driver: previous.driver } : row;
  });
}
export function equipmentCsv(rows: EquipmentRecord[]) {
  const cell = (value: string) => `"${(/^[=+@\-\t\r]/.test(value) ? "'" + value : value).replace(/"/g, '""')}"`;
  return "\uFEFF" + [equipmentColumns.map(([, label]) => cell(label)).join(","),
    ...rows.map(row => equipmentColumns.map(([key]) => cell(row[key] || "")).join(","))].join("\r\n");
}
export function csvRecords(text: string) {
  const records: string[][] = []; let row: string[] = []; let field = ""; let quoted = false;
  text = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      if (quoted && text[i + 1] === '"') { field += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && (char === "," || char === "\n")) {
      row.push(field.replace(/\r$/, "")); field = "";
      if (char === "\n") { records.push(row); row = []; }
    } else field += char;
  }
  if (quoted) throw new Error("The CSV contains an unclosed quoted field.");
  if (field || row.length) { row.push(field.replace(/\r$/, "")); records.push(row); }
  return records;
}
export function parseEquipmentCsv(text: string): EquipmentRecord[] {
  const records = csvRecords(text);
  const headers = (records.shift() || []).map(value => value.trim().toLowerCase());
  const positions = equipmentColumns.map(([key, label]) => {
    const index = headers.indexOf(label.toLowerCase()); return index >= 0 ? index : headers.indexOf(key.toLowerCase());
  });
  if (positions[0] < 0 || positions[1] < 0) throw new Error("Use the CSV template: Equipment / Door no and Serial number / VIN are required.");
  const rows = records.filter(values => values.some(value => value.trim())).map((values, i) => {
    const record = Object.fromEntries(equipmentColumns.map(([key], column) => [key, (values[positions[column]] || "").trim()])) as unknown as EquipmentRecord;
    if (!record.equipment || !record.serialNumber) throw new Error(`Row ${i + 2}: equipment and serial number are required.`);
    if (!record.subscription) delete record.subscription;
    else if (!["Auto", "Subscribed", "Not subscribed"].includes(record.subscription)) throw new Error("Use Auto, Subscribed or Not subscribed in Subscription.");
    record.id = ""; record.roadStatus ||= "Unknown";
    return record;
  });
  if (!rows.length || rows.length > 2000) throw new Error("Import between 1 and 2,000 records at a time.");
  return rows;
}
