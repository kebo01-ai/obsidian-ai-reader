const assert = require("node:assert/strict");
const {appFixture} = require("./conversations");

class Element {
  constructor(o) { this.text = o?.text || ""; this.cls = o?.cls || o; this.style = {}; this.children = []; }
  createEl(tag, o) { const e = new Element(o); e.tag = tag; this.children.push(e); return e; }
  createSpan(o) { return this.createEl("span", o); }
  createDiv(o) { return this.createEl("div", o); }
  setText(s) { this.text = s; }
  querySelector(s) { return this.children.find(c => c.cls === s.slice(1)); }
}
module.exports = async ({ChatHistoryCache, AIReaderView, Annotator, Conversations, parseMarkdownBlocks}) => {
  const original = "# Methods\n\nA sufficiently long experimental observation to test annotation durability.\n\nAn independent second observation serves as a control.\n";
  let note = original;
  const source = {file:{path:"paper.md"},kind:"md",path:"paper.md"}, app = appFixture([source.file]);
  app.vault.process = async (_,fn) => { note = fn(note); };
  const store = new Conversations(app, "ai-reader");
  await store.ready();
  let reply;
  const plugin = {conversations:store, chatStore:new ChatHistoryCache(), settings:{apiKey:"fixture"}, deepRead:true,
    annotator:new Annotator(app), llm:{fmt:()=>"chat",toolTurn:async () => reply(),pushAssistantToolTurn(){},pushToolResults(){}}};
  const view = new AIReaderView({}, plugin);
  view.source = source; view.titleText = new Element(); view.sourceEpoch = 1; view.closed = false;
  for (const key of ["updateSendButton","appendUser","setStatus","scrollLatest"]) view[key] = () => {};
  let bubble;
  view.appendAssistant = () => ({msg:new Element(), bubble:bubble=new Element()});
  view.ensureBlocks = async () => parseMarkdownBlocks(note);
  view.createToolTrace = () => ({append(){}});
  const turn = (...calls) => ({calls:calls.map(([name,args={}],i)=>({id:"call"+i,name,args})),text:""});
  const read = ["read_section",{index:0}], mark = ["highlight",{id:1,category:"result",reason:"controlled observation"}], finish=["finish"];
  const fresh = () => { view.source=source; view.session=store.draft(source.path); return view.session; };
  const records = async item => (await store.messages(item)).at(-1);
  const button = () => bubble.children.find(c=>c.tag==="button");
  const collectWrites = async () => {
    const adapter = app.vault.adapter, write = adapter.write;
    const writes = [];
    adapter.write = async (path, data) => {
      await write(path, data);
      const run = JSON.parse(data).messages.at(-1).annotationRun;
      writes.push([run.status, run.pagesRead, run.applied.length]);
    };
    try { await view.agentAnnotate(); } finally { adapter.write = write; }
    return writes;
  };
  let item = fresh();
  let steps = [turn(read, mark), turn(finish)];
  reply = () => steps.shift();
  assert.deepEqual(await collectWrites(), [["running", 0, 0], ["running", 1, 1], ["completed", 1, 1]]);
  let saved = await records(item);
  assert.equal(saved.annotationRun.status,"completed",saved.content);
  assert.equal(saved.annotationRun.sectionsRead,1);
  assert.equal(saved.annotationRun.applied.length,1);
  const firstUid = saved.annotationRun.applied[0].uid;
  assert.ok(note.includes(firstUid));
  // Reload the on-disk exchange, then exercise the restored handlers only.
  const reload = async () => {
    const messages = await store.messages(item);
    plugin.chatStore.set(item.id,messages);
    view.restoreAnnotationRun(new Element(),bubble=new Element(),source,messages.at(-1));
  };
  await reload(); await button().onclick();
  assert.equal(note,original);
  assert.equal((await records(item)).annotationRun.undone,true);
  note = "A newly prepended paragraph shifts every block ID.\n\n"+note;
  await reload(); await button().onclick();
  saved = await records(item);
  assert.equal(saved.annotationRun.undone,false);
  assert.notEqual(saved.annotationRun.applied[0].uid, firstUid);
  assert.ok(note.includes(saved.annotationRun.applied[0].uid));
  await reload(); await button().onclick();
  assert.ok(!note.includes("data-air"));
  const processNote = app.vault.process;
  app.vault.process = async (...args) => {
    note = note.replace("experimental observation","edited result");
    return processNote(...args);
  };
  await reload(); await button().onclick();
  app.vault.process = processNote;
  assert.equal((await records(item)).annotationRun.undone,true);
  assert.ok(!note.includes("data-air"));

  // An early finish after page one must not label a 180-block paper complete.
  note=Array.from({length:180},(_,i)=>`Experiment ${i} checked its original matched baseline.`).join("\n\n");
  item=fresh(); reply=()=>turn(read,finish);
  await view.agentAnnotate(); saved=await records(item);
  assert.equal(saved.annotationRun.status,"partial");
  assert.equal(saved.annotationRun.sectionsRead,0);
  assert.equal(saved.annotationRun.blocksRead,100);
  assert.equal(saved.annotationRun.blocksTotal,180);
  // A read after the mark is durable even if the page ends partway through one long block.
  note = original + "\n# Appendix\n\n$$\n" + "a + ".repeat(3000) + "b\n$$\n";
  item = fresh();
  steps = [turn(read, mark, ["read_section", {index: 1}]), turn(finish)];
  reply = () => steps.shift();
  assert.deepEqual(await collectWrites(), [
    ["running", 0, 0], ["running", 1, 1], ["running", 2, 1], ["partial", 2, 1],
  ]);
  note=original;
  item=fresh(); reply=()=>{throw Error("HTTP 429");};
  await view.agentAnnotate(); saved=await records(item);
  assert.equal(saved.annotationRun.status,"failed");
  assert.match(saved.content,/429/);
  // A downstream provider failure keeps the preceding on-disk mark recoverable.
  item=fresh(); let turns=0;
  reply=()=>{ if(turns++===0)return turn(read,mark);throw Error("provider offline"); };
  await view.agentAnnotate(); saved=await records(item);
  assert.equal(saved.annotationRun.status,"partial");
  assert.match(saved.content,/provider offline/);
  assert.equal(saved.annotationRun.applied.length,1);
  await reload(); await button().onclick();
  assert.equal(note, original);

  // Switching sessions while an atomic note write is already in flight must
  // keep its eventual UID on the original exchange and leave it undoable.
  item=fresh(); reply=()=>turn(read,mark,finish);
  let releaseWrite, enterWrite;
  const writing = new Promise(resolve=>{enterWrite=resolve;});
  const originalProcess=app.vault.process;
  app.vault.process=async (...args)=>{
    enterWrite();
    await new Promise(resolve=>{releaseWrite=resolve;});
    await originalProcess(...args);
  };
  const writingRun=view.agentAnnotate();
  await writing;
  view.interruptTurn(); view.sourceEpoch++; view.session=store.draft("other.md"); view.streaming=false;
  releaseWrite(); await writingRun;
  saved=await records(item);
  assert.equal(saved.annotationRun.status,"interrupted");
  assert.equal(saved.annotationRun.applied.length,1);
  assert.equal((await store.messages(view.session)).length,0);
  app.vault.process=originalProcess; view.session=item;
  await reload(); await button().onclick(); assert.equal(note,original);

  for (const switched of [false,true]) {
    let pending, entered;
    const requested = new Promise(resolve=>{entered=resolve;});
    item=fresh(); reply=()=>new Promise(resolve=>{pending=resolve;entered();});
    const run=view.agentAnnotate(); await requested;
    if (switched) {
      view.interruptTurn(); view.sourceEpoch++; view.session=store.draft("other.md");
    } else view.stop();
    await run;
    saved=await records(item);
    assert.equal(saved.annotationRun.status,switched?"interrupted":"cancelled");
    pending(turn(read,mark,finish)); await new Promise(resolve=>setImmediate(resolve));
    assert.equal(note,original);
  }
  console.log("Durable annotation runs, source-checked redo, incomplete coverage, provider failure and cancellation OK");
};
