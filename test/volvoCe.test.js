const test = require("node:test");
const assert = require("node:assert/strict");
const { getFleetPage } = require("../src/lib/volvoCe/client");
const { synchronize, normalize, refreshFleet } = require("../src/lib/volvoCe/sync");

test("manual and timer refresh share a lease and save meter history before publishing", async () => {
  let lease, saved;
  const events = [];
  const store = {
    get: async () => lease,
    create: async row => { lease = row; return true; },
    replace: async row => { lease = row; return true; },
    write: async (_, rows) => { events.push("publish"); saved = rows; },
  };
  const append = async (make, points) => {
    assert.equal(make, "ce");
    assert.equal(points[0].meters.hours[1], 123);
    events.push("history");
  };
  const page = async () => {
    assert.equal(await refreshFleet(store, append, page), false);
    events.push("fetch");
    return { equipment: [{ equipmentHeader: { pin17: "VCE1" }, cumulativeOperatingHours: { hour: 123 } }] };
  };
  assert.equal(await refreshFleet(store, append, page), true);
  assert.deepEqual(events, ["fetch", "history", "publish"]);
  await assert.rejects(refreshFleet(store, append, async () => { throw Error("offline"); }));
  assert.equal(saved[0].hours, 123);
  assert.equal(lease.until, 0);
  assert.equal(await refreshFleet(store, append, page), true);
});

test("CE sync only publishes complete pages and preserves zero counters", async () => {
  const machine = { equipmentHeader: { pin17: "VCE1" }, cumulativeIdleHours: { hour: 0 },
    cumulativeFuelUsed: { unit: "litre", consumed: 43 }, engineStatus: { running: false } };
  const writes = [];
  const store = { write: async (_, data) => writes.push(data) };
  const page = { equipment: [machine], links: { next: "ignored" } };
  await assert.rejects(synchronize(store, async n => { if (n === 2) throw Error("offline"); return page; }));
  await assert.rejects(synchronize(store, async () => ({ equipment: [] })));
  assert.equal(writes.length, 0);
  assert.equal(await synchronize(store, async n => n === 1 ? page : { equipment: [machine] }), 1);
  assert.equal(writes[0][0].idle, 0);
  assert.equal(writes[0][0].litres, 43);
  assert.equal(writes[0][0].running, false);
  assert.equal(normalize({ ...machine, cumulativeFuelUsed: { unit: "gallon", consumed: 8 } }).litres, null);
});

const env = {
  VOLVO_CE_CLIENT_ID: "idp", VOLVO_CE_CLIENT_SECRET: "secret&+",
  VOLVO_CE_SCOPE: "api://sample/.default",
  VOLVO_CE_API_KEY: "gateway", VOLVO_CE_API_SECRET: "gateway-secret",
};

test("exchanges OAuth credentials and sends the separate gateway pair to Volvo", async () => {
  const calls = [];
  const fleet = await getFleetPage(1, env, async (url, options) => {
    calls.push({ url, ...options });
    return Response.json(calls.length === 1 ? { access_token: "token" } : { equipment: [] });
  });
  assert.deepEqual(fleet.equipment, []);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].body.get("client_secret"), "secret&+");
  assert.equal(calls[0].body.get("scope"), env.VOLVO_CE_SCOPE);
  assert.equal(calls[1].url, "https://api-awe.volvo.com/vce/cs/extendedasset/v2/fleet/1");
  assert.equal(calls[1].headers.Authorization, "Bearer token");
  assert.equal(calls[1].headers["x-gw-client-id"], "gateway");
  assert.equal(calls[1].headers["x-gw-client-secret"], "gateway-secret");
  assert.ok(calls.every(call => call.redirect === "error"));
});

test("rejects missing settings before requesting a token", async () => {
  await assert.rejects(getFleetPage(1, {}), /Missing settings/);
});

test("keeps upstream errors private and identifies the failed stage", async () => {
  await assert.rejects(getFleetPage(1, env, async () => new Response("private", { status: 401 })),
    { message: "Volvo CE OAuth HTTP 401" });
  await assert.rejects(getFleetPage(1, env, async url => url.includes("microsoftonline")
    ? Response.json({ access_token: "token" }) : new Response("private", { status: 403 })),
    { message: "Volvo CE fleet HTTP 403" });
});

test("does not report malformed fleet data as an empty fleet", async () => {
  await assert.rejects(getFleetPage(1, env, async () => Response.json({ access_token: "token" })),
    /Missing Volvo CE equipment array/);
});
