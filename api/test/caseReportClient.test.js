const assert = require("node:assert/strict");
const test = require("node:test");
const { resetCaseEquipmentCache } = require("../src/lib/case/caseClient");
const {
  METRIC_DEFINITIONS,
  aggregateCaseMetrics,
  buildMetricUrl,
  fetchCaseReport,
  lastPageNumber,
  reportExcludedVins,
  splitDateRange,
  validateDateRange,
} = require("../src/lib/case/caseReportClient");

const reportEnv = {
  CASE_BASE_URL: "https://api-data.cnh.com/v1/equipment",
  CASE_CUMULATIVE_OPERATING_HOURS_URL: "https://api-data.cnh.com/v1/Fleet/Equipment/EXAMPLE/CumulativeOperatingHours/2021-04-24T14:55:13Z/2021-04-27T14:55:13Z/1",
  CASE_CUMULATIVE_FUEL_USED_URL: "https://api-data.cnh.com/v1/Fleet/Equipment/EXAMPLE/CumulativeFuelUsed/2021-04-24T14:55:13Z/2021-04-27T14:55:13Z/1",
  CASE_CUMULATIVE_IDLE_HOURS_URL: "https://api-data.cnh.com/v1/Fleet/Equipment/EXAMPLE/CumulativeIdleHours/2021-04-24T14:55:13Z/2021-04-27T14:55:13Z/1",
  CASE_ACCESS_TOKEN: "test-token",
  CASE_SUBSCRIPTION_KEY: "test-subscription",
  CASE_REQUEST_TIMEOUT_MS: "1000",
  CASE_CACHE_SECONDS: "0",
  CASE_REPORT_CACHE_SECONDS: "0",
};

test("builds metric URLs only from the supplied CASE endpoint templates", () => {
  const url = buildMetricUrl(
    reportEnv.CASE_CUMULATIVE_FUEL_USED_URL,
    METRIC_DEFINITIONS.fuel,
    {
      vin: "TEST-VIN",
      from: "2026-06-01T00:00:00Z",
      to: "2026-06-30T23:59:59Z",
      page: 3,
    },
  );
  const parsed = new URL(url);
  assert.equal(
    decodeURIComponent(parsed.pathname),
    "/v1/Fleet/Equipment/TEST-VIN/CumulativeFuelUsed/2026-06-01T00:00:00Z/2026-06-30T23:59:59Z/3",
  );
});

test("aggregates the exact CASE report calculations", () => {
  assert.deepEqual(aggregateCaseMetrics({
    operatingRecords: [{ Hour: 100 }, { Hour: 110 }],
    fuelRecords: [
      { FuelConsumed: 5, FuelUnits: "litre" },
      { FuelConsumed: 15, FuelUnits: "litre" },
    ],
    idleRecords: [{ Hour: 1 }, { Hour: 2 }],
  }), {
    totalFuel: 20,
    averageFuelPerHour: 2.857143,
    workingHours: 7,
    idleHours: 3,
    utilization: 70,
  });
});

test("keeps unavailable CASE metric values null instead of inventing data", () => {
  assert.deepEqual(aggregateCaseMetrics({
    operatingRecords: [],
    fuelRecords: [],
    idleRecords: [],
  }), {
    totalFuel: null,
    averageFuelPerHour: null,
    workingHours: null,
    idleHours: null,
    utilization: null,
  });
});

test("validates and splits CASE report periods into supported upstream windows", () => {
  const period = validateDateRange(
    "2026-06-01T00:00:00Z",
    "2026-07-01T23:59:59Z",
    reportEnv,
  );
  const ranges = splitDateRange(period.from, period.to);
  assert.equal(ranges.length, 2);
  assert.equal(ranges[0].from, "2026-06-01T00:00:00Z");
  assert.equal(ranges[1].to, "2026-07-01T23:59:59Z");
  assert.throws(() => validateDateRange("invalid", period.to, reportEnv));
});

test("accepts only bounded same-origin CASE pagination", () => {
  const template = reportEnv.CASE_CUMULATIVE_FUEL_USED_URL;
  assert.equal(lastPageNumber({ Links: [{
    rel: "last",
    href: "https://api-data.cnh.com/v1/Fleet/Equipment/TEST/CumulativeFuelUsed/start/end/26",
  }] }, template, reportEnv), 26);
  assert.throws(() => lastPageNumber({ Links: [{
    rel: "last",
    href: "https://example.com/v1/Fleet/Equipment/TEST/CumulativeFuelUsed/start/end/2",
  }] }, template, reportEnv));
});

test("only explicitly configured exclusions are applied", () => {
  assert.equal(reportExcludedVins(reportEnv).size, 0);
  assert.deepEqual([...reportExcludedVins({CASE_REPORT_EXCLUDED_VINS:" ex1,EX2 "})],["EX1","EX2"]);
});

test("combines equipment and all three live CASE metric responses", async () => {
  resetCaseEquipmentCache();
  const requested = [];
  const payload = await fetchCaseReport({
    env: reportEnv,
    from: "2026-06-01T00:00:00Z",
    to: "2026-06-01T23:59:59Z",
    force: true,
    fetchImpl: async (url, init) => {
      requested.push({ url, init });
      let response;
      if (url.endsWith("/equipment")) {
        response = { equipment: [
          { vin: "HBZN865CLPAF32704", model: "865C", devices: [] },
          { vin: "HBZN865CCPAF30889", model: "865C", devices: [] },
          { vin: "HBZN865CEPAF30673", model: "865C", devices: [] },
          { vin: "HBZN865CKPAF31559", model: "865C", devices: [] },
          { vin: "HBZN865CPNAF27703", model: "865C", devices: [] },
        ] };
      } else if (url.includes("/CumulativeOperatingHours/")) {
        response = { Links: [], CumulativeOperatingHours: [{ Hour: 100 }, { Hour: 110 }] };
      } else if (url.includes("/CumulativeFuelUsed/")) {
        response = { Links: [], FuelUsed: [{ FuelConsumed: 20, FuelUnits: "litre" }] };
      } else if (url.includes("/CumulativeIdleHours/")) {
        response = { Links: [], CumulativeIdleHours: [{ Hour: 3 }] };
      } else {
        throw new Error("Unexpected CASE URL in test");
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify(response),
      };
    },
  });

  assert.equal(requested.length, 16);
  assert.equal(payload.equipmentCount, 5);
  assert.ok(requested.every(({ init }) => init.headers.Authorization === "Bearer test-token"));
  assert.equal(new Set(payload.rows.map(row=>row.machine)).size,5);
  for (const row of payload.rows) {
    assert.equal(requested.filter(r=>r.url.includes("/"+row.machine+"/")).length,3);
    assert.deepEqual(row, {
      machine: row.machine, model: '865C', operatingHours: 10, totalFuel: 20, averageFuelPerHour: 2.857143,
      workingHours: 7, idleHours: 3, utilization: 70,
    });
  }
});

test("a missing CASE idle series preserves measured fuel without fabricating utilization", async()=>{
  resetCaseEquipmentCache();
  const result=await fetchCaseReport({env:reportEnv,from:"2026-06-01T00:00:00Z",to:"2026-06-01T08:00:00Z",force:true,
    fetchImpl:async url=>{
      const data=url.endsWith("/equipment") ? {equipment:[{vin:"TEST",devices:[]}]} :
        url.includes("CumulativeFuelUsed") ? {FuelUsed:[{FuelConsumed:7,FuelUnits:"litre"}]} :
        url.includes("CumulativeOperatingHours") ? {CumulativeOperatingHours:[{Hour:1},{Hour:3}]} : {};
      return {ok:true,status:200,text:async()=>JSON.stringify(data)};
    }});
  assert.equal(result.rows[0].totalFuel,7);
  assert.equal(result.rows[0].idleHours,null);
  assert.equal(result.rows[0].utilization,null);
  assert.equal(result.rows[0].partial,true);
});

const { withSnapshots } = require("../src/lib/case/caseSnapshot");
test("FieldOps snapshots retain stopped and zero values and isolate per-VIN failures", async () => {
  const equipment = ["A","B","C","D","E","F"].map(vin => ({vin}));
  const {equipment: result} = await withSnapshots({equipment}, {env: reportEnv, fetchImpl: async (url, init) => {
    assert.equal(init.headers.Authorization, "Bearer test-token");
    assert.equal(init.headers["Ocp-Apim-Subscription-Key"], "test-subscription");
    if (url.includes("/EngineCondition/")) return {ok:true, text:async()=>JSON.stringify({EngineStatus:[]})};
    const vin = url.split("/").pop();
    assert.equal(url, "https://api-data.cnh.com/v1/Fleet/Equipment/" + vin);
    if (vin === "B") return { ok:false, status:403 };
    if (vin === "F") throw Error("offline");
    return {ok:true, text:async()=>`<SingleEquipment><Equipment><EquipmentHeader><VIN>${vin==="D"?"X":vin}</VIN></EquipmentHeader>
      <EngineStatus datetime="2026-12-21T10:30:00Z"><Running>${vin==="A"?"false":vin==="E"?"invalid":"1"}</Running></EngineStatus>
      <FuelRemaining><Percent>0</Percent></FuelRemaining></Equipment></SingleEquipment>`};
  }});
  assert.equal(result[0].engine.running,false);
  assert.equal(result[0].engine.at,"2026-12-21T10:30:00.000Z");
  assert.equal(result[0].engine.fuel,0);
  assert.equal(result[1].engine.issue,"Snapshot HTTP 403");
  assert.equal(result[2].engine.running,true);
  assert.equal(result[3].engine.issue,"VIN mismatch");
  assert.equal(result[4].engine.running,null);
  assert.equal(result[5].engine.issue,"Snapshot unavailable");
});

test("G20 reports a denied VIN without erasing other machines", async () => {
  const data = await fetchCaseReport({env:reportEnv,from:"2026-06-01T00:00:00Z",to:"2026-06-01T08:00:00Z",force:true,
    fetchImpl:async url=>{
      if(url.includes("/HBZN865CLPAF32704/")) return {ok:false,status:403};
      if(url.endsWith("/equipment")) return {ok:true,text:async()=>JSON.stringify({equipment:[{vin:"HBZN865CLPAF32704"},{vin:"OTHER"}]})};
      return {ok:true,text:async()=>JSON.stringify({FuelUsed:[{FuelConsumed:7}],CumulativeOperatingHours:[],CumulativeIdleHours:[]})};
    }});
  assert.equal(data.rows[0].totalFuel,null);
  assert.deepEqual(data.rows[0].issues,["hours 403","fuel 403","idle 403"]);
  assert.equal(data.rows[1].totalFuel,7);
});

test("engine history uses the newest valid timestamp even when location is newer", async () => {
  const at = new Date(Date.now()-120000).toISOString();
  const before = new Date(Date.now()-240000).toISOString();
  const location = new Date(Date.now()-10000).toISOString();
  const result = await withSnapshots({equipment:[{vin:"G20"},{vin:"G10"}]}, {env:reportEnv,fetchImpl:async url=>{
    const vin = url.includes("/G20") ? "G20":"G10";
    if (!url.includes("EngineCondition")) return {ok:true,text:async()=>JSON.stringify({
      Equipment:{EquipmentHeader:{VIN:vin},Location:{datetime:location},CumulativeOperatingHours:{Hour:374}}
    })};
    if (vin==="G10") return {ok:true,text:async()=>JSON.stringify({EngineStatus:[]})};
    if (url.endsWith("/2")) return {ok:true,text:async()=>'<EngineStatusMessages><EngineStatus datetime="'+at+'"><Running>false</Running></EngineStatus></EngineStatusMessages>'};
    return {ok:true,text:async()=>JSON.stringify({Links:[{rel:"last",href:"https://api-data.cnh.com/v1/2"}],
      EngineStatus:[{datetime:before,Running:true}]})};
  }});
  const [a,b] = result.equipment;
  assert.equal(a.engine.at,at);
  assert.equal(a.engine.running,false);
  assert.equal(a.engine.hours,374);
  assert.equal(b.engine.at,location);
  assert.equal(b.engine.running,null);
});
