// Only join identifiers explicitly associated with the subscribed machines.
const ids=new Map();
for (const {pin,alias} of require("./excavators.json")) {
  for (const id of [pin,alias,"EC480"+pin.slice(-6)]) if (id) ids.set(id,pin);
}
function canonicalPin(id) {
  return ids.get(id) ?? id;
}
module.exports={canonicalPin};
