const {test} = require('node:test');
const assert = require('node:assert/strict');
const {randomBytes,createHash} = require('node:crypto');
const {once} = require('node:events');
const {WebSocket} = require('ws');
const {createRelay} = require('./server.cjs');

test('device authentication, correlation, disconnection and reconnection', async () => {
  const key = randomBytes(32).toString('hex');
  const server = createRelay(key);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const addr = '127.0.0.1:' + server.address().port;
  const sockets = [];
  const call = (value, headers={}) => fetch('http://'+addr+'/mcp', {method:'POST',headers:{
    'Content-Type':'application/json', Authorization:'Bearer air_' + 'b'.repeat(64), ...headers
  }, body:JSON.stringify(value)});
  const device = async secret => {
    const ws = new WebSocket('ws://'+addr+'/device');
    sockets.push(ws); await once(ws,'open');
    ws.send(JSON.stringify({key:secret,grants:[createHash('sha256').update('air_'+'b'.repeat(64)).digest('hex')]}));
    return ws;
  };
  try {
    assert.equal((await call({}, {Origin:'https://example.org'})).status,403);
    assert.equal((await call({})).status,503);
    const bad = await device('wrong');
    assert.equal((await once(bad,'close'))[0],1008);
    const ws = await device(key); await once(ws,'message');
    assert.equal((await call({}, {Authorization:'Bearer air_'+'c'.repeat(64)})).status,401);
    const requests = [];
    ws.on('message', bytes => {
      requests.push(JSON.parse(bytes));
      if (requests.length === 2) for (const {id,request} of requests.reverse()) ws.send(JSON.stringify({id,status:200,body:request.body}));
    });
    const results = await Promise.all([1,2].map(async i => (await call(i)).json()));
    assert.deepEqual(results,[1,2]);
    const seen = once(ws,'message');
    const pending = call(3); await seen; ws.close();
    assert.equal((await pending).status,503);
    const replacement = await device(key); assert.equal(JSON.parse((await once(replacement,'message'))[0]).ready,true);
  } finally { for(const ws of sockets) ws.terminate(); server.closeAllConnections(); await new Promise(r=>server.close(r)); }
});
