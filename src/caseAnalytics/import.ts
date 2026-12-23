import { unzipSync, strFromU8 } from "fflate";
import { XMLParser } from "fast-xml-parser";
import { key, type Reading } from "./model.ts";

const parser = new XMLParser({
  removeNSPrefix: true,
  ignoreAttributes: false,
  parseTagValue: false,
  processEntities: false,
});
function array<T>(v: T | T[] | undefined): T[] {
  return v == null ? [] : Array.isArray(v) ? v : [v];
}
function sheet(data: Uint8Array) {
  if (data.length > 5_000_000) throw Error("File exceeds 5 MB");
  let size = 0;
  const files = unzipSync(data, {
    filter: (e) => {
      if (!/^xl\/(sharedStrings|worksheets\/sheet1)\.xml$/.test(e.name))
        return false;
      size += e.originalSize;
      if (size > 12_000_000) throw Error("Workbook too large");
      return true;
    },
  });
  function xml(path: string) {
    const text = strFromU8(files[path]);
    if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw Error("Invalid workbook");
    return parser.parse(text);
  }
  const strings = files["xl/sharedStrings.xml"]
    ? array(xml("xl/sharedStrings.xml").sst.si).map((i) => i.t)
    : [];
  const rows: string[][] = array(
    xml("xl/worksheets/sheet1.xml").worksheet.sheetData.row,
  ).map((r) => {
    const out: string[] = [];
    for (const cell of array(r.c)) {
      const col = cell["@_r"]?.match(/^([A-Z])\d+$/)?.[1];
      if (!col) continue;
      if (cell.f != null)
        throw Error("Use the original CNH export without formulas");
      out[col.charCodeAt(0) - 65] = String(
        (cell["@_t"] === "s"
          ? strings[Number(cell.v)]
          : (cell.is?.t ?? cell.v)) ?? "",
      ).trim();
    }
    return out;
  });
  const header = rows[1] || [];
  const utilization = header.includes("Overall utilization (h)");
  const fields = utilization
    ? [
        "Overall utilization (h)",
        "Working utilization (h)",
        "ON/Idle utilization (h)",
        "Long Idle utilization (h)",
        "Work utilization (h)",
        "High workload utilization (h)",
        "Light workload utilization (h)",
        "Travel utilization (h)",
        "StartEngineHours",
        "EndEngineHours",
        "GPSPositionStart",
        "GPSPositionEnd",
      ]
    : [
        "Overall",
        "Working",
        "ON/Idle",
        "Long Idle",
        "Work",
        "High workload",
        "Light workload",
        "Travel",
      ].map((k) => k + " liters burned (l)");
  const cols = ["Vin", "Date (local time)", ...fields].map((h) =>
    header.indexOf(h),
  );
  if (cols.includes(-1) || rows.length < 3)
    throw Error("Expected CNH Consumption and Utilization sheets");
  const records = new Map<string, Reading>();
  for (const row of rows.slice(2)) {
    if (!row.some(Boolean)) continue;
    const [vin, serial, ...values] = cols.map((i) => row[i] || "");
    if (
      !/^[A-Z0-9]{17}$/.test(vin) ||
      !Number.isInteger(+serial) ||
      +serial < 36526 ||
      +serial > 80000
    )
      throw Error("Invalid VIN or local Excel date");
    const date = new Date((+serial - 25569) * 86400000)
      .toISOString()
      .slice(0, 10);
    const num = (v: string) => {
      if (!v || v === "--") return null;
      if (!Number.isFinite(+v) || +v < 0)
        throw Error("Invalid metric for " + vin + " on " + date);
      return Number(v);
    };
    const nums = values.slice(0, utilization ? 10 : 8).map(num);
    const gps = (v: string) => (v === "--" ? "" : v);
    const record: Reading = {
      vin,
      date,
      source: "Portal",
      fuel: null,
      hours: null,
      work: null,
      idle: null,
    };
    if (utilization) {
      const [
        hours,
        work,
        idle,
        long,
        regular,
        high,
        light,
        travel,
        start,
        end,
      ] = nums;
      Object.assign(record, {
        hours,
        work,
        idle,
        long,
        regular,
        high,
        light,
        travel,
        start,
        end,
        gps1: gps(values[10]),
        gps2: gps(values[11]),
      });
    } else {
      const [
        fuel,
        workFuel,
        idleFuel,
        longFuel,
        regularFuel,
        highFuel,
        lightFuel,
        travelFuel,
      ] = nums;
      Object.assign(record, {
        fuel,
        workFuel,
        idleFuel,
        longFuel,
        regularFuel,
        highFuel,
        lightFuel,
        travelFuel,
      });
    }
    if (records.has(key(record)))
      throw Error("Duplicate VIN and date in workbook");
    records.set(key(record), record);
  }
  return { utilization, records };
}
export function readPair(files: Uint8Array[]) {
  if (files.length !== 2) throw Error("Select both CNH Excel files together");
  const [u, c] = files
    .map(sheet)
    .sort((a, b) => Number(b.utilization) - Number(a.utilization));
  if (!u.utilization || c.utilization)
    throw Error("Select one Utilization and one Consumption file");
  if (!u.records.size || u.records.size !== c.records.size)
    throw Error("Machine dates do not match");
  return Array.from(u.records, ([id, row]) => {
    const other = c.records.get(id);
    if (!other) throw Error("Missing consumption for " + id);
    const {
      fuel,
      workFuel,
      idleFuel,
      longFuel,
      regularFuel,
      highFuel,
      lightFuel,
      travelFuel,
    } = other;
    return {
      ...row,
      fuel,
      workFuel,
      idleFuel,
      longFuel,
      regularFuel,
      highFuel,
      lightFuel,
      travelFuel,
    };
  });
}
