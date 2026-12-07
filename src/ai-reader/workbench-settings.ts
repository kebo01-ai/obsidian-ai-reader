import { ui } from "./ui-language";
import { App, PluginSettingTab, Setting, setIcon, type SettingDefinitionItem } from "obsidian";
import type MakeMDPlugin from "../main";
import type { AIReaderSettingTab } from "../settings";
import { addPaletteSetting } from "./palette";

const sections = [
  {id: "reader", group: ui("AI 与连接", "AI and connections"), name: ui("模型与对话", "Models and chat"), desc: ui("模型连接、回答语言、联网搜索与生成参数", "Model connection, response language, web search and generation"), icon: "message-square"},
  {id: "mcp", group: ui("AI 与连接", "AI and connections"), name: ui("Agent 访问 · MCP", "Agent access · MCP"), desc: ui("共享与写入权限、本机服务和远程中继", "Sharing, write access, local server and remote relay"), icon: "plug"},
  {id: "toolbar", group: ui("编辑", "Editing"), name: ui("编辑工具栏", "Editing toolbar"), desc: ui("工具栏布局、命令、AI 补全与改写", "Layout, commands, AI completion and rewriting"), icon: "panel-top"},
  {id: "editing", group: ui("编辑", "Editing"), name: ui("链接与表情", "Links and emoji"), desc: ui("网址粘贴、链接卡片与表情样式", "URL pasting, link cards and emoji style"), icon: "link"},
  {id: "home", group: ui("笔记库", "Vault"), name: ui("首页与外观", "Home and appearance"), desc: ui("首页路径、工作台与手绘书配色", "Homepage path and Reading Atlas colors"), icon: "house"},
  {id: "workspace", group: ui("笔记库", "Vault"), name: ui("空间与导航", "Spaces and navigation"), desc: ui("空间、文件夹笔记、侧栏与索引", "Spaces, folder notes, sidebar and indexing"), icon: "panels-top-left"},
] as const;
type Page = typeof sections[number]["id"];
type Destination = Page | "index";

export class WorkbenchSettings extends PluginSettingTab {
  private current: Destination = "index";
  private shell?: HTMLElement;
  private shown?: PluginSettingTab;
  private toolbar?: PluginSettingTab;

  constructor(app: App, private host: MakeMDPlugin, private reader: AIReaderSettingTab, private workspace: PluginSettingTab) {
    super(app, host);
  }

  attachToolbar(tab: PluginSettingTab) {
    this.toolbar = tab;
    if (this.update) this.update();
    else if (this.shell && this.current === "index") this.renderPage(this.shell);
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    const groups = this.toolbar?.getSettingDefinitions().filter(def => "type" in def && def.type === "group") ?? [];
    return [{
      name: "", searchable: false,
      render: setting => {
        const root = setting.settingEl;
        root.addClass("air-settings-shell");
        this.renderPage(root);
        return () => { if (this.shell === root) this.releasePage(); };
      },
    }, ...groups.map(group => ({...group, cls: "air-settings-index"})), {
      type: "group", cls: "air-settings-index",
      items: this.available().map(section => ({
        type: "page", name: section.name, desc: section.desc,
        items: [{
          name: section.name, desc: section.desc,
          render: setting => {
            const root = setting.settingEl;
            root.addClass("air-settings-shell");
            if (section.id === "mcp") {
              setting.addButton(button => button.setButtonText(section.name).onClick(() => this.host.openMcpSettings()));
            } else {
              // Obsidian supplies the title and back navigation on search result pages.
              this.releasePage();
              this.shell = root;
              root.empty();
              this.renderControls(root.createDiv("air-preferences"), section.id);
            }
            return () => { if (this.shell === root) this.releasePage(); };
          },
        }],
      })),
    }];
  }

  private available() {
    return sections.filter(section => section.id !== "toolbar" || this.toolbar);
  }

  refreshToolbarSettings() {
    if (this.update) this.update();
    else if (this.shown === this.toolbar) this.shown?.display();
  }

  openPage(page: Page) {
    if (page === "mcp") { this.host.openMcpSettings(); return; }
    const {setting: settings} = this.app as App & {setting: {open(): void; openTabById(id: string): unknown}};
    settings.open();
    settings.openTabById(this.host.manifest.id);
    this.go(page);
  }

  display() { this.renderPage(this.containerEl); }

  private go(page: Destination, returnTo?: Page) {
    this.current = page;
    if (!this.shell) return;
    this.renderPage(this.shell);
    const focus = returnTo ? `button[data-page="${returnTo}"]` : ".air-preferences-title";
    this.shell.querySelector<HTMLElement>(focus)?.focus();
  }

  private renderPage(root: HTMLElement) {
    this.releasePage();
    this.shell = root;
    root.empty();
    const panel = root.createDiv("air-preferences");
    const active = sections.find(section => section.id === this.current);
    if (active) {
      const back = panel.createEl("button", {cls: "air-settings-back", attr: {type: "button"}});
      setIcon(back.createSpan(), "arrow-left");
      back.createSpan({text: ui("全部设置", "All settings")});
      back.onclick = () => this.go("index", active.id);
    }
    panel.createEl("h2", {cls: "air-preferences-title", text: active?.name ?? this.host.manifest.name, attr: {tabindex: "-1"}});
    if (!active) {
      let previous = "";
      let list: HTMLElement;
      for (const section of this.available()) {
        if (previous !== section.group) {
          previous = section.group;
          const group = panel.createEl("section", {cls: "air-preferences-group"});
          group.createEl("h3", {text: section.group});
          list = group.createDiv();
        }
        const button = list.createEl("button", {cls: "air-settings-link", attr: {type: "button", "data-page": section.id}});
        setIcon(button.createSpan(), section.icon);
        const copy = button.createSpan("air-settings-link-copy");
        copy.createSpan({text: section.name});
        copy.createEl("small", {text: section.desc});
        setIcon(button.createSpan("air-settings-chevron"), "chevron-right");
        button.onclick = () => section.id === "mcp" ? this.host.openMcpSettings() : this.go(section.id);
      }
      return;
    }
    this.renderControls(panel, active.id);
  }

  private renderControls(panel: HTMLElement, pageId: Page) {
    const body = panel.createDiv("air-settings-body");
    if (pageId === "editing") { this.reader.displayEditorPreferences(body); return; }
    if (pageId === "home") {
      body.addClass("air-settings");
      const rows = body.createDiv("air-settings-rows");
      new Setting(rows).setName(ui("首页路径", "Homepage path")).setDesc(ui("填写笔记或空间路径。留空使用 Obsidian 启动文件或 Home.md。", "Enter a note or space path. Leave blank to use the startup file or Home.md."))
        .addText(text => {
          text.setPlaceholder("Home.md").setValue(this.host.superstate.settings.homepagePath || "");
          text.inputEl.setAttribute("aria-label", ui("首页路径", "Homepage path"));
          text.inputEl.addEventListener("change", () => {
            this.host.superstate.settings.homepagePath = text.getValue().trim();
            void this.host.saveSettings();
          });
        });
      addPaletteSetting(rows, this.app);
      return;
    }
    const page = pageId === "reader" ? this.reader : pageId === "workspace" ? this.workspace : this.toolbar;
    if (page) {
      this.shown = page;
      page.containerEl = body;
      page.display();
    }
  }

  private releasePage() {
    this.shown?.hide();
    this.shown = undefined;
    this.shell = undefined;
  }

  hide() {
    this.releasePage();
    this.current = "index";
    super.hide();
  }
}
