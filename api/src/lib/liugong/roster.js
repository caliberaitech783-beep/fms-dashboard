const fleet = require("./fleet.json");
const { key, equipmentSite, equipmentOem } = require("../vehicles/equipmentRoster");
const door = value => key(value).replace(/^(HP|LPC)0+(\d+)$/, "$1$2");

// Exact serials with verified daily access, independent of the live device list.
const dailyLoaders = new Set([
  "LGI856HZCNN150082", "LGI856HZCRN550674", "LGI856HZVRN750687",
  "LGI856HZHRNB50906", "LGI856HZVRN750690", "LGI856TZCTN650224",
]);

// Match the verified EV models by chassis family, retaining the master's site and door.
function electricModel(row) {
  const sn = key(row.serialNumber);
  if (/^LGILGP33[A-Z]TNBT[0-9]{4}$/.test(sn) && key(row.model).includes("LET600")) return {model:"LET600",category:"LIUGONG TIPPERS"};
  if (/^CLG856HE/.test(sn)) return {model:"CLG 856 HE (EV)",category:"PAY LOADER"};
  return null;
}

// Resolve the explicitly subscribed machines without modifying stored master serials.
function reportingEquipment(rows) {
  const matched = new Set();
  const subscriptions = fleet.map(machine => {
    const serial = machine.serialNumber;
    const exact = rows.find(row => key(row.serialNumber) === serial);
    const candidates = rows.filter(row => door(row.equipment) === door(machine.doorNumber)
      && (!equipmentOem(row) || equipmentOem(row) === "LiuGong")
      && !fleet.some(other => key(row.serialNumber) === other.serialNumber));
    const master = exact || (candidates.length === 1 ? candidates[0] : null);
    if (master) matched.add(master);
    return {
      ...master, id: master?.id || "liugong-" + serial, serialNumber: serial,
      equipment: exact?.equipment || machine.doorNumber, oem: "LiuGong",
      model: machine.model, category: machine.productGroup,
      location: master?.location || (machine.location === "Sasti" ? "Sasti OC" : "Gauri Pauni OC (2nd)"),
      roadStatus: master?.roadStatus || "Unknown",
    };
  });
  return [...rows.filter(row => !matched.has(row)).map(row => {
    if (dailyLoaders.has(key(row.serialNumber))) return {...row,serialNumber:key(row.serialNumber),category:"PAY LOADER"};
    const ev = electricModel(row);
    return ev ? {...row,...ev,serialNumber:key(row.serialNumber),oem:"LiuGong"} : row;
  }), ...subscriptions].filter(row => row.subscription !== "Not subscribed");
}

function subscribedFleet(rows) {
  const verified = new Set(fleet.map(machine=>machine.serialNumber));
  return reportingEquipment(rows).filter(row => equipmentOem(row) === "LiuGong" &&
    (dailyLoaders.has(row.serialNumber) || verified.has(row.serialNumber) || electricModel(row) || row.subscription === "Subscribed")).map(row => ({
    serialNumber: row.serialNumber, doorNumber: row.equipment, model: row.model,
    dailyOnly: dailyLoaders.has(row.serialNumber),
    electric: Boolean(electricModel(row)),
    productGroup: row.category === "PAY LOADER" ? "Pay Loader" : /truck|haul/i.test(row.category) || row.serialNumber.startsWith("LGI") ? "Mining Truck" : "Excavator",
    location: row.location, siteId: equipmentSite(row)?.id || null, siteName: row.location,
  }));
}
module.exports = { reportingEquipment, subscribedFleet };
