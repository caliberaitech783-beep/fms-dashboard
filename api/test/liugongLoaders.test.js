const assert = require("node:assert/strict");
const test = require("node:test");
const { subscribedFleet } = require("../src/lib/liugong/roster");
const { loaderReading, report } = require("../src/lib/liugong/service");

const master = { equipment:"PL55", serialNumber:"LGI856HZCNN150082", category:"EQUIPMENT",
  location:"Jayant OC", model:"CLG856H", oem:"LiuGong", subscription:"Auto" };
const machines = rows => subscribedFleet(rows).filter(m=>m.dailyOnly);

test("daily loaders require an exact verified serial and respect subscription opt-outs", () => {
  const fleet = machines([master, {...master,serialNumber:"LGI856HZHJN590576"},
    {...master,serialNumber:"LGI856HZCRN550674",subscription:"Not subscribed"}]);
  assert.equal(fleet.length,1);
  assert.equal(fleet[0].productGroup,"Pay Loader");
  assert.equal(fleet[0].electric,false);
  assert.equal(fleet[0].serialNumber,master.serialNumber);
});

test("loader totals keep hours and suppress incomplete fuel, including old zero snapshots", async () => {
  const first = "2026-12-20", second = "2026-12-21";
  const daily = {dateFormate:first, workingHours:20.25, jobHours:11.9, idleTime:8.35, oilConsumes:240};
  for (const override of [{oilConsumes:0},{oilConsumes:null},{cumulativeOilConsumption:0},{cumulativeOilConsumption:32767.5}]) {
    assert.equal(loaderReading({static:{...daily,...override}}).fuelLitres,null);
  }
  const rows = [loaderReading({static:daily})];
  const query = async to => (await report(first,to,{loadSnapshot:async()=>({payload:{rows}})},machines([master]))).rows[0];
  assert.equal((await query(first)).fuelRate,11.85);
  assert.equal((await query(second)).fuelLitres,null);
  rows.push({...rows[0],date:second,fuelLitres:0});
  const partial = await query(second);
  assert.equal(partial.fuelDays,1);
  assert.equal(partial.engineHours,40.5);
  assert.equal(partial.fuelLitres,null);
  assert.equal(partial.fuelRate,null);
});
