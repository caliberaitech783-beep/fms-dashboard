import { useState } from "react";
import type { DashboardFilters } from "../../types/fleet";
import type { ReportPreview } from "../../types/reports";

const fmt = (v:number) => v.toLocaleString("en-IN",{maximumFractionDigits:2});
const panel = "rounded-xl border border-coal-200 bg-white p-4";
const colors = ["#6537b2","#0b9488","#e75468","#3574cb","#b97513"];

export function CategoryDashboard({preview,filters,onFiltersChange}:{preview?:ReportPreview;filters:DashboardFilters;onFiltersChange:(filters:DashboardFilters)=>void}) {
  const [search,setSearch] = useState("");
  if (!preview || preview.processing) return <p role="status">{preview?.notice || "Loading equipment readings…"}</p>;
  if (preview.error) return <p role="alert">{preview.error.message}</p>;
  const {rows,columns} = preview;
  const loaders = filters.fleetGroup === "Payloaders";
  const ev = filters.fleetGroup === "EV";
  const yesterday = new Date(Date.now()+19800000-86400000).toISOString().slice(0,10);
  const day = filters.dateFrom < yesterday ? filters.dateFrom : yesterday;
  const fields = (ev ? ["Energy used (kWh)","Charged (kWh)","Charge events","Charging (h)","Engine hours","Working hours","Idle hours"] :
    ["Fuel (L)","Total Fuel","Engine hours","Working hours","Working","Idle hours","Idle"]).filter(k=>columns.includes(k));
  const values = (key:string) => rows.flatMap(r=>typeof r[key] === "number" && Number.isFinite(r[key]) ?
    [{name:r["Door no"] || r.Machine || r["Machine S/N"], value:r[key]}] : []);
  const rank = fields.find(k=>values(k).length) ?? (preview.oem === "Volvo CE" ? "Fuel (L)" : undefined);
  const top = rank ? values(rank).sort((a,b)=>b.value-a.value).slice(0,5) : [];
  const bySite = new Map<string,number>();
  rows.forEach(r=>{
    const key = String(r.Site || r["Road status"] || "Selected fleet");
    bySite.set(key,(bySite.get(key) ?? 0)+1);
  });
  let cumulative = 0;
  const stops = [...bySite.values()].map((n,i)=>{
    const start = cumulative;
    cumulative += n*100/rows.length;
    return colors[i%colors.length]+" "+start+"% "+cumulative+"%";
  });
  const visible = rows.filter(r=>columns.some(k=>String(r[k]??"").toLowerCase().includes(search.trim().toLowerCase())));
  return <div className="space-y-3 pb-3 text-coal-900">
    <div className="flex flex-wrap gap-3">
      <div className={panel+" flex-1"}><strong>{filters.fleetGroup}</strong><div className="text-2xl font-bold text-ore-700">{rows.length}</div>Machines</div>
      {fields.map(key=>{
        const data = values(key);
        return <div className={panel+" flex-1 whitespace-nowrap"} key={key}><strong>{key}</strong>
          <div className="text-2xl font-bold text-ore-700">{data.length ? fmt(data.reduce((a,b)=>a+b.value,0)) : loaders ? "N/A" : "—"}</div>
          <small>{data.length} of {rows.length} reporting</small></div>;
      })}
    </div>
    {ev && rows.some(r=>r["Product group"]==="Electric Tipper") && (filters.shift!=="All" || filters.dateTo>yesterday || filters.timePeriodMode==="custom") &&
      <button className="rounded-lg border border-ore-700 bg-white px-3 py-2 text-sm font-semibold text-ore-700" onClick={()=>onFiltersChange({...filters,dateFrom:day,dateTo:day,timeFrom:"00:00",timeTo:"23:59",timePeriodMode:"schedule",shift:"All"})}>
        View daily energy and hours · {day}
      </button>}
    {preview.notice && <p className="text-sm text-coal-600">{preview.notice}</p>}
    {!rows.length ? <p className={panel}>{loaders ? "No connected diesel payloaders reported for these dates and filters." : "No matching equipment. Check region, site and model."}</p> : <>
      <div className="grid gap-3 md:grid-cols-2">
        {rank && <section className={panel}><strong>Top 5 · {rank}</strong>
          {!top.length && <p className="py-8 text-center text-sm text-coal-600">No paired meter readings for this period.</p>}
          {top.map((item,i)=><div key={i} className="mt-3 flex items-center gap-4 text-sm">
            <span className="w-40 truncate" title={String(item.name)}>{item.name}</span>
            <div className="flex-1 rounded bg-gray-100"><div className="h-3 rounded bg-ore-600" style={{width:(top[0].value ? item.value*100/top[0].value : 0)+"%"}} /></div>
            <b>{fmt(item.value)}</b></div>)}
        </section>}
        <section className={panel}><strong>{columns.includes("Site")?"Machines by site":"Equipment count"}</strong>
          <div className="mt-3 flex flex-wrap items-center justify-center gap-6">
            <div className="grid h-36 w-36 place-items-center rounded-full" style={{background:"conic-gradient("+stops.join(",")+")"}}>
              <b className="grid h-24 w-24 place-items-center rounded-full bg-white text-2xl">{rows.length}</b></div>
            <div>{[...bySite].map(([key,n],i)=><div className="mb-2 text-sm" key={key}><span style={{color:colors[i%colors.length]}}>● </span>{key} · <b>{n}</b></div>)}</div>
          </div></section>
      </div>
      <section className={panel}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2"><strong>Fleet details · {visible.length} of {rows.length}</strong>
          <input type="search" aria-label="Search equipment" className="rounded-lg border border-coal-200 p-2" placeholder="Door no, serial, model, site…" value={search} onChange={e=>setSearch(e.target.value)} /></div>
        <div className="max-h-96 overflow-auto"><table className="w-full whitespace-nowrap text-left text-sm">
          <thead className="sticky top-0 bg-gray-100"><tr>{columns.map(c=><th className="p-2" key={c}>{c}</th>)}</tr></thead>
          <tbody>{visible.map((r,i)=><tr className="border-b border-coal-100" key={i}>{columns.map(c=><td className="p-2" key={c}>{typeof r[c]==="number"?fmt(r[c]):r[c]??"—"}</td>)}</tr>)}</tbody>
        </table></div>
      </section>
    </>}
  </div>;
}
