// Keep OEM timestamps with each counter. A successful poll is not a new measurement.
const db = require("./background");
const {canonicalPin}=require("../volvoCe/identity");
const DAY = 86400000;
const fields = ["hours","idle","litres","km"];
const windowKey = (make,day) => "meters-"+make+"-"+day;

async function append(make, machines, store=db, now=Date.now()) {
  const byDay=new Map();
  for (const {id,meters} of machines) for (const field of fields) {
    const [stamp,value]=meters?.[field] || [];
    const time=Date.parse(stamp);
    // Volvo CE may deliver daily counters late. Save the original timestamp once.
    if (!id || !Number.isFinite(time) || time>now || now-time>(make==="ce"?32:1)*DAY || !Number.isFinite(value) || value<0) continue;
    const day=Math.floor(time/DAY);
    if (!byDay.has(day)) byDay.set(day,[]);
    byDay.get(day).push([id,field,time,value]);
  }
  // One timer per make writes each daily partition.
  for (const [day,points] of byDay) {
    const key=windowKey(make,day);
    const old=(await store.read(key))?.value || [];
    const seen=new Set(old.map(p=>JSON.stringify(p.slice(0,3))));
    const fresh=points.filter(p=>{
      const id=JSON.stringify(p.slice(0,3));
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    if (fresh.length) await store.save(key,old.concat(fresh));
  }
}

function delta(points,field) {
  if (points.length<2) return null;
  points.sort((a,b)=>a[2]-b[2]);
  if (points.some((p,i)=>i && p[3]<points[i-1][3])) return null;
  const span=(points.at(-1)[2]-points[0][2])/3600000;
  let value=points.at(-1)[3]-points[0][3];
  if (field==="hours" || field==="idle") {
    if (value>span+0.101) return null;
    value=Math.min(value,span);
  }
  return Math.round(value*1000)/1000;
}

const HOUR=3600000;
const MAX_GAP=12*HOUR;

// Volvo reports daily idle and fuel counters independently of the engine clock.
function engineBoundary(engine,t,span) {
  const i=engine.findIndex(p=>p[2]>=t);
  const right=engine[i], left=i<0?engine.at(-1):engine[i-1];
  if (right?.[2]===t) return right;
  if (left && right && right[2]-left[2]<=MAX_GAP) {
    if (delta([left,right],"hours")==null) return null;
    const fraction=(t-left[2])/(right[2]-left[2]);
    return [left[0],"hours",t,left[3]+fraction*(right[3]-left[3])];
  }
  // At a history edge use only a nearby observation, never project a run rate.
  const closest=!right || (left && t-left[2]<right[2]-t) ? left : right;
  if (!closest || Math.abs(t-closest[2])>Math.min(4*HOUR,span*0.05)) return null;
  return [closest[0],"hours",t,closest[3]];
}

function coverage(points,context) {
  const sorted = field => points.filter(p=>p[1]===field).sort((a,b)=>a[2]-b[2]);
  const engine=context.filter(p=>p[1]==="hours").sort((a,b)=>a[2]-b[2]);
  function meter(field) {
    const samples=sorted(field);
    const start=samples[0]?.[2], end=samples.at(-1)?.[2];
    if (samples.length<2) return {count:samples.length,start,end,hours:null};
    const a=engineBoundary(engine,start,end-start), b=engineBoundary(engine,end,end-start);
    const hours=a && b ? delta([a,...engine.filter(p=>p[2]>start && p[2]<end),b],"hours") : null;
    const estimated=hours!=null && (!engine.includes(a) || !engine.includes(b));
    return {count:samples.length,start,end,hours,estimated};
  }
  return {fuel:meter("litres"),idle:meter("idle")};
}

async function totals(make,from,to,store=db,includeCoverage=false) {
  const start=Date.parse(from), end=Date.parse(to);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end<=start || end-start>32*DAY)
    throw Object.assign(Error("Invalid meter window"),{statusCode:400});
  const grouped=new Map();
  const margin=includeCoverage && make==="ce" ? MAX_GAP : 0;
  for (let day=Math.floor((start-margin)/DAY);day<=Math.floor(Math.min(Date.now(),end+margin)/DAY);day++) {
    const pts=(await store.read(windowKey(make,day)))?.value || [];
    for (const p of pts) {
      const pad=p[1]==="hours"?margin:0;
      if (p[2]<start-pad || p[2]>end+pad) continue;
      const id=make==="ce"?canonicalPin(p[0]):p[0];
      if (!grouped.has(id)) grouped.set(id,[]);
      grouped.get(id).push(p);
    }
  }
  const result=new Map();
  for (const [id,context] of grouped) {
    if (make==="ce") {
      // A change from chassis or alternate PIN to master PIN may replay a sample.
      const unique=new Map();
      for (const p of context) {
        const k=p[1]+":"+p[2];
        if (!unique.has(k) || p[0]===id) unique.set(k,p);
      }
      grouped.set(id,[...unique.values()]);
    }
  }
  for (const [id,context] of grouped) {
    const points=context.filter(p=>p[2]>=start && p[2]<=end);
    if (!points.length) continue;
    const row=Object.fromEntries(fields.map(k=>[k,delta(points.filter(p=>p[1]===k),k)]));
    if (includeCoverage && make==="ce") {
      row.coverage=coverage(points,context);
      if (row.idle>row.coverage.idle.hours) row.coverage.idle.hours=null;
    } else if (row.hours==null || row.idle>row.hours) row.idle=null;
    result.set(id,row);
  }
  return result;
}
module.exports={append,totals};
