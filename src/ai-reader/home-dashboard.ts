import { App, MarkdownRenderChild, Modal, Notice, Plugin, TFile, setIcon } from "obsidian";
import { Pin, readPins, updatePins } from "./home-pins";
import { localEndpoint, probeMcp } from "./home-mcp";

function iconButton(parent: HTMLElement, icon: string, label: string) {
  const b = parent.createEl("button", {cls:"clickable-icon", attr:{type:"button",title:label,"aria-label":label}});
  setIcon(b, icon);
  return b;
}

class PinsModal extends Modal {
  constructor(app: App, private file: TFile, private original: string, private pins: Pin[]) { super(app); }

  onOpen() {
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
        await this.app.vault.process(this.file, text => updatePins(text,this.original,this.pins));
        this.close();
      } catch (e) { new Notice(e.message); }
      finally { save.disabled = false; }
    };
  }
}

class EndpointModal extends Modal {
  constructor(app: App, private value: string, private apply: (value: string) => void) { super(app); }

  onOpen() {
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
  constructor(el: HTMLElement, private app: App, private file: TFile) { super(el); }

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
    const manage = root.createEl("button",{cls:"air-home-manage"});
    setIcon(manage.createSpan(),"sliders-horizontal");
    manage.createSpan({text:"管理置顶网址"});
    manage.onclick = async () => {
      try {
        const {original,pins} = readPins(await this.app.vault.read(this.file));
        new PinsModal(this.app,this.file,original,pins).open();
      } catch (e) { new Notice(e.message); }
    };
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
    if (!endpoint) { this.lastStatus.setText("尚未配置本机端点"); return; }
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

export function registerHomeDashboard(plugin: Plugin) {
  plugin.registerMarkdownCodeBlockProcessor("ai-reader-home", (_source, el, ctx) => {
    const file = plugin.app.vault.getAbstractFileByPath(ctx.sourcePath);
    if (file instanceof TFile) ctx.addChild(new HomeControls(el, plugin.app, file));
  });
}
