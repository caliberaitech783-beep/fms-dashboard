const db = require("../volvo/volvoBackgroundStore");
const { getTable } = require("../vehicles/equipmentMasterStore");
const { gzipSync, gunzipSync } = require("node:zlib");
const HOUR = 3600000;

async function read(key) {
  const saved = await db.read("oem-v1-" + key);
  if (!saved) return null;
  return {savedAt:saved.savedAt, value:JSON.parse(gunzipSync(Buffer.from(saved.value, "base64")))};
}
async function save(key, value) {
  await db.write("oem-v1-" + key, gzipSync(JSON.stringify(value)).toString("base64"));
}

// Timer triggers have one active worker per OEM. Requests only insert missing keys.
async function enqueue(oem, period) {
  const table = await getTable();
  const args = JSON.stringify(period);
  const rowKey = db.hash(args), partitionKey = "PENDING-" + oem;
  try {
    await table.createEntity({partitionKey, rowKey, args, due:Date.now(), attempts:0});
  } catch (error) {
    if (error.statusCode !== 409) throw error;
    const job = await table.getEntity(partitionKey,rowKey).catch(e => {
      if (e.statusCode !== 404) throw e;
    });
    if (job?.attempts >= 3 && job.due > Date.now()) throw Error("Collection delayed");
  }
}
async function drain(oem, collect, limit, context) {
  const table = await getTable(), partitionKey = "PENDING-" + oem;
  const queue = [];
  for await (const job of table.listEntities({queryOptions:{filter:"PartitionKey eq '" + partitionKey + "'"}})) {
    if (job.due <= Date.now()) queue.push(job);
  }
  for (const job of queue.sort((a,b)=>a.due-b.due).slice(0,limit)) {
    try {
      await collect(JSON.parse(job.args));
      await table.deleteEntity(partitionKey,job.rowKey);
    } catch (error) {
      context.warn(oem, "collection delayed", error.statusCode || error.kind || "unavailable");
      const attempts = job.attempts + 1;
      if (attempts >= 8) await table.deleteEntity(partitionKey,job.rowKey);
      else await table.updateEntity({partitionKey,rowKey:job.rowKey,attempts,
        due:Date.now()+Math.min(60,2**attempts)*60000},"Merge");
      if (error.statusCode === 429 || error.httpStatus === 429 || error.upstreamStatus === 429) break;
    }
  }
}

function hours(start,end) {
  if (end-start > 31*24*HOUR) throw Object.assign(Error("Select up to 31 days"),{statusCode:400,kind:"validation"});
  const keys = [];
  for(let hour=Math.floor(start/HOUR)*HOUR;hour<end;hour+=HOUR) keys.push(hour);
  return keys;
}

async function fetchWindow(client,start,end) {
  try {
    const response = await client.getVehicleStatuses({
      latestOnly:false, startTime:new Date(start).toISOString(), stopTime:new Date(end).toISOString(), dateType:"created"
    });
    return response.records;
  } catch (error) {
    if (error.kind!=="page_limit" || end-start<=300000) throw error;
    const middle = Math.floor((start+end)/2);
    return [...await fetchWindow(client,start,middle),...await fetchWindow(client,middle,end)];
  }
}
async function collectHour(hour) {
  const key = "scania-" + hour;
  const previous = await read(key);
  const end = Math.min(hour+HOUR, Date.now());
  if (previous?.value.completePages && previous.value.end >= end) return;
  const { createScaniaClientFromEnv } = require("../scania/scaniaClient");
  const { eventVin,eventCreatedTime,eventReceivedTime,eventAccumulated } = require("../volvo/vehicleStatusNormalizer");
  const incoming = await fetchWindow(createScaniaClientFromEnv(),hour,end);
  const records = new Map();
  for (const row of [...(previous?.value.records || []), ...incoming]) {
    const vin = eventVin(row), createdDateTime = eventCreatedTime(row) || eventReceivedTime(row);
    if (!vin || !createdDateTime) continue;
    const acc = eventAccumulated(row);
    records.set(vin+"|"+createdDateTime,{vin,createdDateTime,
      totalEngineHours:row.totalEngineHours ?? row.TotalEngineHours,
      engineTotalFuelUsed:row.engineTotalFuelUsed ?? row.EngineTotalFuelUsed,
      hrTotalVehicleDistance:row.hrTotalVehicleDistance ?? row.HRTotalVehicleDistance ?? row.HrTotalVehicleDistance,
      accumulatedData:{durationWheelbasedSpeedZero:acc?.durationWheelbasedSpeedZero ?? acc?.DurationWheelbasedSpeedZero
        ?? acc?.durationWheelbaseSpeedZero ?? acc?.DurationWheelbaseSpeedZero}});
  }
  await save(key,{end,completePages:true,records:[...records.values()]});
}

async function history(start,end,store={read,enqueue}) {
  const keys = hours(start,end), records = [];
  let processing = false, through = end;
  for(let i=0;i<keys.length;i+=8) {
    const batch = await Promise.all(keys.slice(i,i+8).map(async hour=>{
      const saved = await store.read("scania-"+hour);
      if (!saved || !saved.value.completePages || saved.value.end <= start || saved.value.end < Math.min(end,hour+HOUR) &&
          (end <= Date.now()-300000 || saved.value.end < end-300000 || hour+HOUR <= Date.now())) {
        processing = true;
        await store.enqueue("Scania",hour);
      }
      if (saved) through = Math.min(through, saved.value.end < hour+HOUR ? saved.value.end : end);
      return saved?.value.records || [];
    }));
    for(const rows of batch) for(const row of rows) records.push(row);
  }
  return {records,processing,through};
}

async function caseReport(period) {
  const key = "case-v2-" + JSON.stringify(period);
  const snapshot = await read(key);
  const now = Date.now(), end = Date.parse(period.to);
  if (!snapshot || Date.parse(snapshot.savedAt) < end && now-Date.parse(snapshot.savedAt) > 300000) {
    await enqueue("CASE",period);
  }
  return snapshot?.value;
}
async function collectCase(period) {
  const { getCaseReport } = require("../case/caseReportClient");
  if (Date.parse(period.from) >= Date.now()) throw Error("Future CASE period");
  const to = new Date(Math.floor(Math.min(Date.now(),Date.parse(period.to))/1000)*1000).toISOString();
  const result = await getCaseReport({...period,to,force:true});
  await save("case-v2-" + JSON.stringify(period),result);
}
module.exports = {fetchWindow,read,save,enqueue,drain,hours,history,collectHour,caseReport,collectCase,HOUR};
