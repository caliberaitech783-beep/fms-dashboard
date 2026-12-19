import assert from "node:assert/strict";
import test from "node:test";
import { cumulativeIdling, selectedShiftPeriods, reportTelemetry } from "../src/utils/dashboardPeriods.ts";
import { filterVehicles, rosterCategory } from "../src/utils/filters.ts";
import { applyFleetFilterChange } from "../src/utils/filterState.ts";
import type { DashboardFilters, Vehicle, FleetTelemetryRecord } from "../src/types/fleet.ts";
import type { ReportPreview } from "../src/types/reports.ts";
import { dashboardRankings } from "../src/utils/dashboardRankings.ts";
import { matchCeEquipment } from "../src/utils/volvoCe.ts";
import type { EquipmentRecord } from "../src/services/equipmentMasterService.ts";
test("Volvo CE uses the exact PIN before serial and leaves ambiguous sites unassigned", () => {
  const machine = { pin: "VCE-123", chassis: null, serial: "123" };
  const row = { serialNumber: "vce123", oem: "Volvo" } as EquipmentRecord;
  const serial = { serialNumber: "123", oem: "Volvo" } as EquipmentRecord;
  assert.equal(matchCeEquipment(machine, [serial, row]), row);
  assert.equal(matchCeEquipment(machine, [serial]), serial);
  assert.equal(matchCeEquipment(machine, [row, row]), undefined);
  assert.equal(matchCeEquipment(machine, [{ ...serial, oem: "Case" }]), undefined);
});
import type { VehiclePerformanceRow } from "../src/types/dashboard.ts";
const filters = { dateFrom: "2026-09-16", dateTo: "2026-09-16", timeFrom: "00:00", timeTo: "23:59", timePeriodMode: "schedule", shift: "All", siteId: "site-wcl-sasti-ocm", region: "WCL", company: "All", assetCategory: "All", assetType: "All", contractType: "All", modelNumber: "All", status: "All", vehicleNumber: "", lead: "All" } as DashboardFilters;
const now = new Date("2026-09-18T12:00:00+05:30");
test("fleet idling weights all valid periods by engine hours using adjusted Scania readings", () => {
  const truck = { company: "Volvo", engineHours: 3, idlePercentage: 20 } as FleetTelemetryRecord;
  const scania = { ...truck, company: "Scania", engineHours: 1, idlePercentage: 80, rawMetrics: { adjustedIdling: 40 } } as FleetTelemetryRecord;
  const zero = { ...truck, engineHours: 1, idlePercentage: 0 };
  const missing = { ...truck, idlePercentage: null };
  assert.equal(cumulativeIdling([truck, scania, missing]), 25);
  assert.equal(cumulativeIdling([truck, scania, zero]), 20);
  assert.equal(cumulativeIdling([zero]), 0);
  assert.equal(cumulativeIdling([missing, { ...truck, engineHours: 0 }, { ...scania, rawMetrics: {} }]), null);
});
test("idle ranking selects the ten highest percentages regardless of idle hours or FE", () => {
  const rows = Array.from({ length: 12 }, (_, index) => ({
    idlePercentage: index, idleHours: 12 - index, efficiency: null,
  } as VehiclePerformanceRow));
  const missing = { ...rows[0], idlePercentage: null };
  const invalid = { ...rows[0], idlePercentage: NaN };
  assert.deepEqual(dashboardRankings([missing, invalid, ...rows]).idleVehicles, rows.slice(2).reverse());
  assert.deepEqual(dashboardRankings([missing, invalid, rows[0]]).idleVehicles, [rows[0]]);
});
test("FE ranks highest first, then lowest first without repeats or missing values", () => {
  const rows = Array.from({ length: 19 }, (_, index) => ({
    vehicle: { id: String(index), vehicleNumber: "V" + index, assetCategory: "Truck" },
    fuelConsumedLitres: 100 - index, efficiency: index / 10,
  } as VehiclePerformanceRow));
  const duplicate = { ...rows[0], vehicle: { ...rows[18].vehicle, id: "second", vehicleNumber: "v-18" } };
  const missing = { ...rows[0], vehicle: { ...rows[0].vehicle, id: "missing", vehicleNumber: "none" }, efficiency: null };
  const result = dashboardRankings([...rows, duplicate, missing]);
  assert.deepEqual(result.highEfficiencyVehicles, rows.slice(9).reverse());
  assert.deepEqual(result.lowEfficiencyVehicles, rows.slice(0, 9));
  assert.equal(dashboardRankings(rows.slice(0, 8)).lowEfficiencyVehicles.length, 0);
});
test("14 trucks are split by unrounded km/L with four distinct bottom vehicles", () => {
  const readings = [
    ["V950", 65.7, 33.1], ["V603", 65.7, 32.6], ["V949", 62.9, 31.2],
    ["V606", 59.1, 30.9], ["V604", 58.5, 30], ["V501", 57.4, 30],
    ["V944", 57, 27], ["V590", 55.8, 28.2], ["V500", 53.7, 26.7],
    ["V605", 52.3, 25.7], ["V503", 49.5, 24.9], ["V502", 35.1, 19.3],
    ["V947", 35.6, 20.4], ["V956", 39.6, 23.7],
  ] as const;
  const rows = readings.map(([id, fuel, distance]) => ({
    vehicle: { id, vehicleNumber: id, assetCategory: "Truck" },
    fuelConsumedLitres: fuel, distanceKm: distance, efficiency: distance / fuel,
  } as VehiclePerformanceRow));
  const { highEfficiencyVehicles, lowEfficiencyVehicles } = dashboardRankings(rows);
  const ids = (list: VehiclePerformanceRow[]) => list.map(row => row.vehicle.id);
  assert.deepEqual(ids(highEfficiencyVehicles), ["V956", "V947", "V502", "V606", "V501", "V604", "V590", "V950", "V503", "V500"]);
  assert.deepEqual(ids(lowEfficiencyVehicles), ["V944", "V605", "V949", "V603"]);
});
test("Sasti Volvo rFMS trucks stay in the truck chart even with a generic master category", () => {
  const truck = { vehicleNumber: "V1", siteId: filters.siteId, company: "Volvo", modelNumber: "VOLVO FMX500E", source: "VOLVO_RFMS_LIVE", assetCategory: "Truck" } as Vehicle;
  const roster = [{ ...truck, assetCategory: rosterCategory(truck, "HEMM") }];
  assert.equal(filterVehicles(roster, { ...filters, company: "Volvo", assetCategory: "Truck" }).length, 1);
  assert.equal(rosterCategory({ ...truck, source: undefined, assetCategory: "HEMM" }, "Excavator"), "HEMM");
});
test("All Shifts includes each operational shift once, including overnight C", () => {
  const periods = selectedShiftPeriods(filters, now);
  assert.deepEqual(periods.map(p => p.shift), ["A", "B", "C"]);
  assert.deepEqual(periods.map(p => [p.timeFrom, p.timeTo]), [["05:00","13:00"],["13:00","21:00"],["21:00","05:00"]]);
  assert.equal(periods[2].dateTo, "2026-09-17");
  assert.equal(selectedShiftPeriods({ ...filters, shift: "C", timeFrom: "21:00", timeTo: "05:00", dateTo: "2026-09-17" }, now).length, 1);
});
test("region All sites excludes other regions and switching region clears site selection", () => {
  const vehicles = [{ id: "w", siteId: "site-wcl-sasti-ocm", vehicleNumber: "W1" },{ id: "n", siteId: "site-ncl-dch-west", vehicleNumber: "N1" }] as Vehicle[];
  assert.deepEqual(filterVehicles(vehicles, {...filters,siteId:"All"}).map(v=>v.id), ["w"]);
  const next = applyFleetFilterChange(filters,"region","NCL");
  assert.equal(next.siteId,"All");
  assert.deepEqual(filterVehicles(vehicles,next).map(v=>v.id), ["n"]);
});
test("periods respect site schedules, current cutoff and custom overnight intersections", () => {
  assert.equal(selectedShiftPeriods({...filters,siteId:"site-wcl-majri-ocm",shift:"A"},now)[0].timeFrom,"04:00");
  assert.deepEqual(selectedShiftPeriods(filters,new Date("2026-09-16T16:00:00+05:30")).map(p=>p.shift),["A","B"]);
  const custom = selectedShiftPeriods({...filters,timePeriodMode:"custom",timeFrom:"01:00",timeTo:"03:00"},now);
  assert.equal(custom.length,1); assert.equal(custom[0].shift,"C"); assert.equal(custom[0].timeFrom,"01:00");
});
test("report period fuel replaces cumulative counters, keeps unavailable values null", () => {
  const vehicle = {id:"v",vehicleNumber:"V 605",trackerId:"vin",company:"Volvo"} as Vehicle;
  const snapshot = {id:"snapshot",vehicleId:"v",fuelConsumedLitres:980161,engineHours:9000,rawMetrics:{}} as FleetTelemetryRecord;
  const preview = {period:{date:"2026-09-16",shift:"B",start:"2026-09-16T13:00:00+05:30",end:"2026-09-16T18:15:00+05:30"},rows:[{Vehicles:"V-605","Diesel engine on (l)":88.56,"Driving (km)":53.19,"Total time (hh:mm)":"3:39","Standstill (hh:mm)":"0:47","Standstill (%)":21.37,"Avg diesel (l/h)":24.28}]} as unknown as ReportPreview;
  const [row] = reportTelemetry(preview,[vehicle],[snapshot]);
  const [early] = reportTelemetry(preview,[vehicle]);
  assert.equal(early.distanceKm,53.19);
  assert.equal(early.fuelConsumedLitres,row.fuelConsumedLitres);
  assert.equal(early.odometerKm,null);
  assert.equal(reportTelemetry(preview,[vehicle],[])[0].fuelConsumedLitres,88.56);
  assert.deepEqual(reportTelemetry(preview,[]),[]);
  assert.equal(row.fuelConsumedLitres,88.56); assert.equal(row.engineHours,3.65); assert.equal(row.idlePercentage,21.37); assert.equal(row.rawMetrics.averageDiesel,24.28);
  assert.ok(Math.abs(row.truckEfficiencyKmPerLitre! - 53.19/88.56)<0.00001);
  assert.equal(reportTelemetry({...preview,rows:[{Vehicles:"V-605"}]},[vehicle],[snapshot])[0].fuelConsumedLitres,null);
});

test("Scania chart telemetry uses the report's adjusted idling formula and preserves raw idling", () => {
  const vehicles = [{id:"s1",vehicleNumber:"S 1",company:"Scania"},{id:"s2",vehicleNumber:"S 2",company:"Scania"}] as Vehicle[];
  const snapshots = vehicles.map(v => ({id:v.id,vehicleId:v.id,rawMetrics:{}})) as FleetTelemetryRecord[];
  const preview = {reportType:"Driverwise Standstill Tracking",oem:"Scania",columns:["Registration number"],generatedAt:"2026-09-16T10:00:00Z",
    period:{date:"2026-09-16",shift:"A",start:"2026-09-16T05:00:00+05:30",end:"2026-09-16T13:00:00+05:30"},
    rows:[10,30].map((rate,i)=>({"Registration number": "S "+(i+1),"Distance driven (km)":30,"Consumption liquid fuel (litres/h)":rate,"Idling (% of engine running time)":40,"Engine running time (h:m)":"2:00"}))} as ReportPreview;
  const rows = reportTelemetry(preview,vehicles,snapshots);
  assert.deepEqual(rows.map(r=>r.rawMetrics.adjustedIdling),[20,40]);
  assert.deepEqual(rows.map(r=>r.idlePercentage),[40,40]);
  preview.rows[0]["Consumption liquid fuel (litres/h)"]=null;
  assert.equal(reportTelemetry(preview,vehicles,snapshots)[0].rawMetrics.adjustedIdling,null);
});

test("LiuGong daily totals match by serial without a live snapshot or invented distance", () => {
  const vehicle = { id:"m", trackerId:"LG123", company:"LiuGong", vehicleNumber:"HP-01", assetCategory:"Truck" } as Vehicle;
  const preview = {oem:"LiuGong",period:{shift:"ALL_DAY",date:"2026-12-16"}, rows:[
    {"Machine S/N":"LG123","Days reported":1,"Fuel (L)":85,"Engine hours":5,"Idle hours":1,"Idling (%)":20,"Avg fuel (L/h)":17},
    {"Machine S/N":"LG124","Days reported":1,"Fuel (L)":100},
    {"Machine S/N":"LG123","Days reported":0}
  ]} as unknown as ReportPreview;
  const rows=reportTelemetry(preview,[vehicle],[]);
  assert.equal(rows.length,1);
  assert.equal(rows[0].fuelConsumedLitres,85);
  assert.equal(rows[0].truckEfficiencyKmPerLitre,null);
  assert.equal(cumulativeIdling(rows),20);
  assert.equal(rows[0].rawMetrics.averageDiesel,17);
});

test("LiuGong shift reports keep distance and fuel without inventing missing efficiency",()=>{
  const v = {id:"machine",vehicleNumber:"HP-01",trackerId:"M1",company:"LiuGong",assetCategory:"Truck"} as Vehicle;
  const preview={oem:"LiuGong",period:{shift:"B"},rows:[{"Machine S/N":"M1","Intervals":1,"Fuel (L)":10,"Distance (km)":5,"km/L":0.5}]} as unknown as ReportPreview;
  const [record]=reportTelemetry(preview,[v],[]);
  assert.equal(record.distanceKm,5);
  assert.equal(record.truckEfficiencyKmPerLitre,0.5);
  assert.equal(record.shift,"B");
  preview.rows[0]["km/L"]=null;
  assert.equal(reportTelemetry(preview,[v],[])[0].truckEfficiencyKmPerLitre,null);
});
