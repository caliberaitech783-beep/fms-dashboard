const test=require("node:test");
const assert=require("node:assert/strict");
const {recoverSnapshots}=require("../src/lib/volvo/sastiSnapshots");
const vehicles=[{trackerId:"X",vehicleNumber:"V952"}];
const period={shiftStart:"2025-12-17T23:30Z",shiftEnd:"2025-12-18T04:30Z"};
const first={vin:"X",createdDateTime:"2025-12-18T02:03:09Z",totalEngineHours:10,hrTotalVehicleDistance:1000,engineTotalFuelUsed:1000};
const last={...first,createdDateTime:"2025-12-18T04:18:58Z",totalEngineHours:11.418,hrTotalVehicleDistance:17620,engineTotalFuelUsed:29790};
test("basic readings fill only missing trucks and preserve missing analytics", async()=>{
  let saved, calls=0;
  const store={read:async()=>saved,write:async(k,value)=>{saved={value,savedAt:new Date().toISOString()}}};
  const client={fetchHistoricalVehicleStatuses:async o=>{
    calls++; assert.equal(o.contentFilter,"SNAPSHOT");assert.equal(o.vin,"X");
    return [last,first,{...last,vin:"Y"},{...last,createdDateTime:"2025-12-18T05:00Z",totalEngineHours:12}];
  }};
  const rows=[];
  const notices=await recoverSnapshots(client,vehicles,rows,period,store);
  assert.match(notices[0],/partial totals/);
  assert.equal(rows[0].drivingKm,16.62);
  assert.equal(rows[0].fuelLitres,28.79);
  assert.equal(rows[0].totalTime,"1:25");
  assert.equal(rows[0].standstillPercent,null);
  await recoverSnapshots(client,vehicles,rows,period,store);
  await recoverSnapshots(client,vehicles,[],period,store);
  assert.equal(rows.length,1);assert.equal(calls,1);
});
test("single, duplicate, invalid and reset readings never generate totals",async()=>{
  for (const events of [[first],[first,first],[first,{...last,totalEngineHours:20}],[first,{...last,engineTotalFuelUsed:0}],[first,{...last,vin:"Y"}]]) {
    const rows=[];
    const notices=await recoverSnapshots({fetchHistoricalVehicleStatuses:async()=>events},vehicles,rows,period,{read:async()=>null,write:async()=>{}});
    assert.equal(rows.length,0);
    assert.match(notices[0],/one snapshot|inconsistent/);
  }
});

test("snapshot fallback uses Volvo Vehicle API only on the configured Volvo origin", async()=>{
  const {VolvoRfmsClient}=require("../src/lib/volvo/volvoRfmsClient");
  for (const origin of ["https://api.volvotrucks.com","https://example.org"]) {
    const client=new VolvoRfmsClient({baseUrl:origin+"/rfms",username:"test",password:"test"});
    client.request=async(path,query,accept)=>{
      assert.equal(query.contentFilter,"SNAPSHOT");
      if(origin.includes("volvotrucks")){
        assert.equal(path,origin+"/vehicle/vehiclestatuses");
        assert.match(accept,/volvogroup/);
      } else assert.equal(path,"vehiclestatuses");
      return {moreDataAvailable:false,vehicleStatuses:[first,last]};
    };
    const rows=[];
    await recoverSnapshots(client,vehicles,rows,period,{read:async()=>null,write:async()=>{}});
    assert.equal(rows[0].drivingKm,16.62);
  }
});

test("use direct vehicle service for sparse group history on Volvo origin only",async()=>{
  const client={mode:"group-oauth",statusesUrl:"https://api.volvotrucks.com/vehicle/vehiclestatuses",clientId:"test",clientSecret:"test",
    fetchHistoricalVehicleStatuses:async()=>[],fetchFn:async url=>{
      assert.equal(url.origin,"https://api.volvotrucks.com");
      return Response.json({vehicleStatuses:[first,last],moreDataAvailable:false});
    }};
  const rows=[];
  await recoverSnapshots(client,vehicles,rows,period,{read:async()=>null,write:async()=>{}});
  assert.equal(rows[0].drivingKm,16.62);
});
