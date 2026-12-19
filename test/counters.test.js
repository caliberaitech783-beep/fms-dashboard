const test=require("node:test");
const assert=require("node:assert/strict");
const {append,totals}=require("../src/lib/oem/counters");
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