import assert from "node:assert/strict";
import test from "node:test";
import { currentShiftPeriod, getOperationalShiftPeriod, resolveOperationalShift } from "../src/utils/shiftResolver.ts";

function kolkataTime(date: string, time: string) {
  return `${date}T${time}:00+05:30`;
}

test("resolves Sasti-family shift boundaries", () => {
  assert.equal(resolveOperationalShift("WCL / Sasti OCM", kolkataTime("2026-07-31", "04:59")), "C");
  assert.equal(resolveOperationalShift("Dhoptala OCM", kolkataTime("2026-07-31", "05:00")), "A");
  assert.equal(resolveOperationalShift("Gauri Pauni OCM", kolkataTime("2026-07-31", "12:59")), "A");
  assert.equal(resolveOperationalShift("DCH West", kolkataTime("2026-07-31", "13:00")), "B");
  assert.equal(resolveOperationalShift("Dudhichua", kolkataTime("2026-07-31", "20:59")), "B");
  assert.equal(resolveOperationalShift("Lalpeth OCM", kolkataTime("2026-07-31", "21:00")), "C");
});

test("resolves Majri and Jayant shifts continuously from 20:00", () => {
  assert.equal(resolveOperationalShift("Majri OCM", kolkataTime("2026-07-31", "03:59")), "C");
  assert.equal(resolveOperationalShift("Majri OCM", kolkataTime("2026-07-31", "04:00")), "A");
  assert.equal(resolveOperationalShift("Jayant 1", kolkataTime("2026-07-31", "12:00")), "B");
  assert.equal(resolveOperationalShift("Jayant 2", kolkataTime("2026-07-31", "20:00")), "C");
  assert.equal(resolveOperationalShift("Jayant 2", kolkataTime("2026-07-31", "20:59")), "C");
  assert.equal(resolveOperationalShift("Majri OCM", kolkataTime("2026-07-31", "21:00")), "C");
});

test("returns the exact site-specific display period for each shift", () => {
  assert.deepEqual(getOperationalShiftPeriod("site-wcl-dhoptala-ocm", "2026-08-14", "A"), {
    dateFrom: "2026-08-14",
    dateTo: "2026-08-14",
    timeFrom: "05:00",
    timeTo: "13:00",
  });
  assert.deepEqual(getOperationalShiftPeriod("site-ncl-jayant-2", "2026-08-14", "C"), {
    dateFrom: "2026-08-14",
    dateTo: "2026-08-15",
    timeFrom: "20:00",
    timeTo: "04:00",
  });
});

test("returns UNKNOWN for an unsupported site or invalid timestamp", () => {
  assert.equal(resolveOperationalShift("Unknown mine", kolkataTime("2026-07-31", "10:00")), "UNKNOWN");
  assert.equal(resolveOperationalShift("Sasti OCM", "invalid"), "UNKNOWN");
});

test("Gauri Pauni dashboard picks the active IST shift and its operating date", () => {
  const site = "site-wcl-gauri-pauni";
  const at = (time: string) => currentShiftPeriod(site, new Date(kolkataTime("2027-01-01", time)));
  assert.deepEqual(at("04:59"), { shift: "C", dateFrom: "2026-12-31", dateTo: "2027-01-01", timeFrom: "21:00", timeTo: "05:00" });
  assert.equal(at("05:00").shift, "A");
  assert.equal(at("13:00").shift, "B");
  assert.equal(at("21:00").dateTo, "2027-01-02");
});
