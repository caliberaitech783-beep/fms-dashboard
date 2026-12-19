const assert = require("node:assert/strict");
const { test } = require("node:test");
const { fleet, vehicles, normalizeDaily, summarize, report, rowsFrom } = require("../src/lib/liugong/service");
test("reporting resolves subscribed serials even when master uses local identifiers", () => {
  const { reportingEquipment, subscribedFleet } = require("../src/lib/liugong/roster");
  const master = [
    { equipment:"HP 1", serialNumber:"LOCAL1", location:"Majri OC", oem:"LiuGong" },
    { equipment:"HP-05", serialNumber:"LOCAL5", location:"Majri OC", oem:"Volvo" },
    { equipment:"HP-08", serialNumber:fleet[2].serialNumber, location:"Sasti OC" },
  ];
  const rows = subscribedFleet(master);
  assert.equal(rows.length,28);
  assert.deepEqual(rows.map(row=>row.serialNumber),fleet.map(m=>m.serialNumber));
  assert.equal(rows[0].siteId,"site-wcl-majri-ocm");
  assert.equal(rows[1].siteId,"site-wcl-sasti-ocm");
  assert.equal(reportingEquipment(master).length,29);
  assert.equal(subscribedFleet([]).filter(row=>row.siteId==="site-wcl-gauri-pauni").length,12);
  assert.equal(master[0].serialNumber,"LOCAL1");
});
test("LiuGong registry contains exactly the requested 26 trucks and 2 excavators", () => {
  const rows = vehicles();
  assert.equal(new Set(rows.map(r => r.trackerId)).size, 28);
  assert.equal(rows.filter(r => r.assetCategory === "Truck").length, 26);
  assert.equal(rows.filter(r => r.siteId === "site-wcl-sasti-ocm").length, 16);
  assert.equal(rows.filter(r => r.siteId === "site-wcl-gauri-pauni").length, 12);
  assert.deepEqual(fleet.filter(r => r.productGroup === "Excavator").map(r => r.model), ["965EHD", "975E"]);
});
test("uses daily measurements rather than cumulative counters and keeps missing distinct from zero", () => {
  const row = normalizeDaily({ static: { dateFormate: "2026-09-17", workingHours: 4, jobHours: 3,
    idleTime: 1, oilConsumes: 80, cumulativeOilConsumption: 9000, cumulativeWorkingHours: 700 } });
  assert.equal(summarize([row]).fuelRate, 20);
  assert.equal(summarize([row]).idlePercent, 25);
  assert.equal(summarize([row]).workPercent, 75);
  assert.equal(normalizeDaily({ static: { dateFormate: "2026-09-17", oilConsumes: null } }).fuelLitres, null);
  assert.equal(normalizeDaily({ static: { dateFormate: "2026-09-17", oilConsumes: 0 } }).fuelLitres, 0);
  assert.equal(summarize([]).fuelLitres, null);
});
test("reports retain all machines and select only the requested dates", async () => {
  const daily = normalizeDaily({ static: { dateFormate: "2026-09-17", workingHours: 4, oilConsumes: 80 } });
  const storage = { loadSnapshot: async sn => sn === fleet[0].serialNumber ? { fetchedAt: "2026-09-18T00:00:00Z", payload: { rows: [daily, { ...daily, date: "2026-09-16" }] } } : null };
  const result = await report("2026-09-17", "2026-09-17", storage);
  assert.equal(result.rows.length, 28);
  assert.equal(result.rows[0].fuelLitres, 80);
  assert.equal(result.rows[0].daysReported, 1);
  assert.equal(result.rows[1].fuelLitres, null);
  assert.equal(result.rows[1].daysReported, 0);
  assert.deepEqual(rowsFrom({ data: { data: [daily] } }), [daily]);
});
test("does not calculate a rate from mismatched daily input coverage", () => {
  const a = normalizeDaily({ static: { dateFormate: "2026-09-17", workingHours: 4, oilConsumes: 80 } });
  const b = normalizeDaily({ static: { dateFormate: "2026-09-18", workingHours: 4 } });
  assert.equal(summarize([a,b]).fuelRate, null);
});

test("initial collection backfills two weeks and persists real readings for every machine", async () => {
  const { synchronize } = require("../src/lib/liugong/service");
  const oldKey = process.env.LIUGONG_ACCESS_KEY, oldSecret = process.env.LIUGONG_ACCESS_SECRET;
  process.env.LIUGONG_ACCESS_KEY = "test-key"; process.env.LIUGONG_ACCESS_SECRET = "test-secret";
  const saved = new Map(), requests = [];
  const storage = { loadSnapshot: async sn => saved.get(sn), saveSnapshot: async (sn,payload,metadata) => saved.set(sn,{payload,...metadata}) };
  try {
    const result = await synchronize({ now: new Date("2026-09-18T10:00:00Z"), store: storage, pause: async () => {},
      request: async (path, body) => {
        if (path === "/auth/login") return {data:{access_token:"fixture"}};
        requests.push(body);
        const date = new Date(body.startTime + 19800000).toISOString().slice(0,10);
        return {data:{data:[{static:{dateFormate:date,workingHours:4,oilConsumes:80}}]}};
      } });
    assert.equal(result.updated,28);
    assert.deepEqual(result.failures,[]);
    assert.equal(requests.length,28);
    assert.equal(requests[0].startTime, Date.parse("2026-09-05T00:00:00Z"));
    assert.equal(requests[0].endTime,Date.parse("2026-09-18T10:00:00Z"));
    const reportData = await report("2026-09-05","2026-09-18",storage);
    assert.equal(reportData.rows.filter(row=>row.daysReported>0).length,28);
    assert.equal(reportData.rows[0].fuelLitres,80);
    const refresh = async data => synchronize({
      now: new Date("2026-09-18T11:00:00Z"), fleet:[fleet[0]], store:storage,
      pause:async()=>{}, request:async()=>({data}),
    });
    await refresh([
      {static:{dateFormate:"2026-09-05",workingHours:5,oilConsumes:null}},
      {static:{dateFormate:"2026-09-06",workingHours:0,oilConsumes:0}},
      {static:{dateFormate:"2026-09-07",workingHours:null}},
      {public:{overallUnitSn:"other"},static:{dateFormate:"2026-09-08",workingHours:12}},
    ]);
    const repaired = (await report("2026-09-05","2026-09-18",storage)).rows[0];
    assert.equal(repaired.daysReported,2);
    assert.equal(repaired.engineHours,5);
    assert.equal(repaired.fuelLitres,80);
    assert.equal((await refresh([])).updated,0);
    assert.equal(saved.get(fleet[0].serialNumber).payload.rows.length,2);
  } finally {
    if(oldKey===undefined) delete process.env.LIUGONG_ACCESS_KEY; else process.env.LIUGONG_ACCESS_KEY=oldKey;
    if(oldSecret===undefined) delete process.env.LIUGONG_ACCESS_SECRET; else process.env.LIUGONG_ACCESS_SECRET=oldSecret;
  }
});
test("deployment subtree carries the same LiuGong settings and verification as main", () => {
  const fs = require("node:fs"), path = require("node:path");
  const deployed = fs.readFileSync(path.join(__dirname,"../.github/workflows/azure-functionapp-deploy_cmll-fms-api.yml"),"utf8");
  assert.match(deployed,/LIUGONG_ACCESS_KEY/);
  assert.match(deployed,/LIUGONG_ACCESS_SECRET/);
  assert.match(deployed,/verify-liugong-sync.js/);
});

test("ordinary inventory does not join the LiuGong feed without a subscription",()=>{
  const {subscribedFleet}=require("../src/lib/liugong/roster");
  const machine={serialNumber:"LGIOTHER",equipment:"Unconnected",oem:"LiuGong",location:"Sasti OC",category:"Truck"};
  assert.equal(subscribedFleet([machine]).length,28);
  assert.equal(subscribedFleet([{...machine,subscription:"Subscribed"}]).length,29);
});
