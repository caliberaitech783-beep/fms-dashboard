import assert from "node:assert/strict";
import test from "node:test";
import type { DashboardFilters } from "../src/types/fleet.ts";
import { applyFleetFilterChange, applyFleetTimePeriod } from "../src/utils/filterState.ts";

const selectedVolvoFilters: DashboardFilters = {
  dateFrom: "2026-06-01",
  dateTo: "2026-06-30",
  timeFrom: "00:00",
  timeTo: "23:59",
  shift: "All",
  siteId: "site-wcl-gauri-pauni",
  contractType: "Coal",
  assetCategory: "Truck",
  assetType: "Dumper",
  company: "Volvo",
  modelNumber: "A45G",
  vehicleNumber: "",
  status: "All",
  lead: "All",
};

test("keeps the selected OEM when the site changes", () => {
  const next = applyFleetFilterChange(selectedVolvoFilters, "siteId", "site-ncl-dudhichua-east");

  assert.equal(next.siteId, "site-ncl-dudhichua-east");
  assert.equal(next.company, "Volvo");
  assert.equal(next.modelNumber, "All");
  assert.equal(next.contractType, "All");
  assert.equal(next.assetCategory, "All");
  assert.equal(next.assetType, "All");
});

test("still resets the model when the OEM is changed manually", () => {
  const next = applyFleetFilterChange(selectedVolvoFilters, "company", "Scania");

  assert.equal(next.company, "Scania");
  assert.equal(next.modelNumber, "All");
});

test("selecting a shift applies the configured period for the selected site", () => {
  const filters = {
    ...selectedVolvoFilters,
    dateFrom: "2026-08-14",
    dateTo: "2026-08-14",
    siteId: "site-wcl-majri-ocm",
  };

  const shiftA = applyFleetFilterChange(filters, "shift", "A");
  assert.deepEqual(
    { dateFrom: shiftA.dateFrom, dateTo: shiftA.dateTo, timeFrom: shiftA.timeFrom, timeTo: shiftA.timeTo },
    { dateFrom: "2026-08-14", dateTo: "2026-08-14", timeFrom: "04:00", timeTo: "12:00" },
  );
  assert.equal(shiftA.timePeriodMode, "schedule");

  const shiftC = applyFleetFilterChange(shiftA, "shift", "C");
  assert.deepEqual(
    { dateFrom: shiftC.dateFrom, dateTo: shiftC.dateTo, timeFrom: shiftC.timeFrom, timeTo: shiftC.timeTo },
    { dateFrom: "2026-08-14", dateTo: "2026-08-15", timeFrom: "20:00", timeTo: "04:00" },
  );
});

test("changing sites reapplies the selected shift schedule", () => {
  const majriShiftA = applyFleetFilterChange({
    ...selectedVolvoFilters,
    dateFrom: "2026-08-14",
    dateTo: "2026-08-14",
    siteId: "site-wcl-majri-ocm",
  }, "shift", "A");
  const dchShiftA = applyFleetFilterChange(majriShiftA, "siteId", "site-ncl-dch-east");

  assert.equal(dchShiftA.timeFrom, "05:00");
  assert.equal(dchShiftA.timeTo, "13:00");
});

test("manually applying a period marks it as an exact custom range", () => {
  const custom = applyFleetTimePeriod(selectedVolvoFilters, {
    dateFrom: "2026-08-14",
    dateTo: "2026-08-14",
    timeFrom: "00:00",
    timeTo: "23:59",
  });

  assert.equal(custom.timePeriodMode, "custom");
});

test("selecting LiuGong preserves the selected shift without changing dates or site", () => {
  const next = applyFleetFilterChange({ ...selectedVolvoFilters, shift: "A", timeFrom: "05:00", timeTo: "13:00" }, "company", "LiuGong");
  assert.equal(next.shift, "A");
  assert.equal(next.timeFrom, "05:00");
  assert.equal(next.timeTo, "13:00");
  assert.equal(next.dateFrom, selectedVolvoFilters.dateFrom);
  assert.equal(next.dateTo, selectedVolvoFilters.dateTo);
  assert.equal(next.siteId, selectedVolvoFilters.siteId);
  assert.equal(next.modelNumber, "All");
});

import { filterVehicles } from "../src/utils/filters.ts";
import type { Vehicle } from "../src/types/fleet.ts";

test("equipment category keeps electric machines out of diesel fleets and preserves EV subtype by site", () => {
  const vehicles = [["Truck","Haul Pack",false],["Truck","Tipper",true],["HEMM","Loader",true],
    ["HEMM","Loader",false],["HEMM","Excavator",false],["HEMM","Grader",false]].map(([assetCategory,assetType,electric],id)=>
    ({id, assetCategory,assetType,electric,source:"LIUGONG_NBI_LIVE",company:"LiuGong",siteId:"s"})) as unknown as Vehicle[];
  const select = (f:DashboardFilters)=>filterVehicles(vehicles,f).map(v=>v.id);
  const group = (name:DashboardFilters["fleetGroup"])=>applyFleetFilterChange(selectedVolvoFilters,"fleetGroup",name);
  assert.deepEqual(select(group("Trucks")),[0]);
  assert.deepEqual(select(group("EV")),[1,2]);
  assert.deepEqual(select(group("Payloaders")),[3]);
  assert.deepEqual(select(group("Excavators")),[4]);
  assert.deepEqual(select(group("Other equipment")),[5]);
  const ev = applyFleetFilterChange(group("EV"),"assetCategory","HEMM");
  const picked = applyFleetFilterChange(ev,"siteId","s");
  assert.deepEqual(select(picked),[2]);
  assert.equal(picked.company,"LiuGong");
  assert.equal(picked.shift,ev.shift);
  assert.deepEqual(select({...picked,siteId:"different"}),[]);
});

import { visibleReportColumns } from "../src/utils/reportColumns.ts";
test("charging energy survives report column filtering while financial charges stay hidden",()=>{
  assert.deepEqual(visibleReportColumns(["Charged (kWh)","Charges","Charging (h)"]),["Charged (kWh)","Charging (h)"]);
  const ev = applyFleetFilterChange(selectedVolvoFilters,"fleetGroup","EV");
  const night = applyFleetFilterChange(ev,"shift","C");
  assert.equal(night.timeFrom,"21:00");
  assert.equal(night.timeTo,"05:00");
});

test("diesel payloaders open across regions with calendar days only", () => {
  const group = applyFleetFilterChange({...selectedVolvoFilters,region:"WCL",shift:"B"}, "fleetGroup", "Payloaders");
  assert.equal(group.company,"LiuGong");
  assert.equal(group.region,undefined);
  assert.equal(group.siteId,"All");
  const period = applyFleetTimePeriod(group,{dateFrom:"2026-12-20",dateTo:"2027-01-01",timeFrom:"07:00",timeTo:"12:00"});
  assert.deepEqual([period.dateFrom,period.dateTo,period.timeFrom,period.timeTo,period.shift],["2026-12-20","2027-01-01","00:00","23:59","All"]);
});
