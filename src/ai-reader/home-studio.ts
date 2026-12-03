import { App, Keymap, MarkdownRenderChild, Notice, TFile, setIcon } from "obsidian";
import type AIReaderPlugin from "./plugin";
import { HomeActivity } from "./home-activity";
import { WorkbenchFilePicker } from "./workbench-tools";

export class HomeStudio extends MarkdownRenderChild {
  constructor(root: HTMLElement, private app: App, private home: TFile, private motto: string,
    private pluginId: string, private getReader: () => AIReaderPlugin | undefined,
    private openDocument: (file: TFile) => void, private openTools: () => void) { super(root); }

  onload() {
    const root = this.containerEl;
    root.empty();
    const panel = root.createDiv("air-studio");
    const header = panel.createEl("header", {cls: "air-studio-header"});
    const heading = header.createDiv("air-studio-heading");
    const mark = heading.createSpan({cls: "air-studio-mark", attr: {"aria-hidden": "true"}});
    setIcon(mark, "panels-top-left");
    const text = heading.createDiv();
    text.createEl("h1", {text: "知识工作台"});
    if (this.motto) text.createEl("p", {text: this.motto});

    const actions = header.createDiv("air-studio-actions");
    const tools = actions.createEl("button", {cls: "air-studio-tools", attr: {type: "button"}});
    setIcon(tools.createSpan(), "layout-grid");
    tools.createSpan({text: "工作台工具"});
    tools.onclick = this.openTools;
    const ask = actions.createEl("button", {cls: "air-studio-ask", attr: {type: "button"}});
    setIcon(ask.createSpan(), "plus");
    ask.createSpan({text: "选文档提问"});
    ask.onclick = () => new WorkbenchFilePicker(this.app, "document", this.openDocument, this.home).open();

    const cards = panel.createDiv("air-studio-cards");
    this.addChild(new HomeActivity(cards.createDiv("air-studio-activity"), this.app, this.pluginId, this.getReader));
    const recent = cards.createEl("section", {cls: "air-studio-recent"});
    recent.createEl("h2", {text: "最近打开"});
    const list = recent.createDiv("air-recent-list");
    this.renderRecent(list);
    this.registerEvent(this.app.workspace.on("file-open", file => {
      if (file === this.home) this.renderRecent(list);
    }));
  }

  private renderRecent(list: HTMLElement) {
    const {vault, workspace, metadataCache} = this.app;
    list.empty();
    for (const path of workspace.getLastOpenFiles()) {
      const file = vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile) || file === this.home || !["md", "pdf", "canvas"].includes(file.extension)) continue;
      const title = metadataCache.getFileCache(file)?.frontmatter?.title;
      const label = typeof title === "string" && title.trim() ? title : file.basename.replace(/^notes@/, "");
      const row = list.createEl("a", {cls: "air-recent-row", attr: {href: file.path, title: file.path}});
      const format = file.extension;
      const symbol = row.createSpan({cls: "air-recent-icon", attr: {"data-format": format}});
      setIcon(symbol, format === "pdf" ? "book-open" : format === "canvas" ? "layout-dashboard" : "file-text");
      const body = row.createSpan("air-recent-title");
      body.createSpan({text: label});
      body.createEl("small", {text: file.parent?.name || (format === "md" ? "Markdown" : format.toUpperCase())});
      setIcon(row.createSpan({cls: "air-recent-arrow", attr: {"aria-hidden": "true"}}), "chevron-right");
      const navigate = (e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        void workspace.openLinkText(file.path, this.home.path, Keymap.isModEvent(e)).catch(() => new Notice("文档打开失败"));
      };
      row.onclick = navigate;
      row.onauxclick = e => { if (e.button === 1) navigate(e); };
      if (list.children.length === 3) break;
    }
    if (!list.childElementCount) list.createEl("p", {cls: "air-studio-empty", text: "打开一篇笔记、PDF 或画布后，可以在这里找回。"});
  }
}
