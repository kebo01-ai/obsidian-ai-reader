import { App, Plugin, PluginSettingTab } from "obsidian";

type Page = "reader" | "workspace" | "toolbar";
const labels = {reader: "模型与对话", workspace: "工作空间", toolbar: "编辑工具栏"};

export class WorkbenchSettings extends PluginSettingTab {
  private current: Page = "reader";
  private shown?: PluginSettingTab;
  private pages: Partial<Record<Page, PluginSettingTab>>;

  constructor(app: App, private host: Plugin, reader: PluginSettingTab, workspace: PluginSettingTab) {
    super(app, host);
    this.pages = {reader, workspace};
  }

  attachToolbar(tab: PluginSettingTab) {
    this.pages.toolbar = tab;
    if (this.shown) this.renderNav(this.containerEl.querySelector(".air-settings-nav"));
  }

  openPage(page: Page) {
    this.current = page;
    const {setting} = this.app as App & {setting: {open(): void; openTabById(id: string): unknown}};
    setting.open();
    setting.openTabById(this.host.manifest.id);
    if (this.shown !== this.pages[page]) this.display();
  }

  display() {
    this.shown?.hide();
    const root = this.containerEl;
    root.empty();
    const bar = root.createEl("nav", {cls: "air-settings-nav", attr: {"aria-label": "工作台设置"}});
    this.renderNav(bar);
    const page = this.pages[this.current];
    if (!page) return;
    this.shown = page;
    page.containerEl = root.createDiv("air-settings-body");
    page.display();
  }

  private renderNav(bar: HTMLElement) {
    bar.empty();
    for (const key of Object.keys(labels) as Page[]) {
      if (!this.pages[key]) continue;
      const button = bar.createEl("button", {text: labels[key], attr: {type: "button", "aria-pressed": String(key === this.current)}});
      button.onclick = () => {
        if (key === this.current) return;
        this.current = key;
        this.display();
        this.containerEl.querySelector<HTMLButtonElement>('.air-settings-nav [aria-pressed="true"]')?.focus();
      };
    }
  }

  hide() {
    this.shown?.hide();
    this.shown = undefined;
    super.hide();
  }
}
