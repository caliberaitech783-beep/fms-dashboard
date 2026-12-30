# LiuGong raw data receiver

A small TCP server that keeps every byte LiuGong sends. The FMS Function App only accepts HTTP and HTTPS, so raw TCP needs its own server.

LiuGong → `4.213.215.26:9000` → `receiver.js` → table `LiuGongRawMessages` in the FMS storage account

- Data goes to disk first and is deleted there only after Azure has saved it.
- `rawBase64` is the exact data. `text` is a readable preview.
- One row is one network read. It is not always one LiuGong message, so join rows by `connection` and `sequence` before decoding.
- The server sends no reply to LiuGong. If their protocol needs a login answer or acknowledgement, add it to `receiver.js`.
- Data is not encrypted in transit and senders are not authenticated. Set `allowedSources` to LiuGong's addresses.
- Decoding into FMS readings is not built yet. It needs LiuGong's message format.

## Test and deploy

```
npm test
az deployment group create -g rg-liugong-telemetry -f infra/main.bicep
```

To see the server log, use **Run command** on `vm-liugong-telemetry`: `journalctl -u liugong-receiver -n 50`.
