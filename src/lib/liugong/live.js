const service = require("./service");
const store = require("./store");
const HOUR = 3600000;
const round = value => value == null ? null : Math.round(value * 1000) / 1000;
const ratio = (a,b,scale=1) => a != null && b > 0 ? round(a * scale / b) : null;

function normalize(equipment, now, fleet = service.fleet) {
  const allowed = new Set(fleet.map(m => m.serialNumber));
  const rows = [];
  for (const item of equipment) {
    const serial = serialOf(item);
    if (!allowed.has(serial)) continue;
    const row = {serial};
    for (const [name,field,property] of [
      ["charged","cumulativeChargeCapacity","cumulativeChargeCapacity"],
      ["charged","CumulativeChargeCapacity","CumulativeChargeCapacity"],
      ["energy","BatteryCumulativeDisChargedenergy","BatteryCumulativeDisChargedenergy"],
      ["soc","BatteryStateOfChargePercent","BatteryStateOfChargePercent"],
      ["engine","CumulativeHours","Hour"], ["idle","CumulativeIdleHours","Hour"],
      ["fuel","FuelConsumed","FuelConsumed"], ["km","DistanceOdometer","DistanceOdometer"],
      ["rpm","EngineSpeed","EngineSpeed"], ["speed","Speed","Speed"], ["lifts","LiftTimes","LiftTimes"]
    ]) {
      const metric = item[field], time = Date.parse(metric?.datetime ?? metric?.dateTime), value = metric?.[property];
      if (!Number.isFinite(time) || time > now || now-time > 15*60000) continue;
      if ((name === "charged" || name === "energy") && !/^(kwh|kilowatt-hour)$/i.test(metric.units)) continue;
      if (name === "soc" && Number(value)>100) continue;
      if (name === "fuel" && metric.fuelUnits && !/^lit(er|re)s?$/i.test(metric.fuelUnits)) continue;
      if (value != null && String(value).trim() && Number.isFinite(Number(value)) && Number(value)>=0)
        row[name] = [time, Number(value)];
    }
    if (/^LGILGP33/.test(serial)) {
      // Only timestamped cumulative meters qualify. Charging capacity and gear cannot measure work.
      for (const [field,name] of Object.entries({
        cumulativeidlehours:"idle", cumulativehours:"engine", cumulativeoperatinghours:"work",
        batterycumulativedischargedenergy:"energy", cumulativeenergyconsumption:"energy"
      })) {
        const raw=Object.keys(item).find(k=>k.toLowerCase()===field);
        if (!raw) continue;
        const metric=item[raw], time=Date.parse(metric?.datetime ?? metric?.dateTime);
        if (!Number.isFinite(time) || time>now || now-time>900000) continue;
        const unit=String(metric.units ?? metric.unit ?? "").trim();
        if (name==="energy" ? !/^(kwh|kilowatt-hour)$/i.test(unit) : unit && !/^(h|hrs?|hours?)$/i.test(unit)) continue;
        const key=Object.keys(metric).find(k=>k.toLowerCase()===field);
        const value=metric[key] ?? (name==="energy" ? undefined : metric.Hour ?? metric.hour);
        if (!["number","string"].includes(typeof value) || !String(value).trim() || !Number.isFinite(+value) || +value<0) continue;
        if (!row[name] || time>row[name][0]) row[name]=[time,+value];
      }
      for (const [name,field] of [["chargingStatus","batteryPackSoc"],["gear","currentGear"],["cycles","cumulativeChargingTimes"],["session","capacityPerCharg"]]) {
        const metric=item[field], time=Date.parse(metric?.dateTime ?? metric?.datetime);
        if (!Number.isFinite(time) || time>now || now-time>900000) continue;
        if (name==="gear" || name==="chargingStatus") {
          if (typeof metric.description==="string" && metric.description.trim()) row[name]=[time,metric.description.trim().slice(0,60)];
        } else {
          const v=metric[field];
          if (v==null || !String(v).trim() || !Number.isFinite(Number(v)) || Number(v)<0) continue;
          if (name==="session" ? /^kwh$/i.test(metric.units) : /^times$/i.test(metric.units) && Number.isInteger(Number(v))) row[name]=[time,Number(v)];
        }
      }
    }
    if (Object.keys(row).length > 1) rows.push(row);
  }
  return rows;
}

function serialOf(item) {
  return String(item?.EquipmentHeader?.PIN || item?.EquipmentHeader?.pin || "").trim().toUpperCase();
}
function diagnostics(equipment, fleet, now) {
  const recent = new Set(normalize(equipment,now,fleet).map(r=>r.serial));
  return fleet.map(({serialNumber:serial})=>{
    const entries = equipment.filter(item=>serialOf(item)===serial);
    const times = entries.flatMap(item=>["CumulativeHours","CumulativeIdleHours","FuelConsumed",
      "cumulativeChargeCapacity","CumulativeChargeCapacity","BatteryCumulativeDisChargedenergy","BatteryStateOfChargePercent",
      "DistanceOdometer","EngineSpeed","Speed","LiftTimes"].map(k=>Date.parse(item[k]?.datetime ?? item[k]?.dateTime))).filter(Number.isFinite);
    const last = times.length ? Math.max(...times) : null;
    const reason = recent.has(serial) ? "recent" : !entries.length ? "absent" : !last ? "no timestamp"
      : last>now ? "future timestamp" : now-last>900000 ? "stale" : "invalid measurement";
    return {serial,reason,last:last ? new Date(last).toISOString() : null};
  });
}

async function collect(fleet = service.fleet) {
  if (!fleet.length) return {requested:0, recent:0, returned:0};
  const equipment = await service.liveEquipment(fleet);
  const retry = new Set(diagnostics(equipment,fleet,Date.now()).filter(r=>r.reason!=="recent").map(r=>r.serial));
  if (retry.size && retry.size < fleet.length) {
    const subset = fleet.filter(row=>retry.has(row.serialNumber));
    const second = await service.liveEquipment(subset).catch(()=>[]);
    const recovered = new Set(normalize(second,Date.now(),subset).map(row=>row.serial));
    for (const item of second) if (recovered.has(serialOf(item))) equipment.push(item);
  }
  const now = Date.now(), rows = normalize(equipment, now, fleet);
  const health = diagnostics(equipment,fleet,now);
  if (health.some(r=>r.reason==="absent")) {
    const devices = await service.deviceList().catch(()=>[]);
    if (devices.length) {
      const known = new Set(devices.map(d=>String(d.serialNumber || "").trim().toUpperCase()));
      for(const row of health) if(row.reason==="absent" && !known.has(row.serial)) row.reason="not listed";
    }
  }
  await store.saveSnapshot("live-health",health,{recordCount:health.length});

  if (!rows.length) throw Error("No recent machine readings");
  await store.saveLive(rows, now);
  return {requested:fleet.length, recent:health.filter(r=>r.reason==="recent").length, returned:health.filter(r=>!["absent","not listed"].includes(r.reason)).length};
}

function windows(from,to,shift,startTime,stopTime) {
  const invalid = () => { throw Object.assign(Error("Invalid LiuGong period"), {statusCode:400}); };
  const date = d => {
    const ms = Date.parse(d+"T00:00:00+05:30");
    if (!Number.isFinite(ms) || new Date(ms+5.5*HOUR).toISOString().slice(0,10)!==d) invalid();
    return ms;
  };
  const first=date(from), last=date(to);
  if (last<first || last-first>31*24*HOUR) invalid();
  if (shift==="custom") {
    if (![startTime,stopTime].every(t=>/^([01]\d|2[0-3]):[0-5]\d$/.test(t))) invalid();
    const start=Date.parse(from+"T"+startTime+":00+05:30"), end=Date.parse(to+"T"+stopTime+":00+05:30");
    if (end<=start) invalid();
    return [[start,end]];
  }
  if (!["A","B","C","All"].includes(shift)) invalid();
  const ranges=[];
  for(let day=first;day<=last;day+=24*HOUR) {
    for (const name of shift==="All" ? ["A","B","C"] : [shift]) {
      const start=day+({A:5,B:13,C:21})[name]*HOUR;
      ranges.push([start,start+8*HOUR]);
    }
  }
  return ranges;
}

function summarize(serialNumber, samples, ranges) {
  const sums = {}, times = new Set();
  let soc=null;
  const latest={};
  let estimated=false, intervals=0, lastSyncAt=null;
  for (const [start,end] of ranges) {
    const series = name => {
      const values = new Map();
      for (const row of samples) {
        const point = row[name];
        if (point && point[0]>=start && point[0]<=end) values.set(...point);
      }
      return [...values].sort((a,b)=>a[0]-b[0]);
    };
    const delta = name => {
      const points=series(name);
      if (points.length<2 || points.some((p,i)=>i && p[1]<points[i-1][1])) return null;
      const span=(points.at(-1)[0]-points[0][0])/HOUR;
      const value=points.at(-1)[1]-points[0][1];
      // Allow one 0.05 h meter tick for rounding, never exceed elapsed time.
      if (name==="engine" || name==="idle" || name==="work") return value>span+0.051 ? null : Math.min(value,span);
      return value;
    };
    let engine=delta("engine");
    const fuel=delta("fuel"), distance=delta("km");
    const aligned = (a,b) => {
      const x=series(a), y=series(b);
      return x.length>=2 && y.length>=2 && x[0][0]===y[0][0] && x.at(-1)[0]===y.at(-1)[0];
    };
    if (!aligned("engine","fuel") && fuel!=null) sums.missingRate=true;
    if (!aligned("km","fuel") && fuel!=null) sums.missingEfficiency=true;
    let idle=aligned("idle","engine") ? delta("idle") : null;
    const tipper=/^LGILGP33/.test(serialNumber);
    if (!tipper && idle==null && engine>0 && !series("idle").length) {
      const speeds=new Map(series("speed"));
      const meter=series("engine");
      const points=series("rpm").filter(([time])=>speeds.has(time) && time>=meter[0][0] && time<=meter.at(-1)[0]);
      let seconds=0, covered=0;
      for (let i=1;i<points.length;i++) {
        const [time,rpm]=points[i-1], gap=(points[i][0]-time)/1000;
        if (gap>600) continue;
        covered+=gap;
        if (rpm>0 && speeds.get(time)===0) seconds+=gap;
      }
      if (covered && covered >= (meter.at(-1)[0]-meter[0][0])/1000*0.8) {
        idle=Math.min(engine,seconds/3600);
        estimated=true;
      }
    }
    if (engine==null || idle>engine) idle=null;
    let work=idle==null ? null : engine-idle;
    if (tipper) {
      const direct=delta("work"), stopped=delta("idle");
      if (engine==null && aligned("work","idle") && direct!=null && stopped!=null) {
        const points=series("work");
        if (direct+stopped <= (points.at(-1)[0]-points[0][0])/HOUR+1e-8) engine=direct+stopped;
      }
      if (engine==null) {
        work=direct;
        idle=stopped;
        if (aligned("work","idle") && direct!=null && stopped!=null) work=idle=null;
      } else if (idle==null && aligned("engine","work") && direct!=null && direct<=engine && !series("idle").length) {
        work=direct;
        idle=engine-direct;
        sums.derivedIdle=true;
      } else if (aligned("work","idle") && direct!=null && stopped!=null && Math.abs(direct+stopped-engine)<1e-8) {
        work=direct;
        idle=stopped;
      }
      if (engine!=null && idle==null && direct!=null && direct<=engine && aligned("work","engine")) work=direct;
      if (engine==null || work==null || idle==null) sums.partialTime=true;
    }
    soc=series("soc").at(-1)?.[1] ?? soc;
    for (const name of ["chargingStatus","gear","session"]) {
      const point=series(name).at(-1);
      if (point && (!latest[name] || point[0]>latest[name][0])) latest[name]=point;
    }
    const metrics={workingHours:work,chargeCount:delta("cycles"),energyKwh:delta("energy"),chargedKwh:delta("charged"),engineHours:engine, fuelLitres:fuel, distanceKm:distance, idleHours:idle, lifts:delta("lifts")};
    for (const name of ["engine","work","fuel","km","idle","lifts","energy","charged","soc","chargingStatus","gear","cycles","session"]) for (const [time] of series(name)) times.add(time);
    if (!Object.values(metrics).some(v=>v!=null)) continue;
    intervals++;
    for (const [key,value] of Object.entries(metrics)) if (value!=null) {
      sums[key]=(sums[key]||0)+value;
      sums[key+"Count"]=(sums[key+"Count"]||0)+1;
    }
  }
  const total = key => round(sums[key]);
  const complete = key => sums[key+"Count"]===intervals ? total(key) : null;
  const engine=complete("engineHours"), idle=complete("idleHours"), fuel=complete("fuelLitres");
  if (times.size) lastSyncAt=new Date(Math.max(...times)).toISOString();
  return {serialNumber, chargeCount:total("chargeCount"), chargingStatus:latest.chargingStatus?.[1] ?? null, gear:latest.gear?.[1] ?? null, sessionKwh:latest.session?.[1] ?? null, energyKwh:total("energyKwh"), chargedKwh:total("chargedKwh"), batteryPercent:soc, engineHours:total("engineHours"), idleHours:total("idleHours"),
    workingHours:/^LGILGP33/.test(serialNumber) ? total("workingHours") : engine!=null && idle!=null ? round(engine-idle) : null,
    fuelLitres:total("fuelLitres"), distanceKm:total("distanceKm"), lifts:total("lifts"),
    fuelRate:sums.missingRate ? null : ratio(fuel,engine), efficiency:sums.missingEfficiency ? null : ratio(complete("distanceKm"),fuel),
    idlePercent:sums.partialTime ? null : ratio(idle,engine,100), workPercent:sums.partialTime ? null : ratio(idle==null || engine==null ? null : engine-idle,engine,100),
    idleSource:total("idleHours")==null ? null : estimated ? "Estimated" : sums.derivedIdle ? "Calculated" : "Meter",
    samples:times.size, intervals, lastSyncAt,
    firstReading:times.size ? new Date(Math.min(...times)).toISOString() : null};
}

async function report(ranges, fleet, storage=store, now=Date.now()) {
  const start=ranges[0][0], end=ranges.at(-1)[1];
  const batches=start>now ? [] : await storage.readLive(start,Math.min(end,now));
  const grouped=new Map(fleet.map(m=>[m.serialNumber,[]]));
  for (const batch of batches) for (const row of batch.rows) grouped.get(row.serial)?.push(row);
  // Include a separate daily reference for single periods. Never use a daily value in shift totals.
  const daily=new Map();
  if (ranges.length===1 && end-start<=24*HOUR && start<=now && storage.loadSnapshot) {
    const date=new Date(start+5.5*HOUR).toISOString().slice(0,10);
    await Promise.all(fleet.filter(m=>/^LGILGP33/.test(m.serialNumber)).map(async m=>{
      const snapshot=await storage.loadSnapshot(m.serialNumber).catch(()=>null);
      const row=snapshot?.payload?.rows?.filter(r=>r.date<=date && r.date>=new Date(start+5.5*HOUR-86400000).toISOString().slice(0,10)).at(-1);
      if(row) daily.set(m.serialNumber,{date:row.date,energyKwh:row.energyKwh,workingHours:row.workingHours,idleHours:row.idleHours});
    }));
  }
  return {generatedAt:new Date(now).toISOString(), vehicles:service.vehicles(fleet),
    start:new Date(start).toISOString(), end:new Date(Math.max(start,Math.min(end,now))).toISOString(),
    rows:fleet.map(m=>({...summarize(m.serialNumber,grouped.get(m.serialNumber),ranges),dailyReference:daily.get(m.serialNumber)})),
    byShift:ranges.length>=3 && ranges[1][0]===ranges[0][1] ? ["A","B","C"].map((shift,i)=>({
      shift, rows:fleet.map(m=>summarize(m.serialNumber,grouped.get(m.serialNumber),ranges.filter((_,j)=>j%3===i)))
    })) : undefined,
    notice:"Five-minute readings within the selected period. Totals cover measured intervals only. Diesel truck idling may be estimated from RPM and speed. Driver identities are unavailable."};
}
module.exports={diagnostics,collect, normalize, windows, summarize, report};
