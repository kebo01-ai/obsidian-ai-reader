const assert = require("node:assert/strict");
const {parseHTML, DOMParser} = require("linkedom");

module.exports = async function testMedia(api, vaultCards = []) {
  const {document, HTMLElement} = parseHTML("<html><body></body></html>");
  function create(tag, options = {}) {
    const el = this.ownerDocument.createElement(tag);
    if (typeof options === "string") options = {cls: options};
    if (options.cls) el.className = options.cls;
    if (options.value !== undefined) el.setAttribute("value", options.value);
    if (options.text) el.textContent = options.text;
    if (options.href) el.setAttribute("href", options.href);
    for (const [k,v] of Object.entries(options.attr || {})) el.setAttribute(k,v);
    this.appendChild(el);
    return el;
  }
  Object.assign(HTMLElement.prototype, {createEl: create, createSpan(o) { return create.call(this, "span", o); },
    createDiv(o) { return create.call(this, "div", o); }});
  const before = {Image: global.Image, document: global.document, DOMParser: global.DOMParser, fixtureRequestUrl: global.fixtureRequestUrl};
  Object.assign(global, {document, DOMParser, Image: function Image() { return document.createElement("img"); }});
  try {
    const commands = {}, events = {}, prefs = {twitterEmoji:true, cardMenu:true, cardAutoPaste:false};
    let render, preview;
    const plugin = {app:{workspace:{on(name, fn) { events[name] = fn; }}}, addCommand(c) { commands[c.id] = c.editorCallback; },
      registerEvent() {}, registerMarkdownCodeBlockProcessor(type, fn) { assert.equal(type, "cardlink"); render = fn; },
      registerMarkdownPostProcessor(fn) { preview = fn; }};
    api.registerEmojiPicker(plugin, prefs);
    api.registerCardLinks(plugin, prefs);
    let glyph;
    commands["insert-emoji"]({getCursor: () => ({line:0,ch:2}), replaceRange(s) { glyph = s; }, setCursor(pos) { assert.equal(pos.ch, 2+glyph.length); }});
    const modal = plugin.app.modal.modalEl;
    const input = modal.querySelector("input");
    assert.equal(modal.querySelectorAll('[role="option"]').length, 48);
    assert.match(modal.querySelector('[role="option"]').getAttribute("aria-label"), /^📌 /);
    const active = () => input.getAttribute("aria-activedescendant");
    const first = active();
    modal.querySelector('[aria-label="下一页"]').onclick();
    assert.notEqual(active(), first);
    input.value = "no such emoji in this catalog";
    input.oninput();
    assert.equal(active(), null);
    input.value = "rocket";
    input.oninput();
    const rocket = [...modal.querySelectorAll('[role="option"]')].find(x => x.getAttribute("aria-label").startsWith("🚀 "));
    assert.ok(rocket);
    input.onkeydown({key:"Enter", isComposing:true});
    assert.equal(glyph, undefined);
    rocket.onclick();
    assert.equal(glyph, "🚀");
    commands["insert-emoji"]({});
    assert.match(plugin.app.modal.modalEl.querySelector('[role="option"]').getAttribute("aria-label"), /^🚀 /);
    plugin.app.modal.close();
    const para = document.body.createDiv({text:"🚀"});
    preview(para);
    assert.equal(para.querySelector("img").getAttribute("alt"), "🚀");
    assert.match(para.querySelector("img").src, /1f680\.png$/);

    let doc = "https://example.com/post";
    const info = {file: {}}, pos = n => ({line:0,ch:n});
    const editor = {getSelection: () => doc, getCursor: s => pos(s === "from" ? 0 : doc.length), getValue: () => doc,
      getLine: () => doc, replaceRange(s) { doc = s; }};
    global.fixtureRequestUrl = () => ({status:200,text:'<html><head><title>Study: "A"</title><meta property="og:image" content="/cover.png"></head></html>'});
    await commands["convert-link-card"](editor, info);
    assert.match(doc, /^`{3}cardlink/);
    const source = doc.split("\n").slice(1,-2).join("\n");
    const card = document.body.createDiv();
    render(source, card, {sourcePath:"nested/report.md"});
    assert.equal(card.querySelector("strong").textContent, 'Study: "A"');
    assert.equal(card.querySelector("img").src, "https://example.com/cover.png");
    for (const {source, path} of vaultCards) {
      const node = document.body.createDiv();
      render(source, node, {sourcePath:path});
      const data = require("js-yaml").load(source.replace(/^\t+/gm, tabs => " ".repeat(tabs.length)));
      assert.equal(node.querySelector("strong").textContent, String(data.title));
      assert.equal(node.querySelector("a").getAttribute("href"), new URL(data.url).href);
      for (const [key, cls] of [["image","air-card-thumbnail"],["favicon","air-card-favicon"]]) {
        if (data[key]) assert.equal(node.querySelector("." + cls).src, new URL(data[key], data.url).href);
      }
    }
    let prevented = false;
    events["editor-paste"]({preventDefault() { prevented = true; }, clipboardData:{files:[],getData:()=>"https://example.com"}}, editor, info);
    assert.equal(prevented,false);
    doc = "https://example.com";
    let complete;
    global.fixtureRequestUrl = () => new Promise(ok => {complete = ok;});
    const pending = commands["convert-link-card"](editor,info);
    doc = "new draft";
    complete({status:200,text:"<title>Old request</title>"});
    await pending;
    assert.equal(doc,"new draft");
    const adapter = {exists:async()=>true, read:async p=>p.includes("emoji-toolbar")?'{"twitterEmojiActive":true}':'{"showInMenuItem":true,"enhanceDefaultPaste":false}'};
    assert.deepEqual(await api.importEditorPreferences({vault:{configDir:".obsidian",adapter}}),prefs);
  } finally {
    for (const [key,value] of Object.entries(before)) {
      if (value === undefined) delete global[key]; else global[key] = value;
    }
  }
};
