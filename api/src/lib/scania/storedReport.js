const { history } = require("../oem/background");
const { validateReportInput } = require("./scaniaVehicleEvaluation");
const { generateScaniaStatusReport } = require("./scaniaStatusReport");
const { listEquipment } = require("../vehicles/equipmentMasterStore");

async function storedReport(body,shiftSummary=false) {
  const allSites = shiftSummary && String(body?.site).trim().toLowerCase() === "all sites";
  const input = allSites ? {...body,site:"Sasti OCM"} : body;
  const period = validateReportInput(input);
  const start = Date.parse(period.startTime), end = Math.min(Date.now(),Date.parse(period.stopTime));
  const result = await history(start,end);
  if (result.processing) return {processing:true, notice:"Scania history is being collected in the background. This page checks automatically."};
  const report = await generateScaniaStatusReport(input,{
    allSites, equipment:await listEquipment(), now:new Date(result.through),
    client:{getVehicleStatuses:async()=>({records:result.records,status:200,endpoint:"FMS database"})}
  });
  report.notice = "Saved Scania readings through "+report.period.end+". "+report.notice;
  if (allSites) report.period.site = "All Scania sites";
  return shiftSummary ? summarize(report) : report;
}

function summarize(report) {
  const rows = report.rows.filter(row=>row.lastUpdatedAt);
  const hours = value => {
    if (!value) return null;
    const [h,m] = value.split(":").map(Number);
    return h+m/60;
  };
  const sum = field => {
    const values = rows.map(field).filter(Number.isFinite);
    return values.length ? Number(values.reduce((a,b)=>a+b,0).toFixed(2)) : null;
  };
  const runningHours = sum(r=>hours(r.engineRunningTime)), idleHours = sum(r=>hours(r.idlingTime));
  const distanceKm = sum(r=>r.distanceDrivenKm), fuelConsumedLitres = sum(r=>r.fuelConsumedLitres);
  const paired = rows.filter(r=>r.distanceDrivenKm != null && r.fuelConsumedLitres != null);
  const fuel = paired.reduce((s,r)=>s+r.fuelConsumedLitres,0);
  const idleBase = sum(r=>r.idlingTime ? hours(r.engineRunningTime) : null);
  return {...report, reportType:"Shift-wise Fuel Report",
    rows:rows.length ? [{shift:report.period.shift,site:report.period.site,vehicles:rows.length,
      distanceKm,fuelConsumedLitres,runningHours,idleHours,
      idlePercentage:idleBase ? Number((idleHours*100/idleBase).toFixed(2)) : null,
      efficiencyKmPerLitre:fuel ? Number((paired.reduce((s,r)=>s+r.distanceDrivenKm,0)/fuel).toFixed(2)) : null,
      trips:null,productionM3:null,coverage:"Measured shift intervals"}] : [],
    meta:{apiStatusCount:report.meta.rawRecordCount,matchedVehicleCount:rows.length,
      vehicleMasterCount:report.rows.length, eventDates:[], emptyReason:rows.length ? null : "No measured shift intervals."}};
}
module.exports = {storedReport,summarize};
