import type { ReportPreview } from "../types/reports";
import type { CeFleet } from "../services/volvoCeService";
import { ceChassis, cePin } from "./volvoCe.ts";
import { csvRecords } from "./equipmentCsv.ts";

type Row = ReportPreview["rows"][number];
const round = (n:number)=>Number(n.toFixed(2));
const identity=["Asset","PIN 17","Chassis ID"];
const fuel=["Fuel (L)","Work (%)","Idle (%)","Work (L)","Idle (L)","Work (L/h)"];
const modes=["P","H","G","F","I"];
const operating=["Machine hours",...modes.map(m=>m+" (L/h)"),...modes.map(m=>m+" (%)"),"Hammer shear","Travel (h)","Low (%)","High (%)","Creep (%)"];

export function cePerformance(machines:CeFleet["rows"],split:boolean):ReportPreview {
  const rows:Row[]=[];
  const keys=[...identity,"Model","Site",...(split?["Date","Shift"]:[])];
  for(const m of machines) {
    const pin=ceChassis.has(m.masterPin)?m.masterPin:m.pin;
    for(const parts of split ? m.shifts.map(s=>[s]) : [m.shifts]) {
      const paired=parts.flatMap(({period:p})=>p && p.hours!=null && p.idle!=null && p.idle<=p.hours ? [p] : []);
      const period=split?parts[0].period:m.period;
      const coverage=period?.coverage;
      const hours=coverage?coverage.idle.hours:paired.reduce((sum,p)=>sum+p.hours!,0);
      const idle=coverage?period?.idle:paired.length?paired.reduce((sum,p)=>sum+p.idle!,0):null;
      const working=hours!=null && idle!=null && hours>=idle ? hours-idle : null;
      const measured=parts.filter(s=>s.period?.litres!=null);
      const aligned=measured.filter(s=>s.period?.hours!=null);
      const run=coverage?coverage.fuel.hours:aligned.reduce((sum,s)=>sum+s.period!.hours!,0);
      const litres=coverage?period?.litres:aligned.reduce((sum,s)=>sum+s.period!.litres!,0);
      rows.push({Asset:m.equipment,"PIN 17":pin,"Chassis ID":m.chassis || ceChassis.get(pin) || null,
        Model:m.model,Site:m.location,...(split?{Date:parts[0].date,Shift:parts[0].shift}:{}),
        "Machine hours":period?.hours??null,"Working (h)":working!=null?round(working):null,
        "Idle (h)":idle!=null?round(idle):null,"Work (%)":hours && working!=null?round(100*working/hours):null,
        "Idle (%)":hours && working!=null?round(100*(hours-working)/hours):null,"Fuel (L)":period?.litres??null,
        "Avg fuel (L/h)":run && litres!=null?round(litres/run):null,
        "Hours / shifts":parts.filter(s=>s.period?.hours!=null).length+"/"+parts.length,
        "Idle / shifts":paired.length+"/"+parts.length,"Fuel / shifts":measured.length+"/"+parts.length,
        "Feed":!m.inFeed?"Absent":m.lastReading?"Listed":"No readings",
        "Lifetime hours":m.hours,"Lifetime idle (h)":m.idle,"Lifetime fuel (L)":m.litres,"Fuel level (%)":m.level,"Last reading":m.lastReading});
    }
  }
  const columns=[...keys,"Machine hours","Working (h)","Idle (h)","Fuel (L)","Avg fuel (L/h)","Work (%)","Idle (%)"];
  const status=["Feed","Hours / shifts","Idle / shifts","Fuel / shifts","Lifetime hours","Lifetime idle (h)","Lifetime fuel (L)","Fuel level (%)","Last reading"];
  return {reportType:split?"Shift-wise Fuel Report":"Utilization Report",oem:"Volvo CE",generatedAt:new Date().toISOString(),
    displayTitle:split?"Volvo CE shift performance":"Volvo CE excavator performance",rows,columns:[...columns,...status],
    ceSections:[{title:"Fuel and utilization",columns},{title:"Meter coverage and latest readings",columns:[...keys,...status]}],
    notice:!split && machines.some(m=>m.period.coverage)
      ? "Engine totals cover the available engine readings. Working hours and percentages use the idle interval. L/h uses the fuel interval. Coverage may be partial." +
        (machines.some(m=>m.period.coverage?.idle.estimated || m.period.coverage?.fuel.estimated)
          ? " Some derived values use estimated engine hours at meter boundaries, based on interpolation or nearby readings." : "")
      : "Only measured shifts contribute. Work and idle use paired hours. Average fuel uses shifts with both hours and litres. Coverage shows measured shifts / requested shifts. Lifetime readings are separate."};
}

function period(name:string) {
  const dates=name.match(/\d{4}-\d{2}-\d{2}/g);
  if(dates?.length!==2 || dates[0]>dates[1] || dates.some(d=>!Number.isFinite(Date.parse(d)))) throw Error("Use the original file names with start and end dates.");
  return dates[0]===dates[1]?dates[0]:dates.join(" to ");
}
function number(value:string) {
  if(value==null) throw Error("Incomplete export row.");
  if(["","--","—","-"].includes(value.trim())) return null;
  if(!Number.isFinite(Number(value)) || Number(value)<0) throw Error("Invalid measurement in export.");
  return Number(value);
}
export function mergeCeExports(master:ReportPreview,xlsx:string,csv:string,bookName:string,csvName:string):ReportPreview {
  const [a,...book]=csvRecords(xlsx),[b,...data]=csvRecords(csv);
  const expected=["Asset name","PIN 17","Chassis ID","Machine hours",...modes.map(m=>"Engine work mode "+m+" (l/h)"),
    ...modes.map(m=>"Engine work mode distribution "+m+" %"),"Hammer shear","Travel time Hours","Travel time Low %","Travel time High %","Travel time Creep %"];
  if(a?.join()!==expected.join() || b?.join()!=="Asset ID,Chassis ID,Fuel consumption (L),Work time (%),Idle time (%),Work (L),Idle (L),Work (L/h)")
    throw Error("Select the Volvo engine-mode workbook and Fuel and utilization CSV.");
  const values=data.filter(r=>r[1] && r[1]!=="--");
  const byId=new Map(values.map(r=>[r[1],r]));
  const rows:Row[]=[];
  const seen=new Set<string>();
  for(const r of book.filter(r=>r.some(Boolean))) {
    const pin=cePin(r[1]),id=r[2];
    const match=master.rows.find(m=>m["PIN 17"]===pin);
    if(!match) continue;
    if((match["Chassis ID"] && match["Chassis ID"]!==id) || !byId.has(id) || seen.has(pin) || seen.has(id) || byId.size!==values.length)
      throw Error("Check filters and files. Each PIN and chassis must match exactly once in the selected fleet and exports.");
    seen.add(pin);seen.add(id);
    rows.push({Asset:match.Asset,"PIN 17":pin,"Chassis ID":id,Site:match.Site,
      ...Object.fromEntries(fuel.map((k,i)=>[k,number(byId.get(id)![i+2])])),
      ...Object.fromEntries(operating.map((k,i)=>[k,number(r[i+3])]))});
  }
  if(!rows.length) throw Error("No subscribed machines match these files and filters.");
  const ft=period(csvName),mt=period(bookName);
  const total=rows.length===values.length && data.find(r=>/Group.*machines/i.test(r[0]));
  const checks=total?[0,3,4].map(i=>{
    const key=fuel[i],sum=round(rows.reduce((n,r)=>n+Number(r[key]),0));
    return key+" "+total[i+2]+(sum!==number(total[i+2])?" (rows "+sum+")":"");
  }):[];
  return {...master,generatedAt:new Date().toISOString(),columns:[...identity,"Site","Fuel period",...fuel,"Mode period",...operating],
    source:"Volvo exports",notice:"Imported exports only. "+(checks.length?"Fleet totals: "+checks.join(", ")+". ":"")+"Missing fields remain blank. Dates come from the file names.",
    ceSections:[{title:"Fuel and utilization | "+ft,columns:[...identity,"Site",...fuel]},
      {title:"Engine modes and travel | "+mt,columns:["Asset","Chassis ID",...operating]}],
    rows:rows.map(r=>({...r,"Fuel period":ft,"Mode period":mt}))};
}
