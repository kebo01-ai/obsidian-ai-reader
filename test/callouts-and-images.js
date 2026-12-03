const assert = require("node:assert/strict");
const {parseHTML} = require("linkedom");

module.exports = async function testCalloutsAndImages(api) {
  const {document, Event} = parseHTML("<html><head></head><body></body></html>");
  const originalDocument = global.document;
  global.document = document;
  const handlers = {}, commands = {}, cleanup = [];
  const file = Object.assign(new api.TFile(), {path:"附件/图 #1.png", extension:"png"});
  const app = {
    workspace: {on(name, handler) { (handlers[name] ||= []).push(handler); }, iterateAllLeaves() {},
      getActiveFile: () => ({path:"笔记.md"})},
    vault: {getName: () => "私人库", adapter:{getResourcePath: () => "app://vault/base/probe.png"},
      getAbstractFileByPath: path => path === file.path ? file : null},
    fileManager: {generateMarkdownLink: () => "![[图 #1.png]]"},
    metadataCache: {getFirstLinkpathDest: () => null},
  };
  const plugin = {app, addCommand(c) {commands[c.id]=c;}, registerEvent(){}, register(fn){cleanup.push(fn);}};
  const prefs = {calloutStyles:[{id:"research",color:"#123456",icon:"book-open"}]};
  const copied = [];
  Object.defineProperty(document, "defaultView", {value:{navigator:{clipboard:{writeText: v => copied.push(v)}}}});
  const items = new Map();
  const menu = {addItem(build) {let name;build({setTitle(s){name=s; return this;},setIcon(){return this;},
    onClick(fn){items.set(name,fn); return this;}});},showAtMouseEvent(){}};
  api.Menu.forEvent = () => menu;
  try {
    api.registerCallouts(plugin, prefs);
    const choose = (lines, end) => {
      const editor = {getCursor: side => side === "from" ? {line:0,ch:0} : end,
        getLine: n => lines[n], getRange: (a,b) => lines.slice(a.line,b.line+1).join("\n"),
        replaceRange(s,a,b) {lines.splice(a.line,b.line-a.line+1,...s.split("\n"));},
        setCursor(pos) {this.cursor=pos;}};
      commands["insert-callout"].editorCallback(editor,{file});
      assert.equal(app.modal.getSuggestions("research").length,1);
      assert.equal(app.modal.getSuggestions("custom-type")[0][0],"custom-type");
      return editor;
    };
    let lines = ["一","","二","以下保留"];
    choose(lines,{line:3,ch:0});app.modal.onChooseSuggestion(["research"]);
    assert.deepEqual(lines,["> [!research]","> 一","> ","> 二","以下保留"]);
    lines=["> [!note|blue]- 标题","> 正文"];choose(lines,{line:0,ch:0});app.modal.onChooseSuggestion(["tip"]);
    assert.deepEqual(lines,["> [!tip|blue]- 标题","> 正文"]);
    lines=[""];const editor=choose(lines,{line:0,ch:0});app.modal.onChooseSuggestion(["note"]);
    assert.deepEqual(editor.cursor,{line:1,ch:2});
    lines=["原文"];choose(lines,{line:0,ch:0});lines[0]="新内容";app.modal.onChooseSuggestion(["tip"]);
    assert.deepEqual(lines,["新内容"]);

    api.registerCalloutStyles(plugin,prefs,async()=>{});
    const popup = parseHTML("<html><head></head><body></body></html>").document;
    const emit = (name,...args) => handlers[name]?.forEach(fn=>fn(...args));
    emit("window-open", null, {document:popup});
    for(const doc of [document,popup]) assert.match(doc.head.textContent,/research.*18, 52, 86.*book-open/);
    emit("window-close", null, {document:popup});assert.equal(popup.head.textContent,"");

    api.registerImageMenu(plugin);
    const rendered=document.createElement("div");rendered.className="markdown-rendered";document.body.append(rendered);
    const image = document.createElement("img");rendered.append(image);
    const click = src => {items.clear();image.setAttribute("src",src);
      image.dispatchEvent(new Event("contextmenu",{bubbles:true,cancelable:true}));};
    click("app://vault/base/"+encodeURI("附件/图 ")+"%231.png?updated=3");
    await items.get("复制图片来源链接")();
    assert.equal(copied.pop(),"obsidian://open?vault="+encodeURIComponent("私人库")+"&file="+encodeURIComponent(file.path));
    await items.get("复制 Markdown 图片嵌入")();assert.equal(copied.pop(),"![[图 #1.png]]");
    click("https://example.org/fig(a).png?a=1");
    await items.get("复制 Markdown 图片嵌入")();assert.equal(copied.pop(),"![](<https://example.org/fig(a).png?a=1>)");
    click("data:image/png,xyz");assert.equal(items.size,0);
    emit("file-menu",menu,file,"file-explorer");assert(items.has("在新标签页打开图片"));
    cleanup.splice(0).forEach(fn => fn());
    click("https://example.org/fig.png");assert.equal(items.size,0);assert.equal(document.head.textContent,"");
    console.log("Callout editing, custom styles, image context menus and window cleanup OK");
  } finally {
    delete api.Menu.forEvent;
    cleanup.forEach(fn => fn());
    if(originalDocument===undefined) delete global.document;else global.document=originalDocument;
  }
};
