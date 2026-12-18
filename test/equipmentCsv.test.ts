import assert from "node:assert/strict";
import test from "node:test";
import { equipmentCsv, parseEquipmentCsv, preserveEquipmentDetails } from "../src/utils/equipmentCsv.ts";
test("equipment CSV preserves quoted fields and rejects incomplete imports", () => {
  const row = { id: "test", equipment: 'HP-01 "Truck"', serialNumber: "VIN123", category: "Truck", model: "DW105A", oem: "LiuGong", location: "Sasti, OCM", roadStatus: "On road", driver: "Driver A" };
  assert.equal(equipmentCsv([]), '\uFEFF"Equipment / Door no","Serial number / VIN","Category","Model","Make","Location","Subscription"');
  const csv = equipmentCsv([row]);
  assert.doesNotMatch(csv, /Driver|On road/);
  const parsed = parseEquipmentCsv(csv);
  const inactive = { ...row, subscription: "Not subscribed" };
  assert.equal(preserveEquipmentDetails(parsed,[inactive])[0].subscription, inactive.subscription);
  assert.equal(parseEquipmentCsv(equipmentCsv([inactive]))[0].subscription, inactive.subscription);
  assert.deepEqual(parsed, [{ id: "", equipment: row.equipment, serialNumber: row.serialNumber, category: row.category, model: row.model, oem: row.oem, location: row.location, roadStatus: "Unknown" }]);
  assert.deepEqual(preserveEquipmentDetails(parsed, [row]), [{ ...row, id: "" }]);
  assert.deepEqual(parseEquipmentCsv(csv.replace('"Make"', '"OEM"')), parsed);
  assert.throws(() => parseEquipmentCsv("Equipment / Door no,Serial number / VIN\nHP-01,"), /required/);
  assert.throws(() => parseEquipmentCsv('"unclosed'), /unclosed/);
  assert.match(equipmentCsv([{ ...row, equipment: "=SUM(1,2)" }]), /'=SUM/);
});
