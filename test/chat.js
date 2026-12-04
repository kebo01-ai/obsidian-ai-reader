// Mount the real ItemView with Obsidian's element helpers and an offline provider.
const assert = require("node:assert/strict");
const {parseHTML, NodeFilter} = require("linkedom");
const tick = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return {promise, resolve, reject};
}

module.exports = async function chatTests({ChatHistoryCache, AIReaderView, httpStreamLines, Conversations, captureEvidence}) {
  const cache = new ChatHistoryCache(undefined, 2);
  const history = [{role: "user", content: "question"}];
  cache.retain("open");
  cache.restore("open", history);
  cache.set("retry", history);
  const firstWrite = deferred();
  const earlier = cache.persist("retry", history, () => firstWrite.promise);
  await assert.rejects(cache.persist("retry", history, async () => { throw Error("disk full"); }));
  firstWrite.resolve();
  await earlier;
  for (let n = 0; n < 200; n++) cache.restore(String(n), history.slice());
  assert.equal(cache.get("open"), history);
  assert.equal(cache.get("retry"), history, "an older successful write cannot evict a newer failed edit");
  assert.equal(cache.get("0"), undefined);
  await cache.persist("retry", history, async () => {});
  cache.release("open");
  for (let n = 200; n < 205; n++) cache.restore(String(n), history.slice());
  assert.equal(cache.get("open"), undefined);
  assert.equal(cache.get("retry"), undefined);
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
    getText() { return this.textContent; },
    setAttr(name, val) { this.setAttribute(name, val); },
  });
  const old = Object.fromEntries(["document", "NodeFilter", "createDiv"].map(key => [key, globalThis[key]]));
  Object.assign(globalThis, {document, NodeFilter, createDiv(cls) { const el = document.createElement("div"); el.className = cls; return el; }});
  try {
    const file = name => ({name: name + ".md", extension: "md", basename: name, path: name + ".md", stat: {mtime: 1}});
    const a = file("Alpha"), b = file("Beta");
    let active = a;
    const pdf = {...file("Revision"), name: "Revision.pdf", path: "Revision.pdf", extension: "pdf"};
    const app = require("./conversations").appFixture([a, b, pdf]);
    let settingsOpens = 0;
    const plugin = {
      host: {openReaderSettings() { settingsOpens++; }},
      conversations: new Conversations(app, "fixture"),
      settings: {apiKey: "fixture", model: "fixture"}, chatStore: new ChatHistoryCache(), markdownBlocks: {get: async () => [{id: 0, type: "paragraph", text: "source sentence", startOffset: 0, endOffset: 15}]},
      unsentConversations: new WeakMap(), drafts: new Map(), histSummary: new Map(), llm: {fmt: () => "chat", systemPrompt: text => text},
      persist: {loadChat: async () => [], saveChat: async () => {}, loadBlocks: async () => [
        {id: 0, type: "paragraph", text: "source sentence", startOffset: 0, endOffset: 15},
      ]},
    };
    const view = new AIReaderView({}, plugin);
    view.contentEl = document.body.createDiv();
    view.registerEvent = () => {};
    const workspaceEvents = new Map(), vaultEvents = new Map();
    view.app = {...app, workspace: {getActiveFile: () => active, on(name, listener) { workspaceEvents.set(name, listener); }, getActiveViewOfType: () => active && {file: active},
      getMostRecentLeaf: () => null, iterateAllLeaves() {}}, vault: {...app.vault, on(name, handler) { vaultEvents.set(name, handler); }}};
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
    const original = view.session.id;
    assert.equal(plugin.conversations.items.size, 0, "an unasked question stays out of the catalog");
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
    assert.equal(settingsOpens, 1);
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
    const pendingDisk = await plugin.conversations.messages(view.session);
    assert.equal(pendingDisk.at(-2).content, request.at(-1).content);
    assert.equal(pendingDisk.at(-1).turnState, "pending");
    type("下一问");
    key({});
    assert.equal(el("textarea").value, "下一问");
    el(".air-send").click();
    assert.ok(abort.aborted);
    turn.reject(new Error("stream aborted"));
    await tick();
    const hist = plugin.chatStore.get(original);
    assert.equal(hist.length, 2);
    assert.equal(hist.at(-1).content, "一部分");
    assert.equal(hist.at(-1).turnState, "stopped");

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
    assert.equal(plugin.conversations.recent(b.path).length, 1);
    await second.contentEl.querySelector(".air-history").onclick();
    const picker = second.app.modal;
    assert.equal(picker.getSuggestions("beta.md").length, 1);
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
    const anchor = plugin.chatStore.get(plugin.conversations.lastId).find(m => m.evidence?.anchors.length)?.evidence;
    assert.equal(anchor.anchors[0].quote, "source sentence");
    const archived = plugin.conversations.draft(a.path);
    const saved = Array.from({length: 27}, (_, i) => [
      {role: "user", content: "archived question " + i},
      {role: "assistant", content: i < 2 ? "old citation [B0] [[note:0|check]]" : "archived answer " + i, evidence: i === 1 ? anchor : undefined},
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
      assert.equal(second.contentEl.querySelectorAll(".air-ref").length, 1);
      const legacy = second.contentEl.querySelector(".air-msg-assistant");
      assert.equal(legacy.querySelectorAll(".air-ref-unresolved").length, 2);
      assert.equal(legacy.querySelectorAll(".air-apply").length, 0);
      assert.ok(!legacy.textContent.includes("应用全部"));
      const ref = second.contentEl.querySelector(".air-ref");
      let liveNote = "newly inserted\n\nsource sentence", range;
      sourceLeaf.view.editor = {getValue: () => liveNote, offsetToPos: n => n,
        setSelection: (...positions) => { range = positions; }, scrollIntoView() {}};
      ref.click();
      await tick();
      assert.equal(liveNote.slice(...range), "source sentence", "navigation follows unsaved editor changes");
      range = undefined;
      liveNote = "unrelated text at the old location";
      ref.click();
      await tick();
      assert.equal(range, undefined, "a vault cache cannot override unsaved replacement text");
      const original = (await sourceBlocks())[0];
      const moved = {...original, id: 1, line: 42};
      let current = [{...original, text: "different sentence"}, moved];
      plugin.markdownBlocks.get = async () => current;
      let selected;
      second.navigateTo = block => { selected = block; };
      ref.click();
      await tick();
      assert.equal(selected, moved, "a moved quote points to its new block");
      selected = undefined;
      current = [current[0], moved, {...moved, id: 2}];
      ref.click();
      await tick();
      assert.equal(selected, undefined, "a quote becoming ambiguous cannot navigate");
      const applyAll = [...second.contentEl.querySelectorAll(".air-action")].find(b => b.textContent.includes("应用全部"));
      let writes = 0;
      plugin.annotator = {async applyMany() { writes++; return []; }};
      await applyAll.onclick();
      assert.match(applyAll.textContent, /无法核对/);
      assert.equal(writes, 0, "a saved directive cannot modify a changed or ambiguous quote");
    } finally {
      plugin.markdownBlocks.get = sourceBlocks;
      delete globalThis.fixtureMarkdownRender;
    }
    // Reproduce a PDF reply with five evidence IDs, four directives and three passages.
    {
      const target = new AIReaderView({}, plugin);
      target.app = view.app;
      const blocks = [5, 5, 6, 6, 3].map((page, id) => ({
        id, page, pageLabel: String(page), type: "paragraph", text: "original passage " + id,
      }));
      const source = target.source = {file: pdf, path: pdf.path, kind: "pdf", blocks, pdfDigest: "fixture"};
      target.ensureBlocks = async () => blocks;
      const content = "[B0][B1][B2, B3][B4][B4]。另见 [B0]。\n[[hl:1]]\n[[note:2|first]]\n[[hl:3]]\n[[note:3|second]]";
      const message = {role: "assistant", content, evidence: captureEvidence(content, blocks, "fixture")};
      const msg = document.createElement("div");
      msg.className = "air-msg";
      const bubble = msg.createDiv("air-bubble");
      const row = msg.createDiv("air-actions");
      const applyPending = await target.renderInto(bubble, content, source, message);
      const refs = [...bubble.querySelectorAll(".air-ref")];
      assert.deepEqual(refs.map(b => b.textContent), ["p5 ×2", "p6 ×2", "p3", "p5"]);
      assert.match(refs[0].title, /passage 0[\s\S]*passage 1/);
      assert.deepEqual([...bubble.querySelectorAll(".air-annotation-excerpt")].map(e => e.textContent), blocks.slice(1, 4).map(b => b.text));
      const buttons = [...bubble.querySelectorAll("button")];
      assert.deepEqual(buttons.map(b => b.textContent), ["应用划线 p5", "应用批注 p6", "应用批注 p6"]);
      const bulk = row.querySelector("button"), writes = [], removals = [];
      target.applyAnnotations = async (_s, items) => {
        writes.push(items.map(i => [i.block.id, i.comment]));
        return items.map(i => ({uid: "mark-" + i.block.id, blockId: i.block.id}));
      };
      target.removeAnnotations = async (_s, uids) => { removals.push(...uids); return uids.length; };
      assert.match(bulk.textContent, /\(3\)/);
      const applying = buttons[0].onclick();
      await applyPending(); // an overlapping click cannot start another write
      await applying;
      assert.match(bulk.textContent, /\(2\)/);
      await bulk.onclick();
      assert.deepEqual(writes, [[[1, ""]], [[2, "first"], [3, "second"]]]);
      assert.equal(bulk.hidden, true);
      assert.equal(bubble.querySelectorAll(".air-apply-done").length, 3);
      await bubble.querySelectorAll(".air-apply-del")[2].onclick();
      assert.deepEqual(removals, ["mark-3"]);
      assert.match(bulk.textContent, /\(1\)/);
      assert.equal(bulk.hidden, false);
      await applyPending();
      assert.deepEqual(writes[2], [[3, "second"]]);
      target.releaseRenders();
    }
    // A disconnect saves both the partial reply and the original quoted question.
    // A cold restore can retry this same turn without duplicating the user message.
    await second.askDocument(b, true);
    let attempts = 0;
    plugin.llm.streamAnswer = async (_messages, tools, delta) => {
      assert.ok(!tools.some(t => t.function?.name === "highlight"));
      if (!attempts++) return {text: "", calls: [{id: "forged", name: "highlight", args: {id: 0, category: "result"}}]};
      delta("尚未说完");
      throw new Error("network offline");
    };
    let writes = 0, toolError;
    plugin.annotator = {async applyMany() { writes++; return []; }};
    plugin.llm.pushToolResults = (_fmt, _messages, results) => { toolError = results[0].output; };
    const quoted = "引用原文：\n选中的文字\n\n这意味着什么？";
    await second.send(quoted);
    assert.equal(writes, 0);
    assert.match(toolError, /只读/);
    const interrupted = second.session;
    const record = await plugin.conversations.messages(interrupted);
    assert.equal(record[0].content, quoted);
    assert.equal(record[1].turnState, "failed");
    assert.equal(record[1].content, "尚未说完");
    plugin.chatStore.delete(interrupted.id);
    await second.showSession(interrupted, true);
    assert.equal(second.contentEl.querySelector(".air-regen").textContent, "重试");
    plugin.llm.streamAnswer = async (messages) => {
      assert.equal(messages.at(-1).content, quoted);
      assert.ok(!messages.some(m => m.evidence || m.turnState));
      return {text: "补全的解释", calls: []};
    };
    second.contentEl.querySelector(".air-regen").click();
    await tick();
    const recovered = await plugin.conversations.messages(interrupted);
    assert.equal(recovered.length, 2);
    assert.equal(recovered[1].content, "补全的解释");
    assert.equal(recovered[1].turnState, undefined);
    // PDF.js may still display the preceding revision after a sync overwrite.
    // Resolve an already-mounted citation against the replacement vault bytes.
    const pdfDocument = (token, text) => ({
      numPages: 1, getData: async () => Uint8Array.of(token),
      getPage: async () => ({getTextContent: async () => ({items: [{str: text}], styles: {}})}),
    });
    const oldPdf = pdfDocument(1, "original PDF evidence"), replacement = pdfDocument(2, "changed PDF evidence");
    second.app.workspace.getLeavesOfType = kind => kind === "pdf" ? [{
      view: {file: pdf, viewer: {child: {pdfViewer: {pdfDocument: oldPdf}}}},
    }] : [];
    let binaryReads = 0;
    second.app.vault.readBinary = async () => { binaryReads++; return Uint8Array.of(2).buffer; };
    globalThis.fixtureLoadPdfJs = () => ({getDocument: ({data}) => {
      assert.equal(data[0], 2);
      return {promise: Promise.resolve(replacement), destroy: async () => {}};
    }});
    try {
      const previousRecent = second.app.workspace.getMostRecentLeaf;
      second.app.workspace.getMostRecentLeaf = () => ({view:{file:pdf,getViewType:()=>'pdf'}});
      second.contentEl.querySelector('button[aria-label="新对话"]').click();
      await tick();
      assert.equal(second.activePath(),pdf.path,'the new chat button uses the current PDF when the sidebar has focus');
      second.app.workspace.getMostRecentLeaf = previousRecent;
      plugin.llm.streamAnswer = async () => ({text: "证据 [B0]", calls: []});
      await second.send("查阅 PDF");
      const ref = second.contentEl.querySelector(".air-ref");
      assert.ok(ref);
      const original = await plugin.conversations.messages(second.session);
      assert.equal(original[1].evidence.anchors[0].quote, "original PDF evidence");
      let selected;
      second.navigateTo = block => { selected = block; };
      pdf.stat.mtime++;
      vaultEvents.get("modify")(pdf);
      ref.click();
      await tick();
      assert.equal(binaryReads, 1);
      assert.equal(selected, undefined, "a stale viewer cannot revive a deleted quote");
      assert.equal(second.activeBlocks()[0].text, "changed PDF evidence");
    } finally { delete globalThis.fixtureLoadPdfJs; }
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
