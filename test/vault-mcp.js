const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os'), net = require('node:net');
const {once} = require('node:events');
const {Client} = require('@modelcontextprotocol/sdk/client/index.js');
const {StreamableHTTPClientTransport} = require('@modelcontextprotocol/sdk/client/streamableHttp.js');

module.exports = async ({VaultMcp}) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'ai-reader-mcp-'));
  const base = path.join(root,'vault');
  const notes = {'Papers/A.md':'# A\n\n## Finding\norchid\n\n### Detail\ntext\n\n## End\n',
    'Other/B.md':'orchid private','Papers/config/internals.md':'orchid settings','Papers/.hidden.md':'orchid hidden','Home.md':'## Today\norchid root'};
  for (const [name,text] of Object.entries(notes)) {
    await fs.mkdir(path.dirname(path.join(base,name)),{recursive:true}); await fs.writeFile(path.join(base,name),text);
  }
  await fs.symlink(path.join(base,'Other/B.md'),path.join(base,'Papers/alias.md'));
  await fs.symlink(path.join(base,'Other'),path.join(base,'Papers/aliasDir'));
  const paths=[...Object.keys(notes),'Papers/alias.md','Papers/aliasDir/B.md'];
  const app={vault:{configDir:'Papers/config',adapter:{
    getBasePath:()=>base,
    async process(p,update) {
      const file=path.join(base,p), next=update(await fs.readFile(file,'utf8'));
      await fs.writeFile(file,next);
      return next;
    },
    async trashLocal(p) {
      const dest=path.join(base,'.trash',p);
      await fs.mkdir(path.dirname(dest),{recursive:true});
      await fs.rename(path.join(base,p),dest);
    }
  },getFolderByPath:p=>['Papers','Other'].includes(p),
    getFiles:()=>[...paths,'Papers/Example.PDF','Other/Private.pdf','Papers/linked.pdf','Papers/config/Hidden.pdf'].map(path=>({path})),
    getMarkdownFiles:()=>paths.map(path=>({path}))}};
  const report = 'Papers/Example.PDF';
  app.metadataCache = {
    resolvedLinks: {
      'Papers/A.md':{[report]:2, 'Other/B.md':1}, 'Other/B.md':{[report]:1},
      'Papers/alias.md':{[report]:1}, 'Papers/config/internals.md':{[report]:1}
    },
    getCache:()=>({frontmatter:{type:'reading-note'},headings:[{heading:'Finding',level:2,position:{start:{line:2}}}]})
  };
  const prefs=path.join(root,'config');
  // Seed the previous release's digest-only configuration.
  const crypto = require('node:crypto');
  const hash = s => crypto.createHash('sha256').update(s).digest('hex');
  const legacy = 'air_' + crypto.randomBytes(32).toString('hex');
  const prefFile = path.join(prefs, hash(await fs.realpath(base)) + '.json');
  await fs.mkdir(prefs);
  await fs.writeFile(prefFile,JSON.stringify({local:false,remote:false,port:27125,url:'',deviceKey:'',
    grants:[{name:'Legacy',folder:'Other',hash:hash(legacy)}]}));
  let m=new VaultMcp(app,prefs), c;
  try {
    await m.ready(); assert.equal(m.config.local,false);
    const available=net.createServer();available.listen(0,'127.0.0.1');await once(available,'listening');
    const port=available.address().port;await new Promise(r=>available.close(r));
    const options = {local:true,remote:false,port,url:'',deviceKey:''};
    assert.throws(() => m.configure(options, ''), /文件夹/);
    await Promise.all([m.configure(options,'Papers'), m.configure(options,'Papers')]);
    const copied = m.clientConfig('local','json');
    assert.throws(() => m.clientConfig('remote','json'));
    const entry = JSON.parse(copied).mcpServers['ai-reader'];
    const token = entry.headers.Authorization.slice(7);
    assert.match(token,/^air_[a-f0-9]{64}$/);
    assert.ok(m.clientConfig('local','toml').includes(entry.headers.Authorization));
    assert.equal((await fs.stat(prefFile)).mode & 0o777,0o600);
    m.close();m=new VaultMcp(app,prefs);await m.ready();
    const address=new URL('http://127.0.0.1:'+port+'/mcp');
    assert.equal(m.clientConfig('local','json'),copied);
    assert.equal(entry.url,address.href);
    const signal = new AbortController().signal;
    for (let i=0; m.localState !== '已就绪' && i<100; i++) await new Promise(r=>setTimeout(r,20));
    const localProbe = await m.testConnection('local', signal);
    assert.equal(localProbe.state, 'ready', localProbe.text);
    assert.match(localProbe.text, /14 个工具/);
    const key = crypto.randomBytes(32).toString('hex');
    const relay = require('../relay/server.cjs').createRelay(key);
    relay.listen(0, '127.0.0.1');
    await once(relay, 'listening');
    const remote = {...options, remote:true, url:'ws://127.0.0.1:'+relay.address().port+'/device', deviceKey:key};
    try {
      await m.configure(remote, 'Papers');
      for (let i=0; m.remoteState !== '已连接' && i<100; i++) await new Promise(r=>setTimeout(r,20));
      const result = await m.testConnection('remote', signal);
      assert.equal(result.state, 'ready', result.text);
      assert.match(result.text, /14 个工具/);
      assert.equal(m.lastRead, undefined);
      await m.configure(remote, '/', '/');
      const relayConfig = JSON.parse(m.clientConfig('remote','json')).mcpServers['ai-reader'];
      const remoteClient = new Client({name:'remote-fixture',version:'1'});
      await remoteClient.connect(new StreamableHTTPClientTransport(new URL(relayConfig.url),{requestInit:{headers:relayConfig.headers}}));
      try {
        const create = path => remoteClient.callTool({name:'create_note',arguments:{path,content:'relay test'}});
        assert.ok(!(await create('Relay note.md')).isError);
        assert.equal(await fs.readFile(path.join(base,'Relay note.md'),'utf8'),'relay test');
        await m.configure(remote, '/', 'Papers');
        assert.equal((await create('Outside scope.md')).isError,true);
      } finally { await remoteClient.close(); }
      await m.configure({...remote, deviceKey:crypto.randomBytes(32).toString('hex')}, 'Papers');
      for (let i=0; !m.remoteState.includes('认证失败') && i<100; i++) await new Promise(r=>setTimeout(r,20));
      assert.match((await m.testConnection('remote', signal)).text, /503/);
    } finally {
      await m.configure(options, 'Papers');
      await new Promise(r=>relay.close(r));
    }
    const old = new Client({name:'legacy',version:'1'});
    await old.connect(new StreamableHTTPClientTransport(address,{requestInit:{headers:{Authorization:'Bearer '+legacy}}}));
    try {
      assert.ok(!(await old.callTool({name:'read_note',arguments:{path:'Other/B.md'}})).isError);
      assert.equal((await old.callTool({name:'read_note',arguments:{path:'Papers/A.md'}})).isError,true);
    } finally {await old.close();}
    c=new Client({name:'fixture',version:'1'});
    await c.connect(new StreamableHTTPClientTransport(address,{requestInit:{headers:{Authorization:'Bearer '+token}}}));
    const defaultReadTools = [
      'get_document_context','get_project_stats','list_files','list_history','list_locks',
      'list_notes','list_projects','read_agents_md','read_file','read_note','read_section',
      'render_pdf_page','search_files','search_notes'
    ];
    assert.deepEqual((await c.listTools()).tools.map(t=>t.name).sort(),defaultReadTools);
    const schema = (await c.listTools()).tools.find(t=>t.name==='search_notes').inputSchema.properties.mode;
    assert.deepEqual(schema.enum,['all','path']);
    assert.equal(schema.default,'all');
    const tool=(name,args)=>c.callTool({name,arguments:args});
    await fs.writeFile(path.join(base,'Papers/Example.PDF'),'fixture');
    await fs.writeFile(path.join(base,'Other/Private.pdf'),'private fixture');
    await fs.symlink(path.join(base,'Other/Private.pdf'),path.join(base,'Papers/linked.pdf'));
    await m.configure(options,'Papers','',true);
    let destroyed=0;
    globalThis.fixtureLoadPdfJs=()=>({getDocument:()=>({promise:Promise.resolve({numPages:2,
      getPage:async n=>({getTextContent:async()=>({items:n===2?[{str:'a'.repeat(12002),hasEOL:true}]:[]})})}),destroy:async()=>{destroyed++}})});
    try {
      const ctx = async path=>JSON.parse((await tool('get_document_context',{path})).content[0].text);
      assert.deepEqual((await ctx(report)).backlinks,['Papers/A.md']);
      const info=await ctx('Papers/A.md');
      assert.deepEqual(info.links,[report]);
      assert.equal(info.noteType,'reading-note');
      assert.equal(info.outline[0].line,3);
      const byLine=await tool('read_section',{path:'Papers/A.md',line:3});
      assert.equal(JSON.parse(byLine.content[0].text).heading,'Finding');
      assert.equal((await tool('get_document_context',{path:'Papers/alias.md'})).isError,true);
      const pdfs=await tool('list_pdfs',{query:'pdf'});
      assert.deepEqual(JSON.parse(pdfs.content[0].text).paths,['Papers/Example.PDF']);
      for (const path of ['Other/Private.pdf','Papers/linked.pdf','Papers/A.md']) {
        assert.equal((await tool('read_pdf',{path})).isError,true);
      }
      const read = async (page,offset=0) => JSON.parse((await tool('read_pdf',{path:'Papers/Example.PDF',page,offset})).content[0].text);
      assert.equal((await read(1)).hasText,false);
      assert.equal((await read(2)).nextOffset,12000);
      assert.equal((await read(2,12000)).text,'aa');
      assert.equal((await tool('read_pdf',{path:'Papers/Example.PDF',page:3})).isError,true);
      assert.equal(destroyed,4);
      const batch = async args => JSON.parse((await tool('read_pdf',{path:report,...args})).content[0].text);
      const first = await batch({pages:[1,2],maxChars:1000});
      assert.deepEqual(first.pages.map(p=>p.page),[1,2]);
      assert.deepEqual(first.next,{pages:[2],offset:1000});
      assert.equal((await batch(first.next)).pages[0].text.length,11002);
      const pdfHits = JSON.parse((await tool('search_pdf',{path:report,query:'aaaa'})).content[0].text);
      assert.deepEqual(pdfHits.hits.map(h=>h.page),[2]); assert.equal(pdfHits.complete,true);
    } finally { delete globalThis.fixtureLoadPdfJs; }
    await m.configure(options,'Papers');
    assert.equal((await tool('list_pdfs',{})).isError,true);
    assert.equal((await tool('get_document_context',{path:report})).isError,true);
    assert.deepEqual(JSON.parse((await tool('get_document_context',{path:'Papers/A.md'})).content[0].text).links,[]);
    const literature = 'Papers/notes@MiniMax-M4.md';
    for (const name of [...Array.from({length:28},(_,i)=>'Papers/Draw'+i+'.md'), literature]) {
      paths.push(name);
      await fs.writeFile(path.join(base,name),name===literature?'Research summary':'encoded M4 payload');
    }
    for (const query of ['M4','MiniMax_M4','MiniMax M4']) {
      const r = JSON.parse((await tool('search_notes',{query})).content[0].text);
      assert.equal(r.hits[0].path,literature);
    }
    const exact = JSON.parse((await tool('search_notes',{query:'MiniMax_M4',mode:'path'})).content[0].text);
    assert.equal(exact.complete,true);
    assert.equal(exact.hits[0].matchedBy,'filename');
    assert.equal(exact.hits[0].snippet,'');
    const scoped = async args => tool('search_notes',{query:'orchid',folder:'Papers/',...args});
    assert.equal(JSON.parse((await scoped({})).content[0].text).hits[0].matchedBy,'content');
    const pathOnly = await scoped({query:'Papers',mode:'path'});
    const scopedHits = JSON.parse(pathOnly.content[0].text).hits;
    assert.ok(scopedHits.every(h=>h.matchedBy==='path' && !h.path.includes('alias') && !h.path.includes('config')));
    assert.deepEqual(JSON.parse((await scoped({folder:'Other'})).content[0].text).hits,[]);
    assert.equal((await scoped({folder:'Papers/../Other'})).isError,true);
    assert.equal(m.recentCalls.at(-1).outcome,'error');
    const pending = JSON.parse((await tool('search_notes',{query:'unknown private query'})).content[0].text);
    assert.deepEqual([pending.hits,pending.complete,pending.nextCursor,pending.status,pending.total],[[],false,24,'continue_search',null]);
    const end = JSON.parse((await tool('search_notes',{query:'unknown private query',cursor:pending.nextCursor})).content[0].text);
    assert.deepEqual([end.complete,end.nextCursor],[true,null]);
    assert.ok(!JSON.stringify(m.recentCalls).includes('unknown private query'));
    paths.splice(paths.indexOf('Papers/Draw0.md'));
    const payload = 'Papers/Sketch.excalidraw.md';
    paths.push(payload);
    await fs.writeFile(path.join(base,payload),'visible sketch\n```compressed-json\nopaque-marker\n```\n' + 'x'.repeat(180) + 'opaque-marker');
    const json = async (name,args) => JSON.parse((await tool(name,args)).content[0].text);
    assert.deepEqual((await json('search_notes',{query:'opaque-marker'})).hits,[]);
    assert.ok((await json('list_notes',{prefix:'Papers'})).paths.includes(payload));
    const wrong = await tool('read_note',{path:'Papers/Sketch.excalidra.md'});
    assert.ok(wrong.content[0].text.includes(payload));
    paths.pop();
    assert.equal(wrong.structuredContent.code,'not_found');
    for (const path of ['Other/absent.md','Other/B.md','Papers/aliasDir/absent.md'])
      assert.equal((await tool('read_note',{path})).structuredContent.code,'outside_share');
    assert.equal((await tool('read_note',{path:'../A.md'})).structuredContent.code,'bad_path');
    const long = 'a'.repeat(11960)+'\n'+'b'.repeat(150);
    await fs.writeFile(path.join(base,'Papers/Long.md'),long);
    const part = await json('read_note',{path:'Papers/Long.md'});
    assert.equal(part.nextOffset,11961); assert.equal(part.truncated,true);
    assert.equal(part.text+(await json('read_note',{path:'Papers/Long.md',offset:part.nextOffset})).text,long);
    const result=await tool('search_notes',{query:'orchid'});
    assert.deepEqual(JSON.parse(result.content[0].text).hits.map(h=>h.path),['Papers/A.md']);
    for(const forbidden of [...paths.slice(1),'Papers/../Other/B.md','/Papers/A.md']){
      assert.equal((await tool('read_note',{path:forbidden})).isError,true,forbidden);
    }
    const section=JSON.parse((await tool('read_section',{path:'Papers/A.md',heading:'Finding'})).content[0].text);
    assert.equal(section.line,3);assert.ok(section.text.includes('### Detail'));assert.ok(!section.text.includes('## End'));
    await m.configure(options,'/');
    m.close(); m=new VaultMcp(app,prefs); await m.ready();
    assert.equal(m.clientConfig('local','json'),copied);
    assert.deepEqual(JSON.parse((await tool('search_notes',{query:'orchid'})).content[0].text).hits.map(h=>h.path),
      ['Home.md','Other/B.md','Papers/A.md']);
    assert.ok(!(await tool('read_note',{path:'Home.md'})).isError);
    assert.equal(JSON.parse((await tool('read_section',{path:'Home.md',heading:'Today'})).content[0].text).line,1);
    for (const path of ['Papers/.hidden.md','Papers/config/internals.md','Papers/alias.md','Papers/aliasDir/B.md','../Home.md','/Home.md']) {
      assert.equal((await tool('read_note',{path})).isError,true,path);
    }
    assert.throws(()=>m.configure(options,'Papers','Other'),/可写范围/);
    assert.throws(()=>m.configure(options,'Papers','/'),/可写范围/);
    await m.configure(options,'/','Papers');
    assert.match((await m.testConnection('local', signal)).text, /31 个工具/);
    const testPath = 'Papers/new.md';
    const parsed = async (name,args) => {
      const answer = await tool(name,args);
      assert.ok(!answer.isError,answer.content[0].text);
      return JSON.parse(answer.content[0].text);
    };
    const content = '## Top\r\nbase XX XX\r\n## Next\r\nend';
    const created = await parsed('create_note',{path:testPath,content});
    assert.equal((await tool('create_note',{path:testPath,content:'overwrite'})).isError,true);
    for (const blocked of ['Other/new.md','Papers/aliasDir/new.md','Papers/config/new.md','Papers/.hidden.md','../new.md']) {
      assert.equal((await tool('create_note',{path:blocked,content:'outside'})).isError,true,blocked);
    }
    for (const [name,args] of [
      ['append_to_section',{heading:'Top',content:'test'}], ['insert_text',{anchor:'base',position:'after',content:'NEW'}],
      ['delete_text',{text:'base'}], ['replace_text',{anchor:'end',content:'done'}],
      ['delete_section',{heading:'Next'}], ['delete_range',{from_anchor:'base',to_anchor:'end'}], ['trash_note',{}],
    ]) {
      const result = await parsed(name,{path:testPath,etag:created.etag,dry_run:true,...args});
      assert.equal(result.etag,created.etag); assert.equal(result.dry_run,true); assert.ok(result.diff);
      assert.equal(await fs.readFile(path.join(base,testPath),'utf8'),content);
    }
    const createPreview = await parsed('create_note',{path:'Papers/preview.md',content:'draft',dry_run:true});
    assert.equal(createPreview.dry_run,true); await assert.rejects(fs.stat(path.join(base,'Papers/preview.md')));
    const replacement = await parsed('replace_text',{path:testPath,etag:created.etag,anchor:'end',content:'done'});
    assert.equal(replacement.line,4); assert.equal(replacement.snippet,'done');
    assert.equal((await tool('replace_text',{path:testPath,etag:created.etag,anchor:'done',content:'lost'})).isError,true);
    assert.equal(m.recentCalls.at(-1).outcome,'error');
    const baseEdit = {path:testPath,etag:replacement.etag};
    assert.equal((await tool('delete_text',{...baseEdit,text:'XX'})).isError,true);
    const inserted = await parsed('insert_text',{...baseEdit,anchor:'base',position:'before',content:'start '});
    assert.equal((await tool('trash_note',baseEdit)).isError,true);
    const calls = await Promise.all([' A',' B'].map(content=> tool('insert_text',{
      path:testPath,etag:inserted.etag,anchor:'base',position:'after',content
    })));
    assert.equal(calls.filter(r=>!r.isError).length,1);
    const latest = await parsed('read_section',{path:testPath,heading:'Top'});
    const appended = await parsed('append_to_section',{path:testPath,heading:'Top',etag:latest.etag,content:'one\ntwo'});
    const removed = await parsed('delete_text',{path:testPath,etag:appended.etag,text:'start '});
    const finalText = await fs.readFile(path.join(base,testPath),'utf8');
    assert.ok(finalText.includes('one\r\ntwo\r\n## Next'));
    assert.ok(!finalText.includes('start '));
    assert.equal(removed.etag,hash(finalText));
    assert.equal((await tool('trash_note',{path:'Other/B.md',etag:hash(notes['Other/B.md'])})).isError,true);
    await parsed('trash_note',{path:testPath,etag:removed.etag});
    assert.equal(await fs.readFile(path.join(base,'.trash',testPath),'utf8'),finalText);
    await m.configure(options,'/','/');
    m.close(); m=new VaultMcp(app,prefs); await m.ready();
    assert.equal(m.config.share.writeFolder,'/');
    assert.equal(m.clientConfig('local','json'),copied);
    const rootCreated=await parsed('create_note',{path:'At root.md',content:'root'});
    await parsed('trash_note',{path:'At root.md',etag:rootCreated.etag});
    const sibling=await parsed('read_note',{path:'Other/B.md'});
    await parsed('insert_text',{path:'Other/B.md',etag:sibling.etag,anchor:'orchid',position:'after',content:' bloom'});
    for(const path of ['Papers/.hidden.md','Papers/config/blocked.md','Papers/aliasDir/new.md','/.md','/absolute.md','../escape.md','Paper.pdf']){
      assert.equal((await tool('create_note',{path,content:'blocked'})).isError,true,path);
    }
    await m.configure(options,'/');
    assert.deepEqual((await c.listTools()).tools.map(t=>t.name).sort(),defaultReadTools);
    assert.equal((await tool('create_note',{path:'Blocked.md',content:'blocked'})).isError,true);
    await m.configure(options,'Other');
    assert.equal(m.clientConfig('local','json'),copied);
    assert.equal((await tool('read_note',{path:'Papers/A.md'})).isError,true);
    assert.ok(!(await tool('read_note',{path:'Other/B.md'})).isError);
    await m.rotateToken();
    assert.notEqual(m.clientConfig('local','json'),copied);
    await m.revoke(hash(legacy));
    assert.equal((await fetch(address,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:'{}'})).status,401);
    console.log('Vault MCP: SDK, persistence, scoped search and read, symlinks and revocation OK');
  } finally {await c?.close();m.close();await fs.rm(root,{recursive:true,force:true});}
};
