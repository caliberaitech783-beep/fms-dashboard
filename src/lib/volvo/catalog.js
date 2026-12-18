const db = require("../oem/background");
const { createVolvoClientFromEnv } = require("./volvoRfmsClient");
const { eventVin } = require("./vehicleStatusNormalizer");

async function refresh(storage=db, makeClient=createVolvoClientFromEnv, now=Date.now()) {
  const key = "volvo-catalog";
  const saved = await storage.read(key);
  const age = now-Date.parse(saved?.savedAt);
  if (saved?.value.length && age>=0 && age<Number(process.env.VOLVO_VEHICLE_POLL_MS || 21600000)) {
    return {updated:false,count:saved.value.length,savedAt:saved.savedAt};
  }
  const vehicles = await makeClient().fetchAllVehicles();
  if (!vehicles.length || vehicles.some(row=>!eventVin(row))) throw Error("Invalid Volvo catalogue");
  await storage.save(key,vehicles);
  const check = await storage.read(key);
  if (check?.value.length!==vehicles.length || check.value.some((row,i)=>eventVin(row)!==eventVin(vehicles[i]))) {
    throw Error("Volvo catalogue verification failed");
  }
  return {updated:true,count:vehicles.length,savedAt:check.savedAt};
}
module.exports={refresh};
