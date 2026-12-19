import {test} from "node:test";
import assert from "node:assert/strict";
import {reconcileEicher} from "../src/utils/eicherMapping.ts";
import type {Vehicle} from "../src/types/fleet";
import type {EquipmentRecord} from "../src/services/equipmentMasterService";
test("Eicher registration aliases require a unique non-conflicting match",()=>{
 const truck={company:"Eicher",trackerId:"MC2DALRC0NG001234",vehicleNumber:"MH 34 BZ 1111"} as Vehicle;
 const row={oem:"Eicher",serialNumber:"RCH1234",equipment:"E04 - MH34BZ1111"} as EquipmentRecord;
 const match=(serialNumber:string)=>reconcileEicher([truck],[{...row,serialNumber}])[0].reason;
 assert.equal(match(truck.trackerId),"VIN");
 assert.equal(match("MC2DALRC0NG001235"),"Registration");
 assert.equal(match("MC2DALRC0NG008888"),"Check VIN");
 assert.equal(match(row.serialNumber),"Registration");
 assert.equal(reconcileEicher([truck],[row,row])[0].match,undefined);
 assert.equal(reconcileEicher([truck,truck],[row])[0].match,undefined);
 assert.equal(reconcileEicher([truck],[{...row,subscription:"Not subscribed"}])[0].reason,"Not subscribed");
});
