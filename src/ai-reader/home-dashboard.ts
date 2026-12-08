import { connectionIndicators } from "./mcp/status";
import { App, MarkdownRenderChild, type MarkdownPostProcessorContext, Modal, Notice, TFile, setIcon } from "obsidian";
import type MakeMDPlugin from "../main";
import { openWorkbenchTools } from "./workbench-tools";
import { HomePulseSource } from "./home-pulse-source";
import { HomeActivity } from "./home-activity";
import { HomeStudio } from "./home-studio";
import { mountReadingAtlas } from "./reading-atlas";
import { parseHomeWidget } from "./home-widget-config";
import { addHomeWidgetEditButton, prepareHomeWidgetEdit } from "./home-widget-editor";
import { Pin, readPins, updatePins } from "./home-pins";
import { openPrivateHome } from "./home-private";
import { HomeRay } from "./home-ray";
import { localEndpoint, probeMcp } from "./home-mcp";

function iconButton(parent: HTMLElement, icon: string, label: string) {
  const b = parent.createEl("button", {cls:"clickable-icon", attr:{type:"button",title:label,"aria-label":label}});
  setIcon(b, icon);
  return b;
}

class PinsModal extends Modal {
  constructor(app: App, private pins: Pin[], private savePins: (pins: Pin[]) => Promise<unknown>) { super(app); }

  onOpen() {
    this.modalEl.addClass("air-dialog");
    this.titleEl.setText("管理置顶网址");
    const body = this.contentEl;
    const list = body.createDiv("air-home-pin-editor");
    const draw = () => {
      list.empty();
      this.pins.forEach((pin, index) => {
        const row = list.createDiv("air-home-edit-row");
        const fields = row.createDiv("air-home-edit-fields");
        const name = fields.createEl("input", {attr:{type:"text", placeholder:"显示名称", "aria-label":"网址名称 " + (index+1)}});
        name.value = pin.label;
        name.oninput = () => { pin.label = name.value; };
        const url = fields.createEl("input", {attr:{type:"url",placeholder:"https://", "aria-label":"网址 " + (index+1)}});
        url.value = pin.url;
        url.oninput = () => { pin.url = url.value; };
        const actions = row.createDiv("air-home-edit-actions");
        for (const [icon,label,step] of [["arrow-up","上移",-1],["arrow-down","下移",1]] as const) {
          const b = iconButton(actions,icon,label);
          const target = index + step;
          b.disabled = target < 0 || target >= this.pins.length;
          b.onclick = () => {
            [this.pins[index], this.pins[target]] = [this.pins[target], this.pins[index]];
            draw();
            list.children[target]?.querySelector("input")?.focus();
          };
        }
        iconButton(actions,"x","移除此网址").onclick = () => { this.pins.splice(index,1); draw(); };
      });
    };
    draw();
    const footer = body.createDiv("modal-button-container");
    footer.createEl("button",{text:"添加网址"}).onclick = () => {
      this.pins.push({label:"", url:""}); draw();
      list.lastElementChild?.querySelector("input")?.focus();
    };
    const save = footer.createEl("button",{text:"保存",cls:"mod-cta"});
    save.onclick = async () => {
      save.disabled = true;
      try {
        await this.savePins(this.pins);
        this.close();
      } catch (e) { new Notice(e.message); }
      finally { save.disabled = false; }
    };
  }
}

function managePins(app: App, file: TFile, block?: {source: string; el: HTMLElement; ctx: MarkdownPostProcessorContext}) {
  void app.vault.read(file).then(text => {
    const {original, pins} = readPins(block?.source ?? text);
    const replace = block && prepareHomeWidgetEdit(text, block.source, block.ctx.getSectionInfo(block.el));
    new PinsModal(app, pins, values => app.vault.process(file, current => replace
      ? replace(current, updatePins(block.source, original, values))
      : updatePins(current, original, values))).open();
  }).catch(error => new Notice(error.message));
}

function renderShortcuts(el: HTMLElement, source: string, app: App, file: TFile, ctx: MarkdownPostProcessorContext) {
  el.empty();
  const nav = el.createEl("nav", {cls: "air-home-shortcuts", attr: {"aria-label": "常用网址"}});
  nav.createSpan({cls: "air-shortcuts-label", text: "常用网址"});
  try {
    const {pins} = readPins(source);
    let overflow: HTMLElement;
    pins.forEach(({label, url}, index) => {
      if (index === 4) {
        const more = nav.createEl("details", {cls: "air-home-more"});
        more.createEl("summary", {text: "更多 (" + (pins.length - index) + ")"});
        overflow = more.createDiv("air-home-extra-links");
      }
      const host = new URL(url).hostname;
      const link = (overflow ?? nav).createEl("a", {cls: "external-link", attr: {href: url, target: "_blank", rel: "noopener noreferrer"}});
      const icon = host === "github.com" ? "github" : host === "arxiv.org" ? "book-open" : host === "www.google.com" ? "search" : "link";
      setIcon(link.createSpan(), icon);
      link.createSpan({text: label});
    });
  } catch (error) {
    nav.createSpan({text: error.message});
  }
  const editPins = iconButton(nav, "sliders-horizontal", "管理置顶网址");
  editPins.onclick = async () => {
    if (editPins.disabled) return;
    editPins.disabled = true;
    try { await managePins(app, file, {source, el, ctx}); } finally { editPins.disabled = false; }
  };
}

class EndpointModal extends Modal {
  constructor(app: App, private value: string, private apply: (value: string) => void) { super(app); }

  onOpen() {
    this.modalEl.addClass("air-dialog");
    this.titleEl.setText("本机 MCP 地址");
    const form = this.contentEl.createEl("form", {cls:"air-home-endpoint"});
    const label = form.createEl("label", {text:"Streamable HTTP 端点"});
    const input = label.createEl("input", {attr:{type:"url", placeholder:"http://127.0.0.1:端口/mcp"}});
    input.value = this.value;
    form.createEl("small",{text:"保存在本机。清空地址可关闭检测。"});
    form.createDiv("modal-button-container").createEl("button",{text:"保存",cls:"mod-cta",attr:{type:"submit"}});
    form.onsubmit = ev => {
      ev.preventDefault();
      try { this.apply(input.value.trim() ? localEndpoint(input.value).href : ""); this.close(); }
      catch (e) { new Notice(e.message); }
    };
    input.focus();
  }
}

class HomeControls extends MarkdownRenderChild {
  private controller?: AbortController;
  private lastStatus!: HTMLElement;
  private refresh!: HTMLButtonElement;
  constructor(el: HTMLElement, private app: App, private file: TFile, private mode: string, private host: MakeMDPlugin) { super(el); }

  private endpoint(value?: string): string {
    const key = "ai-reader:home-mcp-endpoint";
    if (this.app.loadLocalStorage && this.app.saveLocalStorage) {
      if (value !== undefined) this.app.saveLocalStorage(key,value || null);
      return this.app.loadLocalStorage(key) || "";
    }
    const fallback = key + ":" + this.app.vault.adapter.getResourcePath(this.app.vault.configDir);
    if (value !== undefined) localStorage.setItem(fallback,value);
    return localStorage.getItem(fallback) || "";
  }

  onload() {
    const root = this.containerEl;
    root.empty();
    root.addClass("air-home-controls");
    if (this.mode === "desk") {
      const privateFile = root.createEl("button", {cls: "air-home-manage"});
      setIcon(privateFile.createSpan(), "key-round");
      privateFile.createSpan({text: "密钥与配置"});
      privateFile.onclick = () => { void openPrivateHome(this.app); };
    } else if (!this.mode) {
      const manage = root.createEl("button",{cls:"air-home-manage"});
      setIcon(manage.createSpan(),"sliders-horizontal");
      manage.createSpan({text:"管理置顶网址"});
      manage.onclick = () => managePins(this.app, this.file);
    }
    const service = this.host.vaultMcp;
    if (service) {
      const owned = root.createDiv("air-home-service");
      setIcon(owned.createSpan("air-home-service-icon"), "plug");
      const info = owned.createDiv("air-home-service-info");
      info.createEl("strong", {text:"AI-Reader MCP"});
      const state = info.createDiv({cls:"air-home-service-state", attr:{role:"status"}});
      const updateIndicators = connectionIndicators(state);
      const activity = info.createDiv("air-home-service-state");
      this.register(service.watch(() => {
        updateIndicators(service.localState, service.remoteState);
        const read = service.lastRead;
        activity.hidden = !read;
        if (read) activity.setText("最近读取 · " + read.agent + " · " + read.at.toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"}));
      }));
      iconButton(owned,"settings-2","配置 MCP Server").onclick = () => this.host.openMcpSettings();
      if (!this.endpoint()) return;
    }
    const panel = root.createDiv("air-home-service");
    const emblem = panel.createSpan("air-home-service-icon");
    setIcon(emblem,"plug");
    const content = panel.createDiv("air-home-service-info");
    content.createEl("strong",{text:"Obsidian MCP"});
    this.lastStatus = content.createDiv({cls:"air-home-service-state",attr:{role:"status"}});
    this.refresh = iconButton(panel,"refresh-cw","重新检测 MCP");
    this.refresh.onclick = () => { void this.check(); };
    iconButton(panel,"settings-2","设置本机 MCP 地址").onclick = () => {
      new EndpointModal(this.app,this.endpoint(),value => { this.endpoint(value); void this.check(); }).open();
    };
    void this.check();
  }

  private async check() {
    this.controller?.abort();
    const controller = this.controller = new AbortController();
    const endpoint = this.endpoint();
    this.lastStatus.removeAttribute("data-state");
    this.refresh.disabled = true;
    if (!endpoint) { this.lastStatus.setText("未配置端点"); return; }
    this.lastStatus.setText("正在检测握手…");
    try {
      const status = await probeMcp(endpoint, controller.signal);
      if (controller.signal.aborted) return;
      this.lastStatus.dataset.state = status.state;
      const time = new Date().toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"});
      this.lastStatus.setText(status.text + "（" + time + " 检测）");
    } catch (e) {
      if (!controller.signal.aborted) this.lastStatus.setText(e.message);
    } finally { if (!controller.signal.aborted) this.refresh.disabled = false; }
  }

  onunload() { this.controller?.abort(); }
}

export function registerHomeDashboard(plugin: MakeMDPlugin) {
  let sourceIndex: HomePulseSource;
  const pulse = () => sourceIndex ??= new HomePulseSource(plugin.app, plugin.manifest.id);
  plugin.registerMarkdownCodeBlockProcessor("ai-reader-home", (source, el, ctx) => {
    const file = plugin.app.vault.getAbstractFileByPath(ctx.sourcePath);
    if (!(file instanceof TFile)) return;
    const mode = source.trim();
    if (mode.startsWith("<!-- ai-reader:pins -->")) {
      renderShortcuts(el, source, plugin.app, file, ctx);
      return;
    }
    if (mode.split(/\r?\n/, 1)[0] === "ray") {
      ctx.addChild(new HomeRay(el, plugin.app, source, async () => {
        const apply = prepareHomeWidgetEdit(await plugin.app.vault.read(file), source, ctx.getSectionInfo(el));
        return async updated => { await plugin.app.vault.process(file, current => apply(current, updated)); };
      }));
      return;
    }
    if (!mode || mode === "desk" || mode === "mcp") {
      ctx.addChild(new HomeControls(el, plugin.app, file, mode, plugin));
      return;
    }
    let widget: ReturnType<typeof parseHomeWidget>;
    try {
      widget = parseHomeWidget(source);
      if (!widget) throw new Error("无法识别首页小组件：" + mode.split("\n", 1)[0]);
    } catch (error) {
      el.createEl("p", {cls: "air-widget-error", text: error.message});
      return;
    }
    const {kind, options} = widget;
    const edit = (parent: HTMLElement) => addHomeWidgetEditButton(parent, plugin.app, file, ctx, source, kind, options, el);
    if (kind === "studio") {
      const open = async (file: TFile) => {
        try {
          const reader = plugin.aiReader;
          if (!reader?.conversations) { new Notice("AI 对话正在加载，请稍后再试。"); return; }
          const workspace = plugin.app.workspace;
          const existing = workspace.getLeavesOfType(file.extension.toLowerCase() === "pdf" ? "pdf" : "markdown")
            .find(leaf => leaf.getViewState().state?.file === file.path);
          if (existing) await workspace.revealLeaf(existing);
          else await workspace.getLeaf("tab").openFile(file);
          await reader.activateView(file);
        } catch { new Notice("打开 AI 对话失败，请重试。"); }
      };
      ctx.addChild(new HomeStudio(el, plugin.app, file, options, options.pulse === true ? pulse() : undefined,
        () => plugin.aiReader, selected => void open(selected), () => openWorkbenchTools(plugin), edit));
    } else if (kind === "pulse") {
      ctx.addChild(new HomeActivity(el.createDiv("air-pulse-embed"), plugin.app, pulse(), () => plugin.aiReader, options, edit));
    } else {
      const owner = new MarkdownRenderChild(el);
      ctx.addChild(owner);
      const panel = el.createDiv("air-studio air-atlas-widget");
      const header = panel.createDiv("air-studio-header");
      mountReadingAtlas(header.createDiv("air-studio-atlas"), plugin.app, file, owner, options);
      edit(header);
    }
  });
}
