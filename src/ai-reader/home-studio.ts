import { App, MarkdownRenderChild, TFile, setIcon } from "obsidian";
import type AIReaderPlugin from "./plugin";
import type { HomePulseSource } from "./home-pulse-source";
import { HomeActivity } from "./home-activity";
import { WorkbenchFilePicker } from "./workbench-tools";
import { mountReadingAtlas } from "./reading-atlas";
import { homeWidgetTitles, type HomeWidgetOptions } from "./home-widget-config";

export class HomeStudio extends MarkdownRenderChild {
  constructor(root: HTMLElement, private app: App, private home: TFile, private options: HomeWidgetOptions,
    private pulse: HomePulseSource, private getReader: () => AIReaderPlugin | undefined,
    private openDocument: (file: TFile) => void, private openTools: () => void,
    private edit: (parent: HTMLElement) => void) { super(root); }

  onload() {
    const root = this.containerEl;
    root.empty();
    const panel = root.createDiv("air-studio");
    const header = panel.createEl("header", {cls: "air-studio-header"});
    const heading = header.createDiv("air-studio-heading");
    const title = heading.createDiv("air-studio-title");
    title.createEl("h1", {text: this.options.title || homeWidgetTitles.studio});
    this.edit(title);
    if (this.options.subtitle) heading.createEl("p", {text: this.options.subtitle});

    const actions = heading.createDiv("air-studio-actions");
    const ask = actions.createEl("button", {cls: "air-studio-ask", attr: {type: "button"}});
    setIcon(ask.createSpan(), "messages-square");
    ask.createSpan({text: "选文档提问"});
    ask.onclick = () => new WorkbenchFilePicker(this.app, "document", this.openDocument, this.home).open();
    const tools = actions.createEl("button", {cls: "air-studio-tools", attr: {type: "button"}});
    setIcon(tools.createSpan(), "layout-grid");
    tools.createSpan({text: "工作台工具"});
    tools.onclick = this.openTools;

    const scope = {folder: this.options.folder};
    if (this.options.atlas !== false) {
      mountReadingAtlas(header.createDiv("air-studio-atlas"), this.app, this.home, this, scope);
    } else header.addClass("air-studio-header-text");
    if (this.options.pulse !== false) {
      this.addChild(new HomeActivity(panel.createDiv("air-studio-activity"), this.app, this.pulse, this.getReader, scope));
    }
  }
}
