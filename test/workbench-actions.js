const assert = require("node:assert/strict");
const {parseHTML} = require("linkedom");

module.exports = async function ({saveConversationToNote, openWorkbenchTools, TFile}) {
  const source = {basename: "Research", parent: {path: "Lab"}};
  const path = "Lab/Research — AI Reader.md";
  let target, content = "", userEditPending = true;
  const vault = {
    getAbstractFileByPath(p) { assert.equal(p, path); return target; },
    async create(p, initial) {
      await Promise.resolve();
      if (target) throw new Error("File already exists");
      content = initial;
      target = Object.assign(new TFile(), {path: p});
      return target;
    },
    async process(file, transform) {
      assert.equal(file, target);
      if (userEditPending) { content += "\nEdited in the other pane"; userEditPending = false; }
      content = transform(content);
      return content;
    },
  };
  const save = text => saveConversationToNote({vault}, source, [{role: "user", content: text}], "offline");
  const exported = await Promise.all([save("First question"), save("Concurrent question")]);
  assert.deepEqual(exported, [target, target]);
  await save("Later question");
  for (const expected of ["# AI Reader", "First question", "Edited in the other pane", "Concurrent question", "Later question"]) {
    assert.equal(content.split(expected).length - 1, 1, expected);
  }
  const failure = new Error("Disk unavailable");
  target = undefined;
  vault.create = async () => { throw failure; };
  await assert.rejects(save("unsaved"), failure);

  const oldDoc = globalThis.document;
  const {document, HTMLElement} = parseHTML("<html><body></body></html>");
  const oldDiv = HTMLElement.prototype.createDiv, oldAdd = HTMLElement.prototype.addClass, oldEl = HTMLElement.prototype.createEl;
  HTMLElement.prototype.createEl = function(tag) { const el = document.createElement(tag); this.append(el); return el; };
  HTMLElement.prototype.createDiv = function() { return this.createEl("div"); };
  HTMLElement.prototype.addClass = function(cls) { this.classList.add(cls); };
  globalThis.document = document;
  try {
    const calls = [], leaf = {};
    const host = {
      app: {workspace: {
        getActiveFile() {}, getLeaf(mode) { assert.equal(mode, "tab"); return leaf; },
        getLeavesOfType() { return [leaf]; }, async revealLeaf(l) { assert.equal(l, leaf); calls.push("reveal"); },
      }},
      superstate: {settings: {navigatorEnabled: false}},
      quickOpen(state, mode, choose) { assert.equal(state, host.superstate); calls.push("picker"); choose("Lab"); },
      async openPath(l, p) { assert.equal(l, leaf); assert.equal(p, "Lab"); calls.push("open Lab"); },
      async openFileTreeLeaf() { calls.push("tree"); },
    };
    openWorkbenchTools(host);
    const [spaces] = host.app.modal.getSuggestions("浏览空间");
    await spaces.run();
    host.superstate.settings.navigatorEnabled = true;
    await spaces.run();
    assert.deepEqual(calls, ["picker", "open Lab", "tree", "reveal"]);
  } finally {
    for (const [name, previous] of [["createDiv", oldDiv], ["createEl", oldEl], ["addClass", oldAdd]]) {
      if (previous) HTMLElement.prototype[name] = previous;
      else delete HTMLElement.prototype[name];
    }
    if (oldDoc) globalThis.document = oldDoc; else delete globalThis.document;
  }
  console.log("Concurrent exports preserve edits and Spaces respects the selected navigator.");
};
