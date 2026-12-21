import test from "node:test";
import assert from "node:assert/strict";
import { cePerformance,mergeCeExports } from "../src/utils/cePerformance.ts";
import { matchCeEquipment } from "../src/utils/volvoCe.ts";
import { buildTabularPdf } from "../src/utils/tabularPdf.ts";

const pin="VCEC480DE00286415", chassis="EC480286415";
const machines=[{pin,masterPin:pin, equipment:"VPC114",location:"Gauri Pauni",inFeed:true,
  period:{hours:6,idle:1,litres:80},shifts:[
    {date:"2026-12-20",shift:"A",period:{hours:4,idle:1,litres:80}},
    {date:"2026-12-20",shift:"B",period:{hours:2,idle:null,litres:null}}
  ]}] as Parameters<typeof cePerformance>[0];

test("only paired shifts contribute to utilization and fuel rates",()=>{
  const row=cePerformance(machines,false).rows[0];
  assert.equal(row["Work (%)"],75);
  assert.equal(row["Avg fuel (L/h)"],20);
  assert.equal(row["Idle / shifts"],"1/2");
  assert.equal(cePerformance(machines,true).rows[1]["Working (h)"],null);
  assert.equal(matchCeEquipment({pin:chassis,chassis,serial:null},[{serialNumber:pin}] as never)?.serialNumber,pin);
});

test("export dates stay separate, missing modes stay blank and a repeated chassis fails",()=>{
  const modes=["P","H","G","F","I"];
  const book=["Asset name","PIN 17","Chassis ID","Machine hours",...modes.map(m=>"Engine work mode "+m+" (l/h)"),
    ...modes.map(m=>"Engine work mode distribution "+m+" %"),"Hammer shear","Travel time Hours","Travel time Low %","Travel time High %","Travel time Creep %"].join()+ "\nVPC114,"+pin+","+chassis+",12,"+Array(15).fill("").join();
  const csv="Asset ID,Chassis ID,Fuel consumption (L),Work time (%),Idle time (%),Work (L),Idle (L),Work (L/h)\n"+chassis+","+chassis+",0,--,--,0,0,--";
  const merge=(data:string)=>mergeCeExports(cePerformance(machines,false),book,data,"2026-12-01-2026-12-19.xlsx","2026-12-20-2026-12-20.csv");
  const out=merge(csv);
  assert.equal(out.rows[0]["Fuel (L)"],0);
  assert.equal(out.rows[0]["P (%)"],null);
  assert.notEqual(out.rows[0]["Mode period"],out.rows[0]["Fuel period"]);
  assert.match(new TextDecoder().decode(buildTabularPdf(out)),/Engine modes and travel/);
  assert.throws(()=>merge(csv+"\n"+csv.split("\n")[1]));
});
