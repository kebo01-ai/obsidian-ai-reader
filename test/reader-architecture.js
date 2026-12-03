const assert = require("node:assert/strict");

module.exports = async ({MarkdownBlocks, buildRetrievedContext, runFormulaNode, createFormulaContext, evaluateInScope, Persist}) => {
  let held, entered, content = "older paragraph", reads = 0, diskReads = 0;
  const started = new Promise(resolve => { entered = resolve; });
  const pause = new Promise(resolve => { held = resolve; });
  const writes = [];
  const file = {path:"A.md",stat:{mtime:5,size:15}};
  const cache = new MarkdownBlocks({async cachedRead() {
    const snapshot = content;
    if (++reads === 1) { entered(); await pause; }
    return snapshot;
  }}, {async loadBlocks(){diskReads++;return null;},async saveBlocks(path,mtime,blocks){writes.push(blocks[0].text);}});
  const old = cache.get(file);
  assert.equal(cache.get(file),old);
  await started;
  // Editor notifications can share a filesystem timestamp and the same byte size.
  content = "newer paragraph";cache.invalidate(file);
  const fresh = await cache.get(file);
  held();
  assert.equal(await old,fresh);
  assert.deepEqual(writes,["newer paragraph"]);
  assert.equal(await cache.get(file),fresh);
  assert.deepEqual([reads,diskReads],[2,1]);
  for (let i=0;i<16;i++) await cache.get({path:i+".md",stat:{mtime:1,size:15}});
  await cache.get(file);assert.equal(reads,19);
  cache.dispose();await assert.rejects(cache.get(file));

  let release, notify; const waiting = new Promise(resolve=>{notify=resolve;});
  const first = new Promise(resolve=>{release=resolve;}); const saved=[];
  const persist = new Persist({vault:{configDir:".obsidian",adapter:{
    exists:async()=>true,write:async(_,text)=>{if(!saved.length){notify();await first;}saved.push(JSON.parse(text).mtime);},
    read:async()=>JSON.stringify({version:2,mtime:2,size:9,blocks:["new"]}),
  }}}, "ai-reader");
  const w1=persist.saveBlocks("doc",1,[],5);await waiting;
  const w2=persist.saveBlocks("doc",2,[],9),reading=persist.loadBlocks("doc",2,9);
  release();await Promise.all([w1,w2]);assert.deepEqual(saved,[1,2]);assert.deepEqual(await reading,["new"]);
  assert.equal(await persist.loadBlocks("doc",2,55),null);

  const blocks=Array.from({length:200},(_,i)=>({id:i,type:"paragraph",line:i,
    text:(i===100?"raremarker strong strong strong":"ordinary strong")+" block"+i}));
  const single=buildRetrievedContext(blocks,"raremarker",100);
  assert.match(single,/raremarker/);assert(single.length<=100);
  assert.match(buildRetrievedContext(blocks,"strong",100),/raremarker/);
  assert.doesNotMatch(buildRetrievedContext(blocks.map(b=>({...b,text:"revision"})),"raremarker",100),/raremarker/);
  const long=[{id:0,line:0,type:"paragraph",text:"padding ".repeat(100)+"raremarker"}];
  const excerpt=buildRetrievedContext(long,"raremarker",60);
  assert(excerpt.includes("raremarker") && excerpt.length<=60);
  const literal=value=>({type:"literal",value});
  const node={type:"operator",operator:"+",args:[literal("1"),{type:"operator",operator:"+",args:[literal("2"),literal("3")]}]};
  assert.equal(Number(runFormulaNode(node,{})),6);
  assert.equal(runFormulaNode({type:"property",name:"name"},{name:"笔记"}),"笔记");
  const math=createFormulaContext();
  math.import({custom: n=>n+1}, {override:true});
  assert.equal(evaluateInScope(math,"custom(x)",new Map([["x",1]])),2);
  assert.equal(evaluateInScope(math,"custom(x)",new Map([["x",7]])),8);
  math.import({custom: n=>n*2}, {override:true});
  assert.equal(evaluateInScope(math,"custom(x)",new Map([["x",7]])),14);
  console.log("Revision races, shared reads, ordered cache writes, ranked retrieval and formula recursion OK");
};
