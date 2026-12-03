// Mount the real ItemView with Obsidian's element helpers and an offline provider.
const assert = require("node:assert/strict");
const {parseHTML, NodeFilter} = require("linkedom");
const tick = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return {promise, resolve, reject};
}

module.exports = async function chatTests({AIReaderView, httpStreamLines, Conversations}) {
  const {document, HTMLElement} = parseHTML("<html><body></body></html>");
  function create(tag, options = {}) {
    const el = this.ownerDocument.createElement(tag);
    if (typeof options === "string") options = {cls: options};
    if (options.cls) el.className = options.cls;
    if (options.text) el.textContent = options.text;
    this.appendChild(el);
    return el;
  }
  Object.assign(HTMLElement.prototype, {
    createEl: create,
    createDiv(o) { return create.call(this, "div", o); },
    createSpan(o) { return create.call(this, "span", o); },
    empty() { this.replaceChildren(); },
    addClass(name) { this.classList.add(name); },
    removeClass(name) { this.classList.remove(name); },
    toggleClass(name, on) { this.classList.toggle(name, on); },
    setText(text) { this.textContent = text; },
    setAttr(name, val) { this.setAttribute(name, val); },
  });
  const old = Object.fromEntries(["document", "NodeFilter", "createDiv"].map(key => [key, globalThis[key]]));
  Object.assign(globalThis, {document, NodeFilter, createDiv(cls) { const el = document.createElement("div"); el.className = cls; return el; }});
  try {
    const file = name => ({name: name + ".md", extension: "md", basename: name, path: name + ".md", stat: {mtime: 1}});
    const a = file("Alpha"), b = file("Beta");
    let active = a;
    const app = require("./conversations").appFixture([a, b]);
    const plugin = {
      conversations: new Conversations(app, "fixture"),
      settings: {apiKey: "fixture", model: "fixture"}, chatStore: new Map(), markdownBlocks: {get: async () => [{id: 0, type: "paragraph", text: "source sentence", startOffset: 0, endOffset: 15}]},
      drafts: new Map(), histSummary: new Map(), llm: {fmt: () => "chat", systemPrompt: text => text},
      persist: {loadChat: async () => [], saveChat: async () => {}, loadBlocks: async () => [
        {id: 0, type: "paragraph", text: "source sentence", startOffset: 0, endOffset: 15},
      ]},
    };
    const view = new AIReaderView({}, plugin);
    view.contentEl = document.body.createDiv();
    view.registerEvent = () => {};
    const workspaceEvents = new Map();
    view.app = {...app, workspace: {getActiveFile: () => active, on(name, listener) { workspaceEvents.set(name, listener); }, getActiveViewOfType: () => active && {file: active},
      getMostRecentLeaf: () => null, iterateAllLeaves() {}}, vault: {...app.vault, on() {}}};
    const el = selector => view.contentEl.querySelector(selector);
    const type = text => { const input = el("textarea"); input.value = text; input.oninput(); };
    const key = opts => {
      const event = {key: "Enter", preventDefault() { this.handled = true; }, ...opts};
      el("textarea").onkeydown(event);
      return event.handled;
    };
    await view.onOpen();
    // A floating host status bar may be added after the reader is opened.
    const bar = document.body.createDiv("status-bar");
    const dock = el(".air-dock");
    const bounds = (left, top, width, height) => ({left, top, width, height, right: left + width, bottom: top + height});
    let barBounds = bounds(420, 570, 380, 30);
    bar.getBoundingClientRect = () => barBounds;
    view.contentEl.getBoundingClientRect = () => bounds(500, 0, 300, 600);
    Object.defineProperty(dock, "offsetHeight", {value: 100});
    const win = document.defaultView;
    const originalComputedStyle = win.getComputedStyle;
    win.getComputedStyle = () => ({visibility: "visible"});
    try {
      const refreshLayout = workspaceEvents.get("layout-change");
      const inset = () => dock.style.getPropertyValue("--air-status-inset") || "";
      refreshLayout();
      assert.equal(inset(), "30px");
      barBounds = bounds(420, 546, 380, 54);
      refreshLayout();
      assert.equal(inset(), "54px");
      for (const outside of [bounds(0, 570, 500, 30), bounds(420, 600, 380, 30)]) {
        barBounds = outside;
        refreshLayout();
        assert.equal(inset(), "");
      }
      bar.remove();
      refreshLayout();
      assert.equal(inset(), "");
    } finally {
      if (originalComputedStyle) win.getComputedStyle = originalComputedStyle;
      else delete win.getComputedStyle;
    }
    assert.equal(el(".air-source-name").textContent, "Alpha");
    const sourceLeaf = {view: {file: a}};
    let revealedLeaf, focusedLeaf;
    view.app.workspace.getLeavesOfType = type => type === "markdown" ? [sourceLeaf] : [];
    view.app.workspace.revealLeaf = async leaf => { revealedLeaf = leaf; };
    view.app.workspace.setActiveLeaf = (leaf, opts) => { if (opts.focus) focusedLeaf = leaf; };
    await el("button.air-source").onclick();
    assert.equal(revealedLeaf, sourceLeaf, "the source chip returns to the existing document tab");
    assert.equal(focusedLeaf, sourceLeaf, "document commands act on the source after it is revealed");
    assert.equal(view.activePath(), a.path);
    assert.equal(view.contentEl.querySelectorAll(".air-starter").length, 3);
    assert.ok(el(".air-send").disabled);
    type("为什么");
    view.quoteIntoComposer("原文 A");
    assert.equal(key({isComposing: true}), undefined);
    assert.equal(key({keyCode: 229}), undefined);
    assert.equal(key({shiftKey: true}), undefined);
    assert.equal(el("textarea").value, "为什么");
    const original = plugin.conversations.lastId;
    active = b;
    await workspaceEvents.get("file-open")();
    assert.equal(view.activePath(), a.path);
    assert.equal(el("textarea").value, "为什么");
    view.quoteIntoComposer("跨文档原文", b.path);
    assert.match(el(".air-quote span").textContent, /Beta.md.*跨文档原文/s);
    view.quoteIntoComposer("原文 A");
    await view.askDocument(b);
    assert.equal(el("textarea").value, "");
    assert.ok(el(".air-quote").hidden);
    type("Beta draft");
    active = a;
    await view.askDocument(a);
    assert.equal(el("textarea").value, "为什么");
    assert.equal(el(".air-quote span").textContent, "原文 A");

    plugin.settings.apiKey = "";
    key({});
    assert.equal(el("textarea").value, "为什么");
    plugin.settings.apiKey = "fixture";
    view.quoteIntoComposer("选自另一篇的原文", b.path);
    const turn = deferred();
    let request, abort;
    plugin.llm.streamAnswer = async (messages, _tools, delta, _stop, _meta, signal) => {
      request = messages; abort = signal; delta("一部分"); return turn.promise;
    };
    assert.ok(key({}));
    await tick();
    assert.match(request.at(-1).content, /Beta.md[\s\S]*选自另一篇的原文[\s\S]*为什么/);
    type("下一问");
    key({});
    assert.equal(el("textarea").value, "下一问");
    el(".air-send").click();
    assert.ok(abort.aborted);
    turn.reject(new Error("stream aborted"));
    await tick();
    const hist = plugin.chatStore.get(original);
    assert.equal(hist.length, 2);
    assert.match(hist.at(-1).content, /一部分[\s\S]*已停止/);

    plugin.llm.streamAnswer = async () => { throw new Error("offline"); };
    el(".air-regen").click();
    await tick();
    assert.equal(hist.length, 2);
    assert.match(el(".air-msg-assistant .air-bubble").textContent, /一部分/);
    plugin.llm.streamAnswer = async () => ({text: "新回答", calls: []});
    el(".air-regen").click();
    await tick();
    assert.equal(hist.length, 2);
    assert.equal(hist[1].content, "新回答");
    assert.equal(view.contentEl.querySelectorAll(".air-msg-assistant").length, 1);

    const oldTurn = deferred(), newTurn = deferred();
    plugin.llm.streamAnswer = () => oldTurn.promise;
    const sendingA = view.send("Alpha in flight");
    await tick();
    active = b;
    await view.refresh();
    assert.equal(view.activePath(), a.path);
    assert.equal(view.streaming, true);
    oldTurn.resolve({text: "继续回答 A", calls: []});
    await sendingA;
    assert.equal(hist.at(-1).content, "继续回答 A");
    await view.askDocument(b);
    assert.equal(el("textarea").value, "Beta draft");
    plugin.llm.streamAnswer = () => newTurn.promise;
    const sendingB = view.send("Beta in flight");
    await tick();
    newTurn.resolve({text: "Beta answer", calls: []});
    await sendingB;
    assert.equal(plugin.chatStore.get(plugin.conversations.lastId).at(-1).content, "Beta answer");
    assert.equal(hist.length, 4);

    for (let i = 0; i < 22; i++) hist.push({role: i % 2 ? "assistant" : "user", content: String(i)});
    active = a;
    plugin.llm.callLLM = async () => "早期摘要";
    await view.askDocument(a);
    await view.send("长对话之后");
    assert.equal(hist.length, 28);
    assert.equal(hist[0].role, "user");
    active = b;
    await view.askDocument(b);
    const pendingRenders = deferred();
    let startedRenders = 0, unloadedRenders = 0;
    globalThis.fixtureMarkdownRender = async (path, owner) => {
      if (path !== a.path) return;
      startedRenders++;
      owner.unload = () => { unloadedRenders++; };
      await pendingRenders.promise;
    };
    try {
      active = a;
      const restoring = view.askDocument(a);
      await tick();
      assert.equal(startedRenders, 4);
      active = b;
      await view.askDocument(b);
      assert.equal(unloadedRenders, 4);
      pendingRenders.resolve();
      await restoring;
      assert.equal(startedRenders, 4);
    } finally {
      pendingRenders.resolve();
      delete globalThis.fixtureMarkdownRender;
    }
    await view.onClose();
    const second = new AIReaderView({}, plugin);
    second.app = view.app;
    second.contentEl = document.body.createDiv();
    second.registerEvent = () => {};
    active = a;
    await second.onOpen();
    assert.equal(second.activePath(), b.path);
    assert.match(second.contentEl.textContent, /Beta answer/);
    await second.askDocument(b, true);
    assert.equal(second.contentEl.querySelectorAll(".air-msg").length, 0);
    assert.equal(plugin.conversations.recent(b.path).length, 2);
    await second.contentEl.querySelector(".air-history").onclick();
    const picker = second.app.modal;
    assert.equal(picker.getSuggestions("beta.md").length, 2);
    assert.equal(picker.getSuggestions("为什么").length, 1);
    picker.modalEl.querySelector(".air-history-filter").click();
    assert.equal(picker.getSuggestions("beta.md").length, 0);
    const [match] = picker.getSuggestions("为什么");
    picker.onChooseSuggestion(match);
    await tick();
    assert.equal(second.activePath(), a.path);
    assert.match(second.contentEl.querySelector(".air-history").textContent, /为什么/);
    // Tool preambles used to remain plain text, and later rounds were appended to
    // the first group out of order. The answer and saved history stay independent.
    const rounds = [
      {text: '先看**模型架构**。', calls: [{id: "one", name: "list_sections", args: {}}]},
      {text: '再看**图表**。', calls: [{id: "two", name: "list_figures", args: {}}]},
      {text: "## 结论\n\n最终回答 [B0]", calls: []},
    ];
    plugin.llm.pushAssistantToolTurn = () => {};
    plugin.llm.pushToolResults = () => {};
    plugin.llm.streamAnswer = async () => rounds.shift();
    const {fromMarkdown} = await import("mdast-util-from-markdown");
    globalThis.fixtureMarkdownRender = (_path, _owner, el, text) => {
      if (!text.includes("**")) return;
      el.empty();
      for (const token of fromMarkdown(text).children[0].children) {
        if (token.type === "strong") el.createEl("strong", {text: token.children[0].value});
        else el.append(token.value);
      }
    };
    try {
      await second.send("核对结构");
    } finally {
      delete globalThis.fixtureMarkdownRender;
    }
    const last = second.contentEl.querySelector(".air-msg:last-child");
    const trace = last.querySelector("details.air-trace");
    assert.ok(trace && !trace.hasAttribute("open"));
    assert.equal(trace.querySelector(".air-trace-count").textContent, "2 步");
    assert.match(trace.querySelector("summary").textContent, /列出章节、列出图表/);
    assert.deepEqual([...trace.querySelector(".air-trace-body").children].map(el =>
      el.matches(".air-rich") ? el.textContent : el.querySelector(".air-tool-name").textContent),
      ["先看模型架构。", "列出章节", "再看图表。", "列出图表"]);
    assert.deepEqual([...trace.querySelectorAll("strong")].map(el => el.textContent), ["模型架构", "图表"]);
    assert.equal(last.querySelector(".air-bubble > .air-rich .air-ref").textContent.length > 0, true);
    assert.equal(plugin.chatStore.get(plugin.conversations.lastId).at(-1).content, "## 结论\n\n最终回答 [B0]");
    // Observe the same mounted ItemView before the provider resolves.
    const stream = deferred();
    let push;
    plugin.llm.streamAnswer = async (_messages, _tools, delta) => { push = delta; return stream.promise; };
    const pendingAnswer = second.send("边生成边读");
    await tick();
    const live = second.contentEl.querySelector(".air-msg:last-child .air-answer");
    const scroller = second.contentEl.querySelector(".air-chat-msgs");
    Object.defineProperties(scroller, {scrollHeight: {value: 900}, clientHeight: {value: 300}});
    scroller.scrollTop = 100;
    scroller.onscroll();
    const first = "## 结构\n\n这是**第一段**。\n\n";
    push(first + "后");
    const heading = live.querySelector("h2");
    assert.equal(heading.textContent, "结构");
    assert.equal(live.querySelector("strong").textContent, "第一段");
    push("半句");
    await new Promise(resolve => setTimeout(resolve, 120));
    assert.equal(live.querySelector(".air-stream-tail").textContent, "后半句");
    assert.equal(live.querySelector("h2"), heading);
    assert.equal(scroller.scrollTop, 100);
    second.contentEl.querySelector(".air-jump").click();
    assert.equal(scroller.scrollTop, 900);
    const sourceAnswer = first + "后半句";
    stream.resolve({text: sourceAnswer, calls: []});
    await pendingAnswer;
    assert.equal(plugin.chatStore.get(plugin.conversations.lastId).at(-1).content, sourceAnswer);
    assert.equal(live.querySelector(".air-stream-tail"), null);
    // The full transcript stays available to export and the model; rendering and
    // reading source blocks advance only into pages the user actually opens.
    const archived = plugin.conversations.draft(a.path);
    const saved = Array.from({length: 27}, (_, i) => [
      {role: "user", content: "archived question " + i},
      {role: "assistant", content: i < 2 ? "old citation [B0]" : "archived answer " + i},
    ]).flat();
    await plugin.conversations.save(archived, saved);
    let sourceReads = 0, renders = 0;
    const sourceBlocks = plugin.markdownBlocks.get;
    plugin.markdownBlocks.get = async (...args) => { sourceReads++; return sourceBlocks(...args); };
    globalThis.fixtureMarkdownRender = () => { renders++; };
    try {
      await second.showSession(archived);
      const older = () => second.contentEl.querySelector(".air-history-earlier");
      const users = () => Array.from(second.contentEl.querySelectorAll(".air-msg-user .air-bubble"), e => e.textContent);
      assert.equal(renders, 12);
      assert.equal(sourceReads, 0);
      assert.equal(users()[0], "archived question 15");
      assert.equal(plugin.chatStore.get(archived.id).length, 54);
      await older().onclick();
      assert.equal(users()[0], "archived question 3");
      assert.equal(sourceReads, 0);
      await older().onclick();
      assert.equal(sourceReads, 1);
      assert.equal(renders, 27);
      assert.deepEqual(users(), saved.filter(m => m.role === "user").map(m => m.content));
      assert.equal(older(), null);
      assert.equal(second.contentEl.querySelectorAll(".air-regen").length, 1);
      assert.equal(second.contentEl.querySelectorAll(".air-ref").length, 2);
    } finally {
      plugin.markdownBlocks.get = sourceBlocks;
      delete globalThis.fixtureMarkdownRender;
    }
    await second.onClose();

    // Stop before the provider sends even its first chunk.
    const received = deferred();
    const http = require("node:http");
    const server = http.createServer(() => received.resolve());
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
      const controller = new AbortController();
      const response = httpStreamLines("http://127.0.0.1:" + server.address().port, {}, "{}", () => {}, () => false, 2000, controller.signal);
      await received.promise;
      controller.abort();
      await assert.rejects(response, /abort/i);
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
    console.log("Chat DOM interactions OK");
  } finally {
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  }
};
