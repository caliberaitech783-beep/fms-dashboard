const { listEquipment } = require("../lib/vehicles/equipmentMasterStore");
const { subscribedFleet } = require("../lib/liugong/roster");
const { app } = require("@azure/functions");
require("../lib/loadLocalEnv").loadLocalEnv();
const auth = require("../lib/authStore");
const live = require("../lib/liugong/live");
const service = require("../lib/liugong/service");
const store = require("../lib/liugong/store");
async function handler(request) {
  const origins = (process.env.ALLOWED_ORIGINS || "https://fms.cmll.in").split(",").map(s => s.trim());
  const origin = request.headers.get("origin");
  const headers = { "Access-Control-Allow-Origin": origins.includes(origin) ? origin : origins[0],
    "Access-Control-Allow-Headers": "Content-Type,Authorization", "Access-Control-Allow-Methods": "GET,OPTIONS",
    "Cache-Control": "private, no-store", Vary: "Origin" };
  if (request.method === "OPTIONS") return { status: 204, headers };
  try {
    const token = (request.headers.get("authorization") || "").match(/^Bearer\s+(.+)$/i)?.[1];
    if (!token) return { status: 401, headers, jsonBody: { message: "Authentication required." } };
    const payload = auth.verifyToken(token), actor = await auth.getUser(payload.sub);
    auth.assertTokenForUser(payload, actor);
    if (!["Super Admin", "Management", "Fleet Manager"].includes(actor.role)) return { status: 403, headers };
    const from = request.query.get("from"), to = request.query.get("to");
    const machines = subscribedFleet(await listEquipment());
    const shift = request.query.get("shift");
    const loaders = request.query.get("group") === "diesel-loaders";
    const fleet = machines.filter(m => loaders ? m.dailyOnly : !m.dailyOnly || (!shift && !from && !to));
    if (loaders && shift) return {status:400,headers,jsonBody:{message:"Diesel loaders support daily reports only."}};
    if (shift) {
      const ranges=live.windows(from,to,shift,request.query.get("start"),request.query.get("stop"));
      return {status:200,headers,jsonBody:await live.report(ranges,fleet)};
    }
    const batches = from || to ? [] : await store.readLive(Date.now()-900000,Date.now());
    const latest = batches.at(-1);
    const status = new Map(latest?.rows.map(row=>[row.serial,row]) || []);
    const vehicles = service.vehicles(fleet).map(vehicle=>{
      const sample = status.get(vehicle.trackerId);
      if (!sample?.rpm || Date.now()-sample.rpm[0]>900000) return vehicle;
      const state = !sample.rpm[1] ? "stopped" : sample.speed?.[0]===sample.rpm[0] && sample.speed[1]===0 ? "idle" : "running";
      return {...vehicle,status:state};
    });
    const jsonBody = from || to ? await service.report(from, to, store, fleet) : { vehicles,
      integration: { id: "liugong-nbi", company: "LiuGong", sourceType: "API",
        status: latest && Date.now() - Date.parse(latest.at) < 30 * 60000 ? "connected" : "delayed",
        lastSyncAt: latest?.at || null, nextSyncAt: null, recordsSyncedToday: latest?.rows.length || 0,
        errorMessage: latest ? null : "Awaiting live readings." } };
    return { status: 200, headers, jsonBody };
  } catch (error) {
    return { status: error.statusCode || 502, headers, jsonBody: { message: "LiuGong data is unavailable. Check authentication and the selected date range." } };
  }
}
app.http("liugongFleet", { route: "integrations/liugong/vehicles", authLevel: "anonymous", methods: ["GET", "OPTIONS"], handler });
app.timer("liugongLiveSync", {schedule:"0 */5 * * * *", runOnStartup:true, useMonitor:true,
  handler:async (_timer,context)=>{
    const counts=await live.collect(subscribedFleet(await listEquipment()).filter(m=>!m.dailyOnly));
    context.log("LiuGong live collection",counts);
  }
});
app.timer("liugongDailySync", { schedule: "0 */10 * * * *", runOnStartup: true,
  handler: async (_timer, context) => { try { context.log("LiuGong sync", await service.synchronize({fleet:subscribedFleet(await listEquipment())})); }
    catch { context.error("LiuGong synchronization failed; previous daily records retained."); } } });
module.exports = { handler };
