const test=require("node:test");
const assert=require("node:assert/strict");
const {append,totals}=require("../src/lib/oem/counters");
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
