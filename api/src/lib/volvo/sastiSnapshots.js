const {eventVin,eventCreatedTime} = require("./vehicleStatusNormalizer");
const snapshotVersion = 3;
const db = require("./volvoBackgroundStore");

function snapshotRows(events, vin, start, end) {
  const readings = new Map();
  for (const e of events) {
    const time = Date.parse(eventCreatedTime(e));
    if (eventVin(e) !== vin || !(time >= start && time <= end)) continue;
    const values = [e.totalEngineHours ?? e.TotalEngineHours,
      e.hrTotalVehicleDistance ?? e.HRTotalVehicleDistance,
      e.engineTotalFuelUsed ?? e.EngineTotalFuelUsed];
    if (values.every(x => (typeof x === "number" || (typeof x === "string" && x.trim())) && Number.isFinite(Number(x)) && Number(x) >= 0)) readings.set(time, values.map(Number));
  }
  return [...readings].sort(([a],[b])=>a-b);
}

const ist = t => new Date(t+19800000).toISOString().slice(0,19).replace("T"," ");
function vehicleClient(client) {
  if (client.mode !== "group-oauth" || new URL(client.statusesUrl).origin !== "https://api.volvotrucks.com") return client;
  // The direct Volvo Vehicle service accepts the Volvo application credentials.
  // Keep the dedicated vehicle request on the same vendor origin and shared gate.
  const {VolvoRfmsClient} = require("./volvoRfmsClient");
  return new VolvoRfmsClient({baseUrl:"https://api.volvotrucks.com/vehicle",
    username:client.clientId,password:client.clientSecret,fetchFn:client.fetchFn,retries:0});
}

async function recoverSnapshots(client, vehicles, rows, window, store = db) {
  const start = Date.parse(window.shiftStart);
  const end = Math.min(Date.now(), Date.parse(window.shiftEnd));
  const notices = [];
  const measured = new Set(rows.map(r=>r.vin));
  if (!(end > start)) return ['Snapshot window unavailable.'];
  for (const {trackerId:vin, vehicleNumber:door} of vehicles) {
    if (measured.has(vin)) continue;
    const key = ["volvo-basic",snapshotVersion,client.mode || "rfms",vin,start,end].join(":");
    let points;
    try {
      const saved = await store.read(key);
      if (saved && (Date.parse(saved.savedAt) >= end+3600000 || Date.now()-Date.parse(saved.savedAt)<300000)) {
        points = saved.value;
      } else {
        const params = {vin,contentFilter:"SNAPSHOT",useVolvoSnapshots:true,
          startTime:new Date(start).toISOString(),stopTime:new Date(end).toISOString()};
        const events = await client.fetchHistoricalVehicleStatuses(params);
        points = snapshotRows(events,vin,start,end);
        const direct = points.length < 2 ? vehicleClient(client) : client;
        if (direct !== client) {
          const extra = await direct.fetchHistoricalVehicleStatuses(params);
          points = snapshotRows([...events,...extra],vin,start,end);
        }
        await store.write(key,points);
      }
    } catch (err) {
      notices.push(door+" snapshot check delayed (HTTP "+(Number(err.statusCode)||"unavailable")+"). Missing totals remain unavailable.");
      if (err.statusCode === 429) break;
      continue;
    }
    if (!points.length) { notices.push(door+" has no usable Volvo snapshots."); continue; }
    const [first,base] = points[0], [last,final] = points.at(-1);
    if (points.length===1) {
      notices.push(door+" has only one snapshot at "+ist(first)+" IST. Two are needed for totals.");
      continue;
    }
    const invalid = points.some(([t,values],i)=>i>0 && (
      values.some((n,j)=>n<points[i-1][1][j]) ||
      (values[0]-points[i-1][1][0])*3600000 > t-points[i-1][0]+1000));
    if (invalid) { notices.push(door+" has inconsistent Volvo counters."); continue; }
    const hours = final[0]-base[0], km = (final[1]-base[1])/1000, fuel = (final[2]-base[2])/1000;
    const mins = Math.round(hours*60);
    const round = x => Number(x.toFixed(2));
    rows.push({vin,vehicle:door,driver:"Unknown",totalTime:Math.floor(mins/60)+":"+String(mins%60).padStart(2,"0"),
      drivingKm:round(km),dieselEngineOnLitres:round(fuel),fuelLitres:round(fuel),
      averageDieselEngineKmPerLitre:fuel ? round(km/fuel) : null,
      averageDieselLitresPerHour:hours ? round(fuel/hours) : null,
      standstillTime:null,standstillPercent:null,engineLoadPercent:null,coastingPercent:null});
    notices.push(door+" partial totals from "+ist(first)+" to "+ist(last)+" IST only. Standstill, load and coasting unavailable.");
  }
  return notices;
}
module.exports = { snapshotVersion, recoverSnapshots };
