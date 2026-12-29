// Both entrances accept the same stateless MCP HTTP requests. The relay forwards
// only this envelope, never a client-supplied destination, URL or arbitrary headers.
const MAX_BODY = 8 * 1024 * 1024;
const fail = (status, message) => ({status, body: JSON.stringify({jsonrpc:'2.0', id:null, error:{code:-32000, message}})});

function parseMcpQuery(rawUrl) {
  if (rawUrl === '/mcp') return {};
  if (!rawUrl || !rawUrl.startsWith('/mcp?')) return null;
  try {
    const parsed = new URL(rawUrl, 'http://127.0.0.1');
    if (parsed.pathname !== '/mcp') return null;
    const project = parsed.searchParams.get('project') || undefined;
    const author = parsed.searchParams.get('author') || undefined;
    return {
      ...(project && project.length <= 1024 ? {project} : {}),
      ...(author && author.length <= 128 ? {author} : {}),
    };
  } catch { return null; }
}

function mcpHttp(dispatch, localPort, authorize) {
  let active = 0;
  return async (req, res) => {
    function reply(result) {
      if (res.destroyed) return;
      res.writeHead(result.status, {'Content-Type':'application/json', 'Cache-Control':'no-store',
        ...(result.status === 405 ? {Allow:'POST'} : {})});
      res.end(result.body);
    }
    const query = parseMcpQuery(req.url);
    if (!query) return reply(fail(404, 'Unknown endpoint'));
    if (req.headers.origin || (localPort && req.headers.host !== '127.0.0.1:' + localPort)) return reply(fail(403, 'Invalid origin or host'));
    const token = /^Bearer (air_[0-9a-f]{64})$/.exec(req.headers.authorization || '')?.[1];
    if (!token) return reply(fail(401, 'Agent credential required'));
    if (req.method !== 'POST') return reply(fail(405, 'Use POST for stateless MCP'));
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return reply(fail(415, 'Expected application/json'));
    if (Number(req.headers['content-length']) > MAX_BODY) return reply(fail(413, 'Request too large'));
    const denied = authorize?.(token);
    if (denied) return reply(denied);
    if (active >= 16) return reply(fail(429, 'Busy; retry shortly'));
    active++;
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_BODY) { reply(fail(413, 'Request too large')); req.destroy(); return; }
        chunks.push(chunk);
      }
      reply(await dispatch({token, body:Buffer.concat(chunks).toString(), version:req.headers['mcp-protocol-version'],
        accept:req.headers.accept || '', ...query}));
    } catch { reply(fail(503, 'Device unavailable')); }
    finally { active--; }
  };
}
module.exports = {mcpHttp, fail};
