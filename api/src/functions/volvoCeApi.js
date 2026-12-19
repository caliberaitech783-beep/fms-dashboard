const { app } = require("@azure/functions");
require("../lib/loadLocalEnv").loadLocalEnv();
const auth = require("../lib/authStore");
const store = require("../lib/volvo/volvoBackgroundStore");
const { synchronize, key } = require("../lib/volvoCe/sync");

async function handler(request) {
  const origins = (process.env.ALLOWED_ORIGINS || "https://fms.cmll.in").split(",").map(s => s.trim());
  const origin = request.headers.get("origin");
  const headers = {
    "Access-Control-Allow-Origin": origins.includes(origin) ? origin : origins[0],
    "Access-Control-Allow-Headers": "Content-Type,Authorization",
    "Access-Control-Allow-Methods": "GET,OPTIONS",
    "Cache-Control": "private, no-store", Vary: "Origin",
  };
  if (request.method === "OPTIONS") return { status: 204, headers };
  try {
    const token = (request.headers.get("authorization") || "").match(/^Bearer\s+(.+)$/i)?.[1];
    if (!token) return { status: 401, headers };
    const payload = auth.verifyToken(token);
    const actor = await auth.getUser(payload.sub);
    auth.assertTokenForUser(payload, actor);
    if (!["Super Admin", "Management", "Fleet Manager", "MIS User"].includes(actor.role)) return { status: 403, headers };
  } catch { return { status: 401, headers }; }
  try {
    const snapshot = await store.read(key);
    if (!snapshot) return { status: 503, headers };
    const from=request.query.get("from"), to=request.query.get("to");
    const totals=from && to ? await require("../lib/oem/counters").totals("ce",from,to) : null;
    const machines=snapshot.value.map(m=>({...m,period:totals?.get(m.pin) || null}));
    return { status: 200, headers, jsonBody: { machines, syncedAt: snapshot.savedAt } };
  } catch { return { status: 503, headers }; }
}

app.http("volvoCeFleet", { route: "integrations/volvo-ce/vehicles", authLevel: "anonymous", methods: ["GET", "OPTIONS"], handler });
app.timer("volvoCeSync", { schedule: "0 */15 * * * *", runOnStartup: true,
  handler: async (_timer, context) => {
    const last = await store.read(key);
    if (last && Math.floor(Date.now() / 900000) === Math.floor(Date.parse(last.savedAt) / 900000)) return;
    context.log("Volvo CE machines synchronized", await synchronize(store));
    const fleet=await store.read(key);
    await require("../lib/oem/counters").append("ce",fleet.value.map(m=>({id:m.pin,meters:m.meters})));
  },
});
