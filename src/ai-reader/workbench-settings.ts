import { App, Plugin, PluginSettingTab, type SettingDefinitionItem } from "obsidian";

type Page = "reader" | "workspace" | "toolbar";
const labels = {reader: "模型与对话", workspace: "工作空间", toolbar: "编辑工具栏"};

export class WorkbenchSettings extends PluginSettingTab {
  private current: Page = "reader";
  private shell?: HTMLElement;
  private shown?: PluginSettingTab;
  private pages: Partial<Record<Page, PluginSettingTab>>;

  constructor(app: App, private host: Plugin, reader: PluginSettingTab, workspace: PluginSettingTab) {
    super(app, host);
    this.pages = {reader, workspace};
  }

  attachToolbar(tab: PluginSettingTab) {
    this.pages.toolbar = tab;
    if (this.update) this.update();
    else if (this.shell) this.renderPage(this.shell);
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    const groups = this.pages.toolbar?.getSettingDefinitions().filter(def => "type" in def && def.type === "group") ?? [];
    return [{
      name: "", searchable: false,
      render: setting => {
        setting.settingEl.addClass("air-settings-shell");
        this.renderPage(setting.settingEl);
        return () => this.releasePage();
      },
    }, ...groups.map(group => ({...group, cls: "air-settings-index"}))];
  }

  refreshToolbarSettings() {
    if (this.update) this.update();
    else this.shown?.display();
  }

  openPage(page: Page) {
    this.current = page;
    const {setting} = this.app as App & {setting: {open(): void; openTabById(id: string): unknown}};
    setting.open();
    setting.openTabById(this.host.manifest.id);
    if (this.shell && this.shown !== this.pages[page]) this.renderPage(this.shell);
  }

  display() {
    this.renderPage(this.containerEl);
  }

  private renderPage(root: HTMLElement) {
    this.releasePage();
    this.shell = root;
    root.empty();
    const panel = root.createDiv("air-preferences");
    panel.createEl("h2", {cls: "air-preferences-title", text: this.host.manifest.name});
    const bar = panel.createEl("nav", {cls: "air-settings-nav", attr: {"aria-label": "工作台设置"}});
    this.renderNav(bar);
    const page = this.pages[this.current];
    if (!page) return;
    this.shown = page;
    page.containerEl = panel.createDiv("air-settings-body");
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
        this.renderPage(this.shell);
        this.containerEl.querySelector<HTMLButtonElement>('.air-settings-nav [aria-pressed="true"]')?.focus();
      };
    }
  }

  private releasePage() {
    this.shown?.hide();
    this.shown = undefined;
    this.shell = undefined;
  }

  hide() {
    this.releasePage();
    super.hide();
  }
}
