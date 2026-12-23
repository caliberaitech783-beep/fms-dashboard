import test from "node:test";
import assert from "node:assert/strict";
import {
  dates,
  reports,
  stats,
  type Reading,
} from "../src/caseAnalytics/model.ts";
import { readPair } from "../src/caseAnalytics/import.ts";
import { exportData } from "../src/caseAnalytics/export.ts";
import { unzipSync, strFromU8 } from "fflate";
const fleet = [
  { vin: "A", name: "G1", site: "Mine" },
  { vin: "B", name: "G2", site: "Mine" },
];
const date = "2026-12-14";
const row: Reading = {
  vin: "A",
  date,
  source: "Portal",
  hours: 10,
  work: 7,
  idle: 2,
  long: 1,
  fuel: 100,
  workFuel: 90,
  idleFuel: 8,
  longFuel: 2,
  start: 120,
  end: 130,
};
test("reports retain missing machines, actual zeros and unique machine-days", () => {
  const x = reports([row, row], fleet, [date]);
  assert.equal(x.tables.length, 5);
  assert.equal(x.count, 1);
  assert.equal(x.total.idleTotal, 3);
  assert.equal(x.tables[2][0]["Idle %"], 30);
  assert.equal(x.tables[4][0]["Fuel L"], 100);
  assert.equal(x.tables[1][0]["Working L"], 90);
  assert.equal(stats([{ ...row, fuel: 0 }]).rate, 0);
  assert.equal(stats([{ ...row, hours: 0 }]).rate, null);
});
test("API combined idle is not counted twice and missing fuel detail stays absent", () => {
  const r: Reading = {
    vin: "B",
    date,
    source: "API",
    hours: 5,
    work: 4,
    idle: 1,
    fuel: 100,
  };
  const t = stats([r]);
  assert.equal(t.idleTotal, 1);
  assert.equal(t.lost, null);
  assert.equal(t.workRate, null);
  assert.equal(stats([row, r]).rate, 13.33);
  assert.equal(stats([row, r]).util, 73.33);
  assert.equal(dates("2026-12-31", "2027-01-01").length, 2);
});
test("exports are valid containers and text stays literal", () => {
  const rows = [{ Machine: "=123", Litres: 12.3 }];
  const excel = exportData("Excel", "Test", rows, date, date, "Example");
  const xml = strFromU8(unzipSync(excel)["xl/worksheets/sheet1.xml"]);
  assert.ok(
    xml.includes("<v>12.3</v>") &&
      xml.includes("<t>=123</t>") &&
      !xml.includes("<f>"),
  );
  assert.equal(
    strFromU8(
      exportData("PDF", "Test", rows, date, date, "Example").slice(0, 4),
    ),
    "%PDF",
  );
  assert.throws(() => readPair([]));
});

import { analyticsFleet } from "../src/caseAnalytics/model.ts";
test("CASE Analytics limits all views to connected door numbers in the selected fleet", () => {
  const full = ["G10","G12","G13","G18","G20","G22 - X","G23 - X","G26 - X","G32-33485","G33-33784","G220","G22"]
    .map((name,i) => ({ name, vin: String(i), site: "Test" }));
  const selected = analyticsFleet(full);
  assert.deepEqual(selected.map(m=>m.name),["G22","G23","G26","G32","G33"]);
  assert.equal(analyticsFleet(full.slice(0,6)).length,1);
  const result = reports(full.map(m => ({...row,vin:m.vin})), selected, [date]);
  assert.equal(result.total.fuel,500);
  for (const table of result.tables)
    for (const entry of table)
      if (entry.Machine) assert.ok(selected.some(m=>m.name===entry.Machine));
});

test("fuel and efficiency exports remove empty columns and retain measured zero", () => {
  const api: Reading = {vin:"A",date,source:"API",hours:10,work:9,idle:1,fuel:100};
  const {tables} = reports([api], fleet, [date]);
  assert.deepEqual(Object.keys(tables[1][0]), ["Machine","Site","Days","Total L","Overall L/h"]);
  assert.deepEqual(Object.keys(tables[3][0]), ["Rank","Machine","Site","Days","Overall L/h","Utilization %"]);
  const mixed = reports([row, {...row, vin:"B", high:0, travelFuel:0}], fleet, [date]);
  assert.equal(mixed.tables[1][1]["Travel L"], 0);
  assert.equal(mixed.tables[3][1]["High load h"], 0);
  assert.ok("High load h" in mixed.tables[3][0]);
});
