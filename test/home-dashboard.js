const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");

module.exports = async ({runHomePreviewChecks, readPins, updatePins, validatePin, localEndpoint, probeMcp, probeEndpoint, registerHomeDashboard, parseHomeWidget, serializeHomeWidget, prepareHomeWidgetEdit, PulseIndex, dayNumber, recentAtlasEntries, TFile}) => {
  const note = fs.readFileSync(path.join(__dirname,"../templates/research-home.md"),"utf8");
  runHomePreviewChecks(note);
  assert.equal((note.match(/^`{3}ai-reader-home\npulse\n`{3}$/gm) || []).length, 1);
  assert.equal(parseHomeWidget("studio\n旧的格言").options.subtitle, "旧的格言");
  const opts = {title: "项目 A: 研究", folder: "Research", atlas: false, pulse: false};
  assert.deepEqual(parseHomeWidget(serializeHomeWidget("studio",opts)), {kind:"studio", options:opts});
  assert.throws(() => parseHomeWidget("pulse\nfolder: ../Outside"));
  const repeated = ["```ai-reader-home","pulse","```","","> > ```ai-reader-home","> > pulse","> > ```"].join("\r\n");
  assert.throws(() => prepareHomeWidgetEdit(repeated,"pulse"));
  const apply = prepareHomeWidgetEdit(repeated,"pulse",{lineStart:4,lineEnd:6});
  assert.equal(apply(repeated,"pulse\nfolder: Lab"), repeated.replace("> > pulse","> > pulse\r\n> > folder: Lab"));
  assert.throws(() => apply(repeated.replace("> > pulse","> > atlas"),"pulse\ntitle: Changed"));
  const fence = "```ai-reader-home\npulse\n```";
  const paired = "# A\n" + fence + "\n# B\n" + fence.replace("pulse", "atlas");
  const editFirst = prepareHomeWidgetEdit(paired, "pulse", {lineStart: 1, lineEnd: 3});
  assert.throws(() => editFirst(paired.replace("pulse", "atlas").replace(/atlas(\n```$)/, "pulse$1"), "atlas"));
  assert.throws(() => editFirst("Intro\n" + paired, "pins"));
  assert.equal(editFirst(paired.replace("# A", "# Updated"), "pins"), paired.replace("# A", "# Updated").replace("pulse", "pins"));
  const last = prepareHomeWidgetEdit("# A\n" + fence, "pulse");
  assert.throws(() => last("# A\n" + fence.replace("pulse", "atlas") + "\n" + fence, "pins"));
  assert.equal(editFirst(paired + "\nAfter", "pins"), paired.replace("pulse", "pins") + "\nAfter");
  const now = Date.now(), index = new PulseIndex();
  const files = ["Lab/Nested/notes@MiniMax-M4.md","Lab2/B.md"].map(path => {
    const name = path.split("/").pop();
    return Object.assign(new TFile(), {path, name, basename: name.slice(0, -3), extension: "md", stat: {mtime: now}});
  });
  files.forEach(file => index.updateNote(file));
  index.setConversations(files.map((f,i) => ({id:String(i),updated:now+i,path:f.path})),"1");
  const day = dayNumber(new Date(now)), stats=index.calendar(day,90,"Lab");
  assert.deepEqual([stats.notes,stats.chats,index.resumeFor("Lab").id],[1,1,"0"]);
  const atlasApp={workspace:{getActiveFile:()=>files[1],getLastOpenFiles:()=>files.map(f=>f.path)},vault:{getAbstractFileByPath:path=>files.find(f=>f.path===path)},metadataCache:{getFileCache:()=>({frontmatter:{title:"MiniMax-M4: Scaling Model Intelligence"}})}};
  assert.deepEqual(recentAtlasEntries(atlasApp, {}, "Lab").map(e=>[e.path,e.label]),[[files[0].path,"notes@MiniMax-M4.md"]]);
  const {pins, original} = readPins(note);
  assert.equal(pins.length,3);
  const replacement = [pins[2], validatePin("A [B] _(C)", "https://example.org/wiki/A_(B)")];
  assert.deepEqual(readPins(updatePins(note,original,replacement)).pins,replacement);
  assert.equal(readPins(updatePins(note,original,[])).pins.length,0);
  assert.throws(()=>updatePins(note,original,[pins[0],pins[0]]),/重复/);
  assert.throws(()=>updatePins(note.replace("GitHub","Other"),original,[]),/其他窗口/);
  assert.throws(()=>readPins(note.replace("- [GitHub]","> Intro\n- [GitHub]")),/其他 Markdown/);
  assert.throws(()=>validatePin("x","javascript:void(0)"));
  for (const bad of ["https://example.org/mcp","http://127.0.0.1.evil.net","http://user:pass@localhost","http://localhost/mcp?token=secret"]) {
    assert.throws(()=>localEndpoint(bad));
  }
  assert.equal(localEndpoint("http://[::1]:3333/mcp").hostname,"[::1]");

  const seen=[], probeConnections=[];
  const result={jsonrpc:"2.0",id:1,result:{protocolVersion:"2025-11-25",capabilities:{},
    serverInfo:{name:"fixture",version:"1"}}};
  const server=http.createServer(async(req,res)=>{
    let text="";for await(const part of req)text+=part;
    const body=text?JSON.parse(text):{};
    seen.push([req.method,body.method,req.headers["mcp-session-id"]]);
    if(req.url==="/owned"){
      probeConnections.push(req.socket);
      if(body.method==="notifications/initialized"){res.writeHead(202).end();return;}
      const reply=body.method==="initialize"
        ? {...result,result:{...result.result,serverInfo:{name:"ai-reader",version:"1"}}}
        : {jsonrpc:"2.0",id:2,result:{tools:[{name:"read_note"}]}};
      res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify(reply));return;
    }
    if(req.method==="DELETE"||body.method==="notifications/initialized"){res.writeHead(202).end();return;}
    if(req.url==="/auth"){res.writeHead(401).end();return;}
    if(req.url==="/other"){res.writeHead(200,{"content-type":"text/html"}).end("ok");return;}
    if(req.url==="/slow"){return;}
    if(req.url==="/events"){
      res.writeHead(200,{"content-type":"text/event-stream","mcp-session-id":"test"});
      res.write(": keepalive\r\n\r\n");res.write("event: message\r\ndata: "+JSON.stringify(result)+"\r\n\r\n");return;
    }
    res.writeHead(200,{"content-type":"application/json","mcp-session-id":"test"}).end(JSON.stringify(result));
  });
  await new Promise(r=>server.listen(0,"127.0.0.1",r));
  try {
    const base="http://127.0.0.1:"+server.address().port;
    const owned=await probeEndpoint(new URL(base+"/owned"),new AbortController().signal,{authorization:"Bearer fixture"});
    assert.equal(owned.state,"ready");
    assert.equal(probeConnections.length,3);
    if(http.globalAgent.options.keepAlive) assert.equal(new Set(probeConnections).size,1,"handshake and discovery reuse the same connection");
    for(const route of ["/json","/events"]){
      seen.length=0;
      assert.equal((await probeMcp(base+route,new AbortController().signal)).state,"ready");
      assert.deepEqual(seen,[["POST","initialize",undefined],["POST","notifications/initialized","test"],["DELETE",undefined,"test"]]);
    }
    for (const [locale, phrase] of [["en-US", "Access denied"], ["zh-CN", "访问受限"]]) {
      globalThis.fixtureUILanguage = locale;
      try {
        const response = await probeMcp(base+"/auth",new AbortController().signal);
        assert.equal(response.state, "auth");
        assert.ok(response.text.includes(phrase));
      } finally { delete globalThis.fixtureUILanguage; }
    }
    assert.equal((await probeMcp(base+"/other",new AbortController().signal)).state,"error");
    const cancel=new AbortController();
    const check=probeMcp(base+"/slow",cancel.signal);cancel.abort();assert.equal((await check).state,"error");
  } finally {server.closeAllConnections();await new Promise(r=>server.close(r));}

  let processor, child;
  const file=Object.assign(new TFile(), {path:"Home.md"});
  registerHomeDashboard({manifest:{id:"ai-reader"},app:{vault:{getAbstractFileByPath:()=>file}},registerMarkdownCodeBlockProcessor(lang,fn){
    assert.equal(lang,"ai-reader-home");processor=fn;
  }});
  processor("",{}, {sourcePath:file.path,addChild:c=>child=c});
  assert.ok(child);
  const {document, HTMLElement} = require("linkedom").parseHTML("<html><body></body></html>");
  function create(tag, opts = {}) {
    const el = this.ownerDocument.createElement(tag);
    if (typeof opts === "string") opts = {cls: opts};
    if (opts.cls) el.className = opts.cls;
    if (opts.text) el.textContent = opts.text;
    for (const [k,v] of Object.entries(opts.attr || {})) el.setAttribute(k,v);
    this.append(el);
    return el;
  }
  Object.assign(HTMLElement.prototype, {createEl: create, empty() { this.replaceChildren(); },
    addClass(name) { this.classList.add(name); },
    createDiv(o) { return create.call(this, "div", o); }, createSpan(o) { return create.call(this, "span", o); }});
  for (const embedded of [undefined, false, true]) {
    const root = document.createElement("div");
    const source = serializeHomeWidget("studio", {atlas:false, pulse:embedded});
    processor(source, root, {sourcePath:file.path, addChild(studio) {
      studio.addChild = () => {};
      studio.onload();
    }});
    assert.equal(root.querySelectorAll(".air-studio-activity").length, embedded ? 1 : 0);
  }
  // Read-only Dashboard behind a reverse proxy; hardware and scheduler capacities diverge.
  const rows = [4,8,256,176,8,176].map((cpu,i) => ({
    hostname:'node'+i+'.example.test', ip:'10.0.0.'+i, cpus:[cpu,2],
    gpus:Array(i === 3 || i === 5 ? 8 : 0).fill({}),
    raylet:{state:'ALIVE',isHeadNode:i===0, resourcesTotal:{CPU:i===0 ? 4 : 8}},
  }));
  const requests = [];
  const dashboard = http.createServer((req,res) => {
    requests.push([req.method,req.url]);
    res.end(JSON.stringify({result:true,data:{summary:[...rows,{raylet:{state:'DEAD'}}]}}));
  });
  await new Promise(resolve=>dashboard.listen(0,'127.0.0.1',resolve));
  try {
    const root = document.createElement('div');
    HTMLElement.prototype.setText = function(text) { this.textContent = text; };
    processor('ray\ndashboard: http://127.0.0.1:'+dashboard.address().port+'/ray/',root,{sourcePath:file.path,addChild:x=>x.onload()});
    assert.deepEqual(requests,[]);
    const refresh = root.querySelector('button[aria-label="刷新节点"]');
    await refresh.onclick();
    assert.deepEqual(requests,[['GET','/ray/nodes?view=summary']]);
    const metricRows = () => [...root.querySelectorAll('.air-ray-metric')].map(group => ['dt','dd span','dd small'].map(selector => group.querySelector(selector).textContent));
    assert.deepEqual(metricRows(), [['逻辑 CPU','628','Ray 调度配额 44'],['可见 GPU','16','Ray 调度配额 0']]);
    assert.equal(root.querySelector('.air-ray-node-count').textContent,'6');
    const details = root.querySelector('details');
    details.open = true; details.ontoggle();
    assert.equal(details.querySelectorAll('tbody tr').length,6);
    assert.equal(details.querySelector('.air-ray-node-name').title,'node0.example.test');
    assert.equal(details.querySelectorAll('thead th').length,3);
    delete rows[1].gpus; await refresh.onclick();
    assert.equal(metricRows()[1][1],'未完整上报');
  } finally {dashboard.closeAllConnections(); await new Promise(r=>dashboard.close(r));}
  const shortcuts = document.createElement("div");
  const many = Array.from({length: 7}, (_,i) => validatePin("Site "+i, "https://example.org/"+i));
  const saved = updatePins(note, original, many);
  const region = readPins(saved);
  processor(saved.slice(region.markerStart,region.markerEnd), shortcuts, {sourcePath:file.path});
  assert.equal(shortcuts.querySelectorAll("nav > a").length, 4);
  assert.equal(shortcuts.querySelectorAll("details a").length, 3);
  assert.ok(!shortcuts.querySelector("details").hasAttribute("open"));
  assert.equal(shortcuts.querySelector("details a").getAttribute("href"), many[4].url);
  console.log("Homepage pins, concurrent edits, local MCP JSON/SSE handshakes, cleanup and cancellation OK");
};
