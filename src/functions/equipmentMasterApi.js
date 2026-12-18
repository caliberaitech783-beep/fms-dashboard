const { app } = require("@azure/functions");
const auth = require("../lib/authStore");
const { listVehicles } = require("../lib/vehicles/vehicleStore");
const { normalizeEquipment, mergeEquipment, syncEquipment, equipmentSites } = require("../lib/vehicles/equipmentMaster");
const { reportingEquipment } = require("../lib/liugong/roster");
const { getTable } = require("../lib/vehicles/equipmentMasterStore");
function response(request, status, jsonBody) {
  const origins = (process.env.ALLOWED_ORIGINS || "https://fms.cmll.in").split(",").map(value => value.trim());
  const origin = request.headers.get("origin");
  return { status, jsonBody, headers: {
    "Access-Control-Allow-Origin": origins.includes(origin) ? origin : origins[0],
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS", "Access-Control-Allow-Headers": "Content-Type,Authorization",
    "Cache-Control": "private, no-store", Vary: "Origin",
  } };
}
async function handle(request, context) {
  if (request.method === "OPTIONS") return response(request, 204, null);
  try {
    const token = (request.headers.get("authorization") || "").match(/^Bearer\s+(.+)$/i)?.[1];
    if (!token) return response(request, 401, { message: "Authentication required." });
    const payload = auth.verifyToken(token);
    const actor = auth.assertTokenForUser(payload, await auth.getUser(payload.sub));
    const fleetView = request.method === "GET" && request.params.view === "fleet";
    const sitesOnly = request.method === "GET" && request.params.view === "sites";
    if (fleetView && !["Super Admin", "MIS User", "Management", "Fleet Manager"].includes(actor.role)) return response(request, 403, { message: "Permission denied." });
    if (!sitesOnly && !fleetView && !["Super Admin", "MIS User"].includes(actor.role)) return response(request, 403, { message: "Permission denied." });
    const table = await getTable();
    async function currentRows() {
      const imported = await listVehicles();
      const entities = [];
      for await (const entity of table.listEntities({ queryOptions: { filter: "PartitionKey eq 'EQUIPMENT'" } })) entities.push(entity);
      return { imported, rows: mergeEquipment(imported, entities) };
    }
    async function persist(entities) {
      for (let offset = 0; offset < entities.length; offset += 100) {
        await table.submitTransaction(entities.slice(offset, offset + 100).map(entity => ["upsert", {
          partitionKey: "EQUIPMENT", ...entity, updatedAt: new Date().toISOString(), updatedBy: actor.userId,
        }, "Replace"]));
      }
    }
    if (sitesOnly) {
      const entities = [];
      for await (const entity of table.listEntities({ queryOptions: { filter: "PartitionKey eq 'EQUIPMENT'" } })) entities.push(entity);
      return response(request, 200, { sites: equipmentSites(await listVehicles(), entities) });
    }
    if (request.method === "GET") {
      const { rows } = await currentRows();
      if (fleetView) return response(request,200,{rows:reportingEquipment(rows)});
      const [saved,health] = await Promise.all([
        require("../lib/oem/background").read("last-readings").catch(()=>null),
        require("../lib/liugong/store").loadSnapshot("live-health").catch(()=>null)
      ]);
      const {annotate,withMachineHealth} = require("../lib/vehicles/connection");
      return response(request,200,{rows:withMachineHealth(annotate(rows,saved?.value || {}),health)});
    }
    const body = await request.json().catch(() => null);
    if (body?.action === "previewWorkbook") {
      try {
        const csv = await require("../lib/vehicles/equipmentWorkbook").workbookCsv(body.file);
        return response(request,200,{csv});
      } catch {
        return response(request,400,{message:"Use a plain Excel workbook with the template headers and up to 2,000 rows on the first sheet."});
      }
    }
    if (body?.action === "delete" || body?.action === "sync") {
      const { rows, imported } = await currentRows();
      if (body.action === "sync") {
        const changed = syncEquipment(rows, imported);
        await persist(changed.map(row => ({ rowKey: row.id, recordJson: JSON.stringify(row) })));
        return response(request, 200, { updated: changed.length });
      }
      if (!Array.isArray(body.ids) || !body.ids.length || body.ids.some(id => typeof id !== "string")) return response(request, 400, { message: "Select equipment to delete." });
      const ids = new Set(body.ids);
      const deleting = rows.filter(row => ids.has(row.id));
      // Tombstones prevent imported records reappearing; OEM source data is retained.
      await persist(deleting.map(row => ({ rowKey: row.id, deleted: true })));
      return response(request, 200, { deleted: deleting.length });
    }
    if (!Array.isArray(body?.rows) || !body.rows.length || body.rows.length > 2000) return response(request, 400, { message: "Supply between 1 and 2,000 equipment records." });
    const previous = body.rows.some(row=>!row?.subscription)
      ? new Map((await currentRows()).rows.map(r=>[r.id,r.subscription])) : new Map();
    const rows = body.rows.map(input=>{
      const row = normalizeEquipment(input);
      require("../lib/vehicles/sastiVolvoCorrection").guardImport(row);
      if (!input.subscription && previous.get(row.id)) row.subscription = previous.get(row.id);
      return row;
    });
    if (new Set(rows.map(row => row.id)).size !== rows.length) return response(request, 400, { message: "The import contains duplicate serial numbers." });
    // Equipment Master is the subscribed fleet and site assignment authority.
    for (let offset = 0; offset < rows.length; offset += 100) {
      await table.submitTransaction(rows.slice(offset, offset + 100).map(row => ["upsert", {
        partitionKey: "EQUIPMENT", rowKey: row.id, recordJson: JSON.stringify(row),
        updatedAt: new Date().toISOString(), updatedBy: actor.userId,
      }, "Replace"]));
    }
    return response(request, 200, { saved: rows.length });
  } catch (error) {
    context.error("Equipment master request failed", error.statusCode || "internal");
    return response(request, [400, 401, 403].includes(error.statusCode) ? error.statusCode : 500,
      { message: error.statusCode === 400 ? error.message : "Unable to load or save Equipment Master. Please retry." });
  }
}
app.http("equipmentMaster", { route: "equipment-master/{view?}", authLevel: "anonymous", methods: ["GET", "POST", "OPTIONS"], handler: handle });
