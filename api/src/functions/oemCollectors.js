const { app } = require("@azure/functions");
const jobs = require("../lib/oem/background");
const { getCaseEquipment, caseConfiguration } = require("../lib/case/caseClient");
const { validateDateRange } = require("../lib/case/caseReportClient");
const { getEicherSnapshot, hasEicherConfiguration } = require("../lib/eicher/vecvClient");
const { withSnapshots } = require("../lib/case/caseSnapshot");
const { HOUR } = jobs;

app.timer("scaniaHistoryCollector", {
  schedule:"15 * * * * *", runOnStartup:true, useMonitor:true,
  handler:async (_timer,context)=>{
    if (!process.env.SCANIA_ACCESS_TOKEN && !process.env.SCANIA_CLIENT_ID) return;
    const now = Date.now(), current = Math.floor(now/HOUR)*HOUR;
    const saved = await jobs.read("scania-"+current);
    if (!saved || now-saved.value.end>=270000) await jobs.enqueue("Scania",current);
    // Repair the preceding shift after restarts and close the previous hour.
    if (!saved?.value.completePages || new Date(now).getUTCMinutes()%15===0) {
      for(let hour=current-HOUR;hour>=current-24*HOUR;hour-=HOUR) {
        const previous = await jobs.read("scania-"+hour);
        if (!previous?.value.completePages || previous.value.end<hour+HOUR) await jobs.enqueue("Scania",hour);
      }
    }
    await jobs.drain("Scania",jobs.collectHour,6,context);
  }
});

app.timer("eicherSnapshotCollector", {
  schedule:"30 */5 * * * *", runOnStartup:true, useMonitor:true,
  handler:async ()=>{
    if (!hasEicherConfiguration()) return;
    const {listEquipment}=require("../lib/vehicles/equipmentMasterStore");
    const {key, equipmentSite, equipmentOem}=require("../lib/vehicles/equipmentRoster");
    const subscribedVins=new Set((await listEquipment()).filter(r=>r.subscription!=="Not subscribed"
      && equipmentSite(r) && equipmentOem(r,"Eicher")==="Eicher").map(r=>key(r.serialNumber)).filter(Boolean));
    const result = await getEicherSnapshot({force:true,subscribedVins});
    if (!result.meta?.lastSuccessfulUpdate || !result.telemetry?.length) throw Error("Eicher readings unavailable");
    await jobs.save("eicher",result);
    await require("../lib/oem/counters").append("eicher",result.telemetry.map(r=>({id:r.trackerId,meters:r.rawMetrics?.meters})));
  }
});

app.timer("caseMetricsCollector", {
  schedule:"35 * * * * *", runOnStartup:true, useMonitor:true,
  handler:async (_timer,context)=>{
    const config = caseConfiguration();
    if (!config.baseUrl || !config.accessToken || !config.subscriptionKey) return;
    const saved = await jobs.read("case-equipment");
    const now = Date.now();
    if (!saved || now-Date.parse(saved.savedAt)>270000) {
      const equipment = await getCaseEquipment({force:true});
      if (equipment.equipment.length) await jobs.save("case-equipment", await withSnapshots(equipment));
      const local = now+5.5*HOUR;
      const midnight = Math.floor(local/(24*HOUR))*24*HOUR-5.5*HOUR;
      // Finalize the preceding IST day after midnight, including the last collection interval.
      await jobs.caseReport(validateDateRange(midnight-24*HOUR,midnight-1000)).catch(()=>context.warn("CASE prior day pending retry"));
      const shift = Math.floor((local-5*HOUR)/(8*HOUR))*8*HOUR-0.5*HOUR;
      for(const [start,end] of [[midnight,midnight+24*HOUR-1000],[shift,shift+8*HOUR]]) {
        await jobs.enqueue("CASE",validateDateRange(start,end)).catch(()=>context.warn("CASE period pending retry"));
      }
    }
    await jobs.drain("CASE",jobs.collectCase,2,context);
  }
});

app.timer("equipmentReadingIndex", {
  schedule:"50 */5 * * * *", runOnStartup:true, useMonitor:true,
  handler:async ()=>{
    const rows = await require("../lib/vehicles/equipmentMasterStore").listEquipment();
    await require("../lib/vehicles/connection").collectConnections(rows);
  }
});
