const test=require("node:test");
const assert=require("node:assert/strict");
const {append,totals}=require("../src/lib/oem/counters");
test("VPC152 joins saved PIN, alternate PIN and chassis without counting replays",async()=>{
  const db=new Map(),store={read:k=>db.get(k),save:(k,value)=>db.set(k,{value})};
  const {pin,alias}=require("../src/lib/volvoCe/excavators.json").find(m=>m.alias);
  const a="2026-09-01T00:00:00Z",b="2026-09-02T00:00:00Z";
  await append("ce",[{id:alias,meters:{litres:[a,100]}},{id:"EC480286791",meters:{litres:[a,100]}},
    {id:pin,meters:{litres:[b,180]}}],store,Date.parse(b));
  const rows=await totals("ce",a,b,store,true);
  assert.equal(rows.size,1);
  assert.equal(rows.get(pin).litres,80);
  assert.equal(rows.get(pin).coverage.fuel.count,2);
  assert.equal((await totals("ce",b,"2026-09-03T00:00:00Z",store,true)).get(pin).litres,null);
});
test("CE aligns midnight meters using adjacent history without adding outside hours to totals",async()=>{
  const db=new Map(),store={read:k=>db.get(k),save:(k,value)=>db.set(k,{value})};
  const at=h=>new Date(Date.parse("2026-09-02T00:00:00Z")+h*3600000).toISOString();
  const save=(h,value,idle,fuel)=>append("ce",[{id:"118",meters:{
    hours:[at(h),value],idle:[at(h),idle],litres:[at(h),fuel]}}],store,Date.parse(at(150)));
  await save(-2,100,0,0);
  await save(0,null,5,100);
  await save(2,102);
  await save(142,222);
  await save(144,null,20,4100);
  await save(146,226);
  const read=async()=> (await totals("ce",at(0),at(144),store,true)).get("118");
  const r=await read();
  assert.deepEqual([r.hours,r.idle,r.litres],[120,15,4000]);
  assert.equal(r.coverage.fuel.hours,123);
  assert.equal(r.coverage.idle.hours,123);
  assert.equal(r.coverage.idle.estimated,true);
  assert.equal((await totals("ce",at(0),at(144),store)).get("118").hours,120);
  await save(80,10);
  assert.equal((await read()).coverage.fuel.hours,null);
});
test("CE leaves rates unavailable for distant engine boundaries",async()=>{
  const t=Date.parse("2026-09-02T00:00:00Z");
  const pts=[[0,"idle",1],[8,"hours",50],[16,"hours",56],[24,"idle",3]]
    .map(([h,k,v])=>["117",k,t+h*3600000,v]);
  const store={read:k=>({value:pts.filter(p=>k.endsWith("-"+Math.floor(p[2]/86400000)))})};
  const row=(await totals("ce",new Date(t),new Date(t+86400000),store,true)).get("117");
  assert.equal(row.coverage.idle.hours,null);
});
test("CE daily counters span shifts, use matching engine hours and retain late readings",async()=>{
  const db=new Map(),store={read:k=>db.get(k),save:(k,value)=>db.set(k,{value})};
  const a="2026-09-01T18:30:00Z",b="2026-09-02T18:30:00Z",c="2026-09-03T02:30:00Z";
  const save=(t,h,i,f)=>append("ce",[{id:"117",meters:{hours:[t,h],idle:[t,i],litres:[t,f]}}],store,Date.parse(c));
  await save(a,100,12,200);
  await save(a,100,12,200);
  await save(b,112,15,440);
  await save(c,115,null,null);
  const row=(await totals("ce",a,c,store,true)).get("117");
  assert.equal(row.hours,15);
  assert.equal(row.idle,3);
  assert.equal(row.litres,240);
  assert.equal(row.coverage.fuel.count,2);
  assert.equal(row.coverage.idle.hours,12);
  assert.equal(row.coverage.fuel.hours,12);
  assert.equal((await totals("ce",b,c,store)).get("117").litres,null);
  await save(c,115,1,2);
  assert.equal((await totals("ce",a,c,store,true)).get("117").litres,null);
});
test("only distinct in-period source times contribute to meter differences",async()=>{
  const db=new Map();
  const store={read:k=>db.get(k),save:(k,value)=>db.set(k,{value})};
  const a="2026-09-01T23:30:00Z",b="2026-09-02T00:30:00Z",now=Date.parse(b);
  const write=(time,km,litres,hours,idle)=>append("test",[{id:"truck",meters:{
    km:[time,km],litres:[time,litres],hours:[time,hours],idle:[time,idle]}}],store,now);
  await write("2026-09-01T22:00:00Z",0,0,0,0);
  await write(a,25,10,7,3);
  await write(a,30,20,9,4);
  assert.equal((await totals("test",a,b,store)).get("truck").km,null);
  await write(b,48,10,8,3.5);
  assert.deepEqual((await totals("test",a,b,store)).get("truck"),{km:23,litres:0,hours:1,idle:0.5});
  await write("2026-09-02T00:10:00Z",8,9,10,4);
  assert.deepEqual((await totals("test",a,b,store)).get("truck"),{km:null,litres:null,hours:null,idle:null});
  assert.equal((await totals("other",a,b,store)).size,0);
});
