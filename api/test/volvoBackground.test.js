const {test}=require('node:test');const assert=require('node:assert/strict');
const {requestReport,processReportJobs,persistedHistoryClient,collectRecentHistory}=require('../src/lib/volvo/volvoReportJobs');
const {createDistributedGate,cooldownMs}=require('../src/lib/volvo/volvoDistributedGate');
function memory(){const entities=new Map(),values=new Map();let version=0;return {hash:v=>v,async get(p,k){const e=entities.get(p+k);return e?{...e}:null},async create(e){if(entities.has(e.partitionKey+e.rowKey))return false;entities.set(e.partitionKey+e.rowKey,{...e,etag:String(++version)});return true},async replace(e,etag){if(entities.get(e.partitionKey+e.rowKey)?.etag!==etag)return false;entities.set(e.partitionKey+e.rowKey,{...e,etag:String(++version)});return true},async read(k){return values.get(k)||null},async write(k,value){values.set(k,{value,savedAt:new Date().toISOString()})},async jobs(){return [...entities.values()].filter(e=>e.partitionKey==='JOB').map(e=>({...e}))}}}
const query=()=>new URLSearchParams({date:'2026-09-01',shift:'A',site:'Sasti',startTime:'2026-09-01T05:00:00+05:30',stopTime:'2026-09-01T13:00:00+05:30'});
test('report requests enqueue once, worker persists result, subsequent requests only read database',async()=>{const db=memory();assert.equal((await requestReport(query(),db)).status,202);await requestReport(query(),db);assert.equal((await db.jobs()).length,1);let calls=0;await processReportJobs(async()=>{calls++;return {snapshotVersion:1,rows:[{vehicle:'1'}]}},db);assert.equal((await requestReport(query(),db)).status,200);assert.equal(calls,1);await processReportJobs(async()=>{throw Error('must not run')},db);});
test('concurrent workers claim one job and rate limits leave durable retry',async()=>{const db=memory();await requestReport(query(),db);let calls=0;await Promise.all([1,2].map(()=>processReportJobs(async()=>{calls++;throw Object.assign(Error('limited'),{statusCode:429,retryAfterMs:300000})},db)));assert.equal(calls,1);const [job]=await db.jobs();assert.equal(job.status,'queued');assert.ok(job.dueAt>Date.now()+290000);assert.equal(job.leaseUntil,0);});
test('expired worker lease is reclaimed after restart',async()=>{const db=memory();await requestReport(query(),db);const [job]=await db.jobs();await db.replace({...job,status:'running',leaseUntil:1},job.etag);assert.equal((await processReportJobs(async()=>({rows:[]}),db)).completed,1);});
test('successful hourly history is reused after later throttling and by later reports',async()=>{const db=memory();let calls=0,fail=true;const client={async fetchHistoricalVehicleStatuses(o){calls++;if(fail&&o.startTime.includes('01:00'))throw Object.assign(Error('limited'),{statusCode:429});return [{vin:'VIN',createdDateTime:o.startTime,receivedDateTime:o.startTime}];}};const options={startTime:'2026-09-01T00:00:00Z',stopTime:'2026-09-01T02:00:00Z'};await assert.rejects(persistedHistoryClient(client,db).fetchHistoricalVehicleStatuses(options));fail=false;assert.equal((await persistedHistoryClient(client,db).fetchHistoricalVehicleStatuses(options)).length,2);assert.equal(calls,3);await persistedHistoryClient(client,db).fetchHistoricalVehicleStatuses(options);assert.equal(calls,3);});
test('background history cursor advances only after a completed collection',async()=>{const db=memory(),now=Date.parse('2026-09-01T04:00:00Z');await assert.rejects(collectRecentHistory({fetchHistoricalVehicleStatuses:async()=>{throw Error('fail')}},db,now));assert.equal(await db.get('CONTROL','HISTORY_CURSOR'),null);await collectRecentHistory({fetchHistoricalVehicleStatuses:async()=>[]},db,now);assert.equal((await db.get('CONTROL','HISTORY_CURSOR')).through,Date.parse('2026-09-01T03:00:00Z'));});
test('independent request gates share pacing and cooldown state',async()=>{const db=memory();let time=100000,calls=0;const wait=async ms=>{time+=ms};const a=createDistributedGate(db,()=>time,wait),b=createDistributedGate(db,()=>time,wait);await a(async()=>{calls++;return new Response('',{status:200})},'https://example.com');await b(async()=>{calls++;return new Response('',{status:429,headers:{'retry-after':'60'}})},'https://example.com');assert.ok(time>=102000);await assert.rejects(a(async()=>{calls++},'https://example.com'),{statusCode:429});assert.equal(calls,2);});
test('cooldown understands HTTP date and reset timestamp',()=>{const now=Date.parse('2026-09-01T00:00:00Z');assert.equal(cooldownMs(new Response('',{headers:{'retry-after':'Tue, 01 Sep 2026 00:02:00 GMT'}}),now),120000);assert.equal(cooldownMs(new Response('',{headers:{'x-rate-limit-reset':String(now/1000+120)}}),now),120000);});
test('deployed API subtree enables and verifies the collector',()=>{const fs=require('node:fs'),path=require('node:path');const workflow=fs.readFileSync(path.join(__dirname,'../.github/workflows/azure-functionapp-deploy_cmll-fms-api.yml'),'utf8');assert.match(workflow,/AzureWebJobs.volvoReportCollector.Disabled=false/);assert.match(workflow,/node scripts\/verify-volvo-background.js/);});

test('pending shifts expose processing and actual rate-limit reason instead of no data',async()=>{
 const db=memory();const first=await requestReport(query(),db);assert.equal(first.report.processing,true);
 await processReportJobs(async()=>{throw Object.assign(Error('limited'),{statusCode:429,retryAfterMs:60000})},db);
 const pending=await requestReport(query(),db);assert.equal(pending.status,202);assert.match(pending.report.notice,/rate-limited/);assert.match(pending.report.notice,/Next collection attempt/);
});

test('a previous live result stays pending until the requested cutoff is saved', async () => {
  const db = memory();
  const stop = Math.floor(Date.now()/300000)*300000;
  const q = query();
  q.set('startTime', new Date(stop-3600000).toISOString());
  q.set('stopTime', new Date(stop-300000).toISOString());
  await requestReport(q,db);
  await processReportJobs(async()=>({snapshotVersion:1,period:{end:q.get('stopTime')},rows:[{vehicle:'previous'}]}),db);
  q.set('stopTime',new Date(stop).toISOString());
  const pending = await requestReport(q,db);
  assert.equal(pending.report.processing,true);
  assert.equal(pending.report.rows[0].vehicle,'previous');
  await processReportJobs(async()=>({snapshotVersion:1,period:{end:q.get('stopTime')},rows:[{vehicle:'current'}]}),db);
  const ready = await requestReport(q,db);
  assert.equal(ready.report.processing,false);
  assert.equal(ready.report.rows[0].vehicle,'current');
});

test('completed hourly fleet data saved at the boundary avoids additional OEM calls', async()=>{
  const db=memory();
  const end = Date.parse('2026-09-01T12:00:00Z');
  const calls=[];
  db.read=async key=>{calls.push(key); return {value:[],savedAt:new Date(end+1000).toISOString()};};
  const client=persistedHistoryClient({fetchHistoricalVehicleStatuses:async()=>assert.fail('unexpected OEM request')},db);
  await client.fetchHistoricalVehicleStatuses({startTime:new Date(end-3600000).toISOString(),stopTime:new Date(end).toISOString()});
  assert.equal(calls.length,1);
});

test('two VIN lookups share one fleet hour and a site query excludes unrelated events',async()=>{
  const db=memory();
  let reads=0;
  const startTime='2026-09-01T00:00:00.000Z',stopTime='2026-09-01T01:00:00.000Z';
  const vehicles=[{trackerId:'ONE'},{trackerId:'TWO'}];
  db.read=async key=>{
    if(!key.includes(':fleet:')) return null;
    reads++;
    return {savedAt:stopTime,value:['ONE','TWO','OTHER'].map(vin=>({vin,receivedDateTime:startTime}))};
  };
  const client=persistedHistoryClient({},db,vehicles);
  const rows=await Promise.all(vehicles.map(v=>client.fetchHistoricalVehicleStatuses({startTime,stopTime,vin:v.trackerId})));
  assert.equal(reads,1);
  assert.deepEqual(rows.flat().map(r=>r.vin),['ONE','TWO']);
  assert.deepEqual((await client.fetchHistoricalVehicleStatuses({startTime,stopTime})).map(r=>r.vin),['ONE','TWO']);
});

test('past cutoffs share one completed hour without exposing later readings', async()=>{
  const db=memory(), calls=[];
  const startTime='2026-09-01T11:00:00.000Z';
  const client=persistedHistoryClient({async fetchHistoricalVehicleStatuses(options){
    calls.push(options.stopTime);
    return [30,40,50].map(minute=>({vin:'ONE',receivedDateTime:'2026-09-01T11:'+minute+':00.000Z'}));
  }},db);
  for (const [minute,count] of [[35,1],[40,2]]) {
    const events=await client.fetchHistoricalVehicleStatuses({startTime,stopTime:'2026-09-01T11:'+minute+':00Z'});
    assert.equal(events.length,count);
  }
  assert.deepEqual(calls,['2026-09-01T12:00:00.000Z']);
});

test("Sasti requeues results produced by a worker without snapshot support",async()=>{
  const db=memory();
  await requestReport(query(),db);
  await processReportJobs(async()=>({rows:[]}),db);
  assert.equal((await requestReport(query(),db)).status,202);
  await processReportJobs(async()=>({snapshotVersion:1,rows:[]}),db);
  assert.equal((await requestReport(query(),db)).status,200);
});
