const http = require('node:http');
const https = require('node:https');
const {readFileSync} = require('node:fs');
const {randomUUID, timingSafeEqual, createHash} = require('node:crypto');
const {WebSocketServer, WebSocket} = require('ws');
const {mcpHttp, fail} = require('./http.cjs');

function grantSet(values) {
  if (!Array.isArray(values) || values.length > 256 || values.some(v => typeof v !== 'string' || !/^[a-f0-9]{64}$/.test(v))) throw Error('Invalid grants');
  return new Set(values);
}

function createRelay(deviceKey, tls) {
  if (!/^[0-9a-f]{64}$/.test(deviceKey || '')) throw Error('Set DEVICE_KEY to 32 random bytes in hex');
  const digest = value => createHash('sha256').update(value).digest();
  const expected = digest(deviceKey);
  const pending = new Map();
  let device;
  let grants = new Set();
  const server = (tls ? https : http).createServer({...tls, requestTimeout:90000, headersTimeout:10000}, mcpHttp(request => {
    if (!device || device.readyState !== WebSocket.OPEN) return fail(503, 'Vault offline');
    if (!grants.has(digest(request.token).toString('hex'))) return fail(401, 'Invalid agent credential');
    if (pending.size >= 8) return fail(429, 'Vault busy');
    const id = randomUUID();
    return new Promise(resolve => {
      const timer = setTimeout(() => finish(id, fail(504, 'Vault request timed out')), 85000);
      pending.set(id, {resolve, timer});
      device.send(JSON.stringify({id, request}), error => { if (error) finish(id, fail(503, 'Vault disconnected')); });
    });
  }, undefined, token => {
    if (!device || device.readyState !== WebSocket.OPEN) return fail(503, 'Vault offline');
    if (!grants.has(digest(token).toString('hex'))) return fail(401, 'Invalid agent credential');
  }));
  function finish(id, result) {
    const entry = pending.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    pending.delete(id);
    entry.resolve(result);
  }

  const sockets = new WebSocketServer({noServer:true, maxPayload:16 * 1024 * 1024, perMessageDeflate:false});
  let handshakes = 0;
  server.on('upgrade', (req, socket, head) => {
    if (req.url !== '/device' || req.headers.origin || handshakes >= 4 || sockets.clients.size >= 8) return socket.destroy();
    handshakes++;
    sockets.handleUpgrade(req, socket, head, ws => sockets.emit('connection', ws));
  });
  sockets.on('connection', ws => {
    const timer = setTimeout(() => ws.terminate(), 4000);
    let authenticated = false, alive = true, counted = true;
    const releaseHandshake = () => { if (counted) { counted = false; handshakes = Math.max(0, handshakes - 1); } };
    ws.on('error', () => ws.terminate());
    ws.on('pong', () => { alive = true; });
    const heartbeat = setInterval(() => {
      if (!alive) return ws.terminate();
      alive = false;
      ws.ping();
    }, 15000);
    ws.on('message', raw => {
      try {
        const msg = JSON.parse(raw.toString());
        if (!authenticated) {
          if (typeof msg.key !== 'string' || !timingSafeEqual(expected, digest(msg.key))) return ws.close(1008);
          if (device) return ws.close(1008, 'Device already connected');
          grants = grantSet(msg.grants);
          authenticated = true;
          releaseHandshake();
          device = ws;
          clearTimeout(timer);
          ws.send(JSON.stringify({ready:true}));
          return;
        }
        if (device !== ws) return;
        if (msg.grants) { grants = grantSet(msg.grants); return; }
        if (!pending.has(msg.id)) return;
        if (!Number.isInteger(msg.status) || msg.status < 200 || msg.status > 599 || typeof msg.body !== 'string') return ws.close(1011);
        finish(msg.id, {status:msg.status, body:msg.body});
      } catch { ws.close(authenticated ? 1011 : 1008); }
    });
    ws.on('close', () => {
      releaseHandshake();
      clearTimeout(timer);
      clearInterval(heartbeat);
      if (device !== ws) return;
      device = undefined;
      grants.clear();
      for (const id of pending.keys()) finish(id, fail(503, 'Vault disconnected'));
    });
  });
  server.on('close', () => {
    for (const id of pending.keys()) finish(id, fail(503, 'Relay shutting down'));
    sockets.close();
  });
  return server;
}
module.exports = {createRelay};
if (require.main === module) {
  const {DEVICE_KEY, PORT='8787', BIND_HOST='127.0.0.1'} = process.env;
  const {TLS_CERT_FILE, TLS_KEY_FILE, DEVICE_KEY_FILE} = process.env;
  if (!!TLS_CERT_FILE !== !!TLS_KEY_FILE) throw Error('Set both TLS_CERT_FILE and TLS_KEY_FILE');
  const tls = TLS_CERT_FILE && {cert: readFileSync(TLS_CERT_FILE), key: readFileSync(TLS_KEY_FILE)};
  const key = DEVICE_KEY_FILE ? readFileSync(DEVICE_KEY_FILE, 'utf8').trim() : DEVICE_KEY;
  const srv = createRelay(key, tls).listen(Number(PORT), BIND_HOST, () => console.log('AI-Reader relay listening on port ' + PORT));
  const shutdown = () => { srv.close(() => process.exit(0)); setTimeout(() => process.exit(0), 5000).unref(); };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
