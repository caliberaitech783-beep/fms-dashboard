import assert from "node:assert/strict";
import test from "node:test";
import { caseTelemetry } from "../src/services/adapters/caseTelemetry.ts";
const vehicle = {id:"grader", trackerId:"vin", vehicleNumber:"grader", assetType:null, assetCategory:"HEMM", modelNumber:"865C"};
const at = "2026-12-21T10:00:00Z";
const engine = {at, running:true, fuel:0, hours:240, def:null, issue:null};
test("CASE uses the engine sample clock and never turns missing or stale readings into current activity", () => {
  const now = Date.parse(at);
  assert.equal(caseTelemetry(vehicle, engine, now)?.status,"running");
  assert.equal(caseTelemetry(vehicle, {...engine,running:false}, now)?.status,"stopped");
  assert.equal(caseTelemetry(vehicle, engine, now+31*60000)?.status,"unknown");
  assert.equal(caseTelemetry(vehicle, engine, now-1),null);
  assert.equal(caseTelemetry(vehicle, {...engine,running:null},now)?.status,"unknown");
  assert.equal(caseTelemetry(vehicle, engine, now)?.fuelLevelPercent,0);
  assert.equal(caseTelemetry(vehicle, engine, now)?.runningHours,null);
});
