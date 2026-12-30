// Raw TCP receiver for LiuGong. It has no dependencies, so the server needs only Node.
// Bytes are kept exactly as received: decoding waits until LiuGong confirms the message format.
const net = require("node:net");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const MAX_CHUNK = 60000; // An Azure Table binary property holds at most 64 KiB.

function* split(buffer, size = MAX_CHUNK) {
  for (let at = 0; at < buffer.length; at += size) yield buffer.subarray(at, at + size);
}

// Each chunk becomes one file, written under a temporary name first so an upload never sees half a file.
// Files stay on disk until Azure accepts them, so an outage or restart loses nothing already spooled.
class Spool {
  constructor(directory, maxFiles = 200000) {
    this.directory = directory;
    this.maxFiles = maxFiles;
    this.counter = 0;
    fs.mkdirSync(directory, { recursive: true });
    this.count = this.list().length;
  }
  list() {
    return fs.readdirSync(this.directory).filter(name => name.endsWith(".json")).sort();
  }
  add(record) {
    if (this.count >= this.maxFiles) throw new Error("Spool is full");
    const order = String(this.counter++ % 1e6).padStart(6, "0");
    const name = `${record.receivedAt.replace(/[:.]/g, "-")}_${order}_${randomUUID().slice(0, 8)}`;
    const temporary = path.join(this.directory, `${name}.tmp`);
    fs.writeFileSync(temporary, JSON.stringify({ ...record, id: name }));
    fs.renameSync(temporary, path.join(this.directory, `${name}.json`));
    this.count++;
  }
  read(name) {
    return JSON.parse(fs.readFileSync(path.join(this.directory, name), "utf8"));
  }
  remove(name) {
    fs.unlinkSync(path.join(this.directory, name));
    this.count--;
  }
}

function createReceiver({ spool, log = console, maxConnections = 200, idleMs = 15 * 60000 }) {
  const server = net.createServer(socket => {
    const connection = randomUUID();
    const remote = socket.remoteAddress || "unknown";
    let sequence = 0;
    let bytes = 0;
    log.log(`open ${connection} from ${remote}`);
    socket.setKeepAlive(true, 60000);
    socket.setTimeout(idleMs, () => socket.destroy());
    socket.on("data", data => {
      try {
        for (const chunk of split(data)) {
          spool.add({ receivedAt: new Date().toISOString(), connection, sequence: sequence++, remote, raw: chunk.toString("base64") });
          bytes += chunk.length;
        }
      } catch (error) {
        log.error(`could not store data from ${remote}: ${error.message}`);
        socket.destroy(); // Closing lets the sender know that the data was not kept.
      }
    });
    socket.on("error", error => log.error(`connection ${connection}: ${error.code || error.message}`));
    socket.on("close", () => log.log(`close ${connection}: ${sequence} chunks, ${bytes} bytes`));
  });
  server.maxConnections = maxConnections;
  return server;
}

// Text is a readable preview only. rawBase64 is the exact data.
function toEntity(record) {
  const raw = Buffer.from(record.raw, "base64");
  return {
    PartitionKey: record.receivedAt.slice(0, 10),
    RowKey: record.id,
    receivedAt: record.receivedAt,
    connection: record.connection,
    sequence: record.sequence,
    remote: record.remote,
    bytes: raw.length,
    text: raw.toString("latin1").replace(/[^\x20-\x7e]/g, ".").slice(0, 8000),
    "rawBase64@odata.type": "Edm.Binary",
    rawBase64: record.raw,
  };
}

// The server signs in as itself (managed identity), so no storage key is kept on it.
function createTableWriter({ account, table, fetchImpl = fetch }) {
  let token;
  let expires = 0;
  async function bearer() {
    if (token && Date.now() < expires) return token;
    const url = "http://169.254.169.254/metadata/identity/oauth2/token?api-version=2018-02-01&resource=https%3A%2F%2Fstorage.azure.com%2F";
    const response = await fetchImpl(url, { headers: { Metadata: "true" }, signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`Managed identity sign-in failed (${response.status})`);
    const body = await response.json();
    token = body.access_token;
    expires = Number(body.expires_on) * 1000 - 5 * 60000;
    return token;
  }
  return async record => {
    const response = await fetchImpl(`https://${account}.table.core.windows.net/${table}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${await bearer()}`,
        "Content-Type": "application/json",
        Accept: "application/json;odata=nometadata",
        Prefer: "return-no-content",
        "x-ms-version": "2020-12-06",
        "x-ms-date": new Date().toUTCString(),
      },
      body: JSON.stringify(toEntity(record)),
      signal: AbortSignal.timeout(30000),
    });
    await response.text();
    // 409: an earlier attempt was saved but its answer was lost.
    if (response.ok || response.status === 409) return;
    if (response.status === 401) expires = 0;
    throw new Error(`Azure Table rejected the record (${response.status})`);
  };
}

async function upload(spool, write, { limit = 2000, parallel = 10 } = {}) {
  const names = spool.list().slice(0, limit);
  let sent = 0;
  for (let at = 0; at < names.length; at += parallel) {
    const results = await Promise.allSettled(names.slice(at, at + parallel).map(async name => {
      await write(spool.read(name));
      spool.remove(name);
      sent++;
    }));
    const failed = results.find(result => result.status === "rejected");
    if (failed) throw failed.reason;
  }
  return sent;
}

function main() {
  const port = Number(process.env.PORT || 9000);
  const { STORAGE_ACCOUNT, STORAGE_TABLE = "LiuGongRawMessages", SPOOL_DIR = "/var/lib/liugong-receiver" } = process.env;
  if (!STORAGE_ACCOUNT) throw new Error("STORAGE_ACCOUNT is required");
  const spool = new Spool(SPOOL_DIR);
  const write = createTableWriter({ account: STORAGE_ACCOUNT, table: STORAGE_TABLE });
  createReceiver({ spool }).listen(port, "0.0.0.0", () => console.log(`listening on TCP ${port}`));
  let wait = 2000;
  const tick = async () => {
    try {
      const sent = await upload(spool, write);
      if (sent) console.log(`stored ${sent} records`);
      wait = 2000;
    } catch (error) {
      wait = Math.min(wait * 2, 60000);
      console.error(`${error.message}; ${spool.count} records waiting, retry in ${wait / 1000}s`);
    }
    setTimeout(tick, wait);
  };
  tick();
}

if (require.main === module) main();
module.exports = { Spool, createReceiver, createTableWriter, split, toEntity, upload };
