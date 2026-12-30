const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const { Spool, createReceiver, createTableWriter, toEntity, upload } = require("../receiver");

const quiet = { log() {}, error() {} };
const directory = () => fs.mkdtempSync(path.join(os.tmpdir(), "liugong-"));

async function send(server, chunks) {
  const socket = net.connect(server.address().port, "127.0.0.1");
  await once(socket, "connect");
  for (const chunk of chunks) socket.write(chunk);
  socket.end();
  socket.resume();
  await once(socket, "close");
}
async function started(spool) {
  const server = createReceiver({ spool, log: quiet });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server;
}
const joined = spool => Buffer.concat(spool.list().map(name => Buffer.from(spool.read(name).raw, "base64")));

test("text and binary bytes are kept exactly and in order", async () => {
  const spool = new Spool(directory());
  const server = await started(spool);
  const binary = Buffer.from([0x7e, 0x00, 0xff, 0x23, 0x23, 0x0a, 0x7e]);
  const long = Buffer.alloc(150000, "A");
  await send(server, [Buffer.from("$SAMPLE,1,2,3\r\n"), binary, long]);
  server.close();
  assert.deepEqual(joined(spool), Buffer.concat([Buffer.from("$SAMPLE,1,2,3\r\n"), binary, long]));
});

test("records stay on disk while Azure is failing and are sent later", async () => {
  const folder = directory();
  const spool = new Spool(folder);
  spool.add({ receivedAt: "2026-12-30T08:00:00.000Z", connection: "c", sequence: 0, remote: "r", raw: "QUJD" });
  await assert.rejects(upload(spool, async () => { throw new Error("down"); }), /down/);
  const restarted = new Spool(folder);
  assert.equal(restarted.count, 1);
  const saved = [];
  assert.equal(await upload(restarted, async record => saved.push(record)), 1);
  assert.equal(saved[0].raw, "QUJD");
  assert.equal(restarted.list().length, 0);
});

test("a full spool closes the connection instead of dropping data silently", async () => {
  const spool = new Spool(directory(), 0);
  const server = await started(spool);
  const socket = net.connect(server.address().port, "127.0.0.1");
  socket.on("error", () => {});
  socket.write("x");
  await once(socket, "close");
  server.close();
  assert.equal(spool.count, 0);
});

test("the table writer signs in once and accepts an already saved record", async () => {
  const calls = [];
  const statuses = [204, 409, 500];
  const write = createTableWriter({ account: "acct", table: "T", fetchImpl: async (url, options) => {
    calls.push({ url, options });
    if (url.startsWith("http://169.254")) return Response.json({ access_token: "t", expires_on: String(Date.now() / 1000 + 3600) });
    return new Response(null, { status: statuses.shift() });
  } });
  const record = { id: "k", receivedAt: "2026-12-30T08:00:00.000Z", connection: "c", sequence: 0, remote: "r", raw: "QUIA" };
  await write(record);
  await write(record);
  await assert.rejects(write(record), /500/);
  assert.equal(calls.length, 4);
  assert.equal(calls[1].url, "https://acct.table.core.windows.net/T");
  assert.equal(toEntity(record).text, "AB.");
  assert.equal(toEntity(record).bytes, 3);
});
