/* Minimal 'obsidian' stub so the pure logic modules can be bundled & run in
 * plain Node for tests. Only members referenced at module-load time matter. */
class Dummy {}
module.exports = {
  getLanguage: () => globalThis.fixtureUILanguage ?? "zh",
  editorLivePreviewField: require("@codemirror/state").StateField.define({create: () => true, update: value => value}),
  Platform: {isMobile: false},
  loadPdfJs: () => globalThis.fixtureLoadPdfJs(),
  requestUrl: async options => globalThis.fixtureRequestUrl?.(options) ?? { status: 200, text: "{}" },
  parseYaml: require("js-yaml").load,
  ButtonComponent: class {
    constructor(parent) { this.el = parent.createEl("button"); }
    setIcon(name) { this.el.setAttribute("data-icon", name); return this; }
    setClass(name) { this.el.classList.add(name); return this; }
    setTooltip(text) { this.el.title = text; return this; }
    onClick(callback) { this.el.onclick = callback; return this; }
  },
  MarkdownRenderer: { render: async (app, text, el, path, owner) => {
    el.textContent = text;
    if (globalThis.fixtureMarkdownRender) await globalThis.fixtureMarkdownRender(path, owner, el, text);
  } },
  setIcon: (el, icon) => { el.textContent = ""; el.setAttribute("data-icon", icon); },
  FuzzySuggestModal: class {},
  SuggestModal: class {
    constructor(app) {
      this.app = app; this.limit = 100;
      if (globalThis.document?.body?.createDiv) {
        this.modalEl = document.body.createDiv();
        this.inputEl = this.modalEl.createEl("input");
        this.resultContainerEl = this.modalEl.createDiv();
      }
    }
    setPlaceholder() {}
    open() { this.app.modal = this; }
  },
  stripHeadingForLink: s => s.replace(/[|#]/g, " "),
  Modal: class {
    constructor(app) {
      this.app = app; this.modalEl = document.body.createDiv("modal");
      this.titleEl = this.modalEl.createDiv("modal-title");
      this.contentEl = this.modalEl.createDiv("modal-content");
    }
    open() { this.app.modal = this; this.onOpen(); }
    close() { this.modalEl.remove(); }
  },
  MarkdownRenderChild: class {
    constructor(el) { this.containerEl = el; }
  },
  Component: class { load() {} unload() {} },
  ItemView: Dummy,
  Plugin: Dummy,
  PluginSettingTab: Dummy,
  Setting: Dummy,
  Notice: Dummy,
  MarkdownView: Dummy,
  Menu: Dummy,
  Editor: Dummy,
  TFile: Dummy,
  normalizePath: (s) => s,
};
