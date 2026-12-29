const { getFleetPage } = require("./client");
const key = "volvo-ce-fleet-v1";
const number = value => Number.isFinite(value) && value >= 0 ? value : null;

function normalize(machine) {
  const header = machine?.equipmentHeader;
  const pin = String(header?.pin17 || header?.chassisId || "").trim().toUpperCase();
  if (!pin) throw new Error("Missing Volvo CE identifier");
  const engine = machine.engineStatus;
  const fuel = machine.cumulativeFuelUsed;
  const level = number(machine.fuelLevel?.fuelLevelPercentage);
  const dates = [engine, machine.cumulativeOperatingHours, machine.cumulativeIdleHours, fuel, machine.fuelLevel]
    .map(item => Date.parse(item?.dateTime)).filter(Number.isFinite);
  return {
    pin, chassis: header.chassisId || null, serial: header.serialNumber || null, model: header.model || null,
    meters: {
      hours:[machine.cumulativeOperatingHours?.dateTime,number(machine.cumulativeOperatingHours?.hour)],
      idle:[machine.cumulativeIdleHours?.dateTime,number(machine.cumulativeIdleHours?.hour)],
      litres:[fuel?.dateTime,/^(l|litres?|liters?)$/i.test(fuel?.unit) ? number(fuel.consumed) : null],
    },
    hours: number(machine.cumulativeOperatingHours?.hour),
    idle: number(machine.cumulativeIdleHours?.hour),
    litres: /^(l|litres?|liters?)$/i.test(fuel?.unit) ? number(fuel.consumed) : null,
    level: level <= 100 ? level : null,
    running: typeof engine?.running === "boolean" ? engine.running : null,
    engineAt: engine?.dateTime || null,
    lastReading: dates.length ? new Date(Math.max(...dates)).toISOString() : null,
  };
}

async function synchronize(store, fetchPage = getFleetPage) {
  const fleet = new Map();
  for (let page = 1; page <= 50; page++) {
    const response = await fetchPage(page);
    for (const machine of response.equipment) {
      const row = normalize(machine);
      fleet.set(row.pin, row);
    }
    if (!response.links?.next) {
      if (!fleet.size) throw new Error("Empty Volvo CE response");
      const machines = [...fleet.values()];
      await store.write(key, machines);
      return machines.length;
    }
  }
  throw new Error("Incomplete Volvo CE pagination");
}
// The timer and manual requests can run on different Azure workers. Serialize
// the read/modify/write of the daily meter history across both entry points.
async function refreshFleet(store, append, fetchPage = getFleetPage) {
  const partitionKey = "VOLVO-CE", rowKey = "refresh";
  const current = await store.get(partitionKey, rowKey);
  const now = Date.now();
  if (current?.until > now) return false;
  const owner = require("node:crypto").randomUUID();
  const lease = { partitionKey, rowKey, owner, until: now + 180000 };
  const acquired = current ? await store.replace(lease, current.etag) : await store.create(lease);
  if (!acquired) return false;
  try {
    await synchronize({
      async write(name, rows) {
        const active = await store.get(partitionKey, rowKey);
        if (active?.owner !== owner || active.until <= Date.now()) throw Error("Volvo CE refresh expired");
        await append("ce", rows.map(m => ({ id: m.pin, meters: m.meters })));
        await store.write(name, rows);
      },
    }, fetchPage);
    return true;
  } finally {
    const active = await store.get(partitionKey, rowKey);
    if (active?.owner === owner) await store.replace({ ...lease, until: 0 }, active.etag);
  }
}
module.exports = { key, synchronize, normalize, refreshFleet };
