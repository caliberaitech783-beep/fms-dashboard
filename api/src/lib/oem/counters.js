// Keep OEM timestamps with each counter. A successful poll is not a new measurement.
const db = require("./background");
const DAY = 86400000;
const fields = ["hours","idle","litres","km"];
const windowKey = (make,day) => "meters-"+make+"-"+day;

async function append(make, machines, store=db, now=Date.now()) {
  const byDay=new Map();
  for (const {id,meters} of machines) for (const field of fields) {
    const [stamp,value]=meters?.[field] || [];
    const time=Date.parse(stamp);
    if (!id || !Number.isFinite(time) || time>now || now-time>DAY || !Number.isFinite(value) || value<0) continue;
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

async function totals(make,from,to,store=db) {
  const start=Date.parse(from), end=Date.parse(to);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end<=start || end-start>32*DAY)
    throw Object.assign(Error("Invalid meter window"),{statusCode:400});
  const grouped=new Map();
  for (let day=Math.floor(start/DAY);day<=Math.floor(Math.min(Date.now(),end)/DAY);day++) {
    const pts=(await store.read(windowKey(make,day)))?.value || [];
    for (const p of pts) {
      if (p[2]<start || p[2]>end) continue;
      if (!grouped.has(p[0])) grouped.set(p[0],[]);
      grouped.get(p[0]).push(p);
    }
  }
  return new Map([...grouped].map(([id,points])=>{
    const row=Object.fromEntries(fields.map(k=>[k,delta(points.filter(p=>p[1]===k),k)]));
    if (row.hours==null || row.idle>row.hours) row.idle=null;
    return [id,row];
  }));
}
module.exports={append,totals};
