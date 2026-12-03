const assert = require("node:assert/strict");

module.exports = async function consolidated(api) {
  const commands = {};
  const file = {path:"研究/主题.md",extension:"md"}, other = {path:"资料/参考.md",extension:"md"};
  const tasks = ["- [ ] 阅读摘要", "- [x] 已完成", "> 1. [ ] 下一步"];
  const metadata = {sections:[{type:"table",position:{start:{line:1},end:{line:4}}}],
    links:[{link:"参考#背景",displayText:"背景"}],listItems:[0,2].map(line=>({task:" ",position:{start:{line}}}))};
  let opened;
  const app = {workspace:{on(){},getActiveFile:()=>file,getLeaf:()=>({openFile:(...a)=>opened=a}),openLinkText:(...a)=>opened=a},
    vault:{getMarkdownFiles:()=>[file,other],cachedRead:async f=>{assert.equal(f,file);return tasks.join("\n");}},
    metadataCache:{getFileCache:f=>f===file?metadata:{},getFirstLinkpathDest:()=>other}};
  const plugin={app,registerEvent(){},addCommand(c){commands[c.id]=c;}};
  api.registerMarkdownTables(plugin);
  const before=["标题","项目 | 数值","--- | ---:","A\\|B | -2","中文 | -10","正文"];
  let lines = before.slice(),cursor={line:3,ch:8},writes=0;
  const editor={lineCount:()=>lines.length,getLine:n=>lines[n],getCursor:()=>cursor,
    getRange:(a,b)=>lines.slice(a.line,b.line+1).join("\n"),
    transaction({changes,selection}){const {from,to,text}=changes[0];lines.splice(from.line,to.line-from.line+1,...text.split("\n"));
      cursor=selection.from;writes++;}};
  const run=(name,checking=false)=>commands["table-"+name].editorCheckCallback(checking,editor,{file});
  assert(run("format",true));assert.equal(writes,0);
  run("ascending");assert.match(lines[3],/中文.*-10/);assert.match(lines[4],/A\\\|B.*-2/);assert.equal(cursor.line,4);
  run("up");assert.match(lines[3],/A\\\|B/);assert.equal(cursor.line,3);
  run("left");assert.match(lines[1],/数值.*项目/);assert.equal(lines[0],"标题");assert.equal(lines[5],"正文");
  const snap=lines.slice();run("format");assert.deepEqual(lines,snap);
  cursor={line:0,ch:0};assert.equal(run("format",true),false);
  cursor={line:1,ch:0};metadata.sections[0].type="code";assert.equal(run("format",true),false);

  api.registerReadingNavigation(plugin);
  commands["find-open-tasks"].callback();
  let result=await app.modal.getSuggestions("下一步");assert.equal(result.length,1);
  tasks.unshift("新的一行");await app.modal.onChooseSuggestion(result[0]);assert.equal(opened[1].eState.line,3);
  commands["edit-linked-note-in-window"].checkCallback(false);
  result=await app.modal.getSuggestions("参考");assert.equal(result.length,1);
  await app.modal.onChooseSuggestion(result[0]);assert.deepEqual(opened,["参考#背景",file.path,"window",{state:{mode:"source"},active:true}]);

  const made=[],source={path:"图/例图.png",extension:"png"};
  let size=4,closed=0,dims;
  const doc={defaultView:{createImageBitmap:async()=>({width:8192,height:1024,close(){closed++;}})},
    createElement:()=>({getContext:()=>({drawImage(_bmp,_x,_y,w,h){dims=[w,h];}}),
      toBlob(cb,type){cb(new Blob([new Uint8Array(size)],{type}));}})};
  const vault={readBinary:async()=>new ArrayBuffer(16),adapter:{exists:async path=>path==="图/例图.webp"},
    createBinary:async(path,data)=>made.push([path,data.byteLength])};
  await api.saveWebpCopy({vault},source,doc);assert.deepEqual(made,[["图/例图 (2).webp",4]]);
  assert.deepEqual(dims,[4096,512]);size=26;await api.saveWebpCopy({vault},source,doc);
  assert.equal(made.length,1);assert.equal(closed,2);
  console.log("Advanced table edits, task jumps, linked note windows and WebP copies OK");
};
