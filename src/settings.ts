import { App, Notice, PluginSettingTab, Setting, setIcon } from "obsidian";
import "./ai-reader/settings.css";
import { httpText } from "./net";
import type AIReaderPlugin from "./ai-reader/plugin";

export class AIReaderSettingTab extends PluginSettingTab {
  private saveTimer?: ReturnType<typeof setTimeout>;

  constructor(app: App, private plugin: AIReaderPlugin) { super(app, plugin.host); }

  private flushSettings() {
    if (this.saveTimer === undefined) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    void this.plugin.saveSettings().catch(() => new Notice("保存模型设置失败，请重试。"));
  }

  hide() {
    this.flushSettings();
    super.hide();
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    const s = this.plugin.settings;
    const save = () => {
      clearTimeout(this.saveTimer);
      this.saveTimer = setTimeout(() => this.flushSettings(), 300);
    };

    containerEl.addClass("air-settings");
    containerEl.createEl("h2", {text: "模型与对话"});
    const section = (name: string, icon: string) => {
      const group = containerEl.createEl("section", {cls: "air-settings-section"});
      const header = group.createEl("h3");
      setIcon(header.createSpan({cls: "air-settings-icon", attr: {"aria-hidden": "true"}}), icon);
      header.createSpan({text: name});
      return group.createDiv("air-settings-rows");
    };
    const connection = section("模型连接", "plug-zap");
    let revision = 0;
    const connectionChanged = () => {
      revision++;
      result.setText("");
      delete result.dataset.state;
      save();
    };

    new Setting(connection)
      .setName("接口格式")
      .addDropdown(d => d
        .addOption("chat", "OpenAI · Chat Completions")
        .addOption("responses", "OpenAI · Responses")
        .addOption("anthropic", "Anthropic · Messages")
        .setValue(s.apiFormat)
        .onChange(v => { s.apiFormat = v as typeof s.apiFormat; connectionChanged(); }));

    new Setting(connection)
      .setName("服务地址").setDesc("填写服务商提供的 API 基础地址。")
      .addText(t => t.setPlaceholder("https://api.openai.com/v1").setValue(s.baseURL)
        .onChange(v => { s.baseURL = v.trim(); connectionChanged(); }));

    new Setting(connection)
      .setName("API 密钥")
      .addText(t => {
        t.inputEl.type = "password";
        t.inputEl.autocomplete = "off";
        t.setValue(s.apiKey).onChange(v => { s.apiKey = v.trim(); connectionChanged(); });
      });

    new Setting(connection)
      .setName("模型 ID").setDesc("与服务商模型列表中的名称一致。")
      .addText(t => t.setPlaceholder("gpt-4o-mini").setValue(s.model)
        .onChange(v => { s.model = v.trim(); connectionChanged(); }));

    const test = new Setting(connection).setName("连接测试");
    const result = test.descEl.createSpan({cls: "air-settings-result", attr: {role: "status"}});
    test.addButton(b => b.setButtonText("测试连接").onClick(async () => {
      const started = revision;
      b.setDisabled(true);
      result.setText("正在等待模型响应…");
      delete result.dataset.state;
      try {
        const message = await this.runTest();
        if (started === revision) { result.setText(message); result.dataset.state = "success"; }
      } catch (error) {
        if (started === revision) { result.setText(error.message || String(error)); result.dataset.state = "error"; }
      } finally { b.setDisabled(false); }
    }));

    const reading = section("回答与上下文", "message-square-text");
    new Setting(reading)
      .setName("回答语言").setDesc("用于 AI 回答和选文翻译")
      .addDropdown((d) => d.addOption("中文", "中文").addOption("English", "English").addOption("日本語", "日本語")
        .setValue(s.language).onChange(v => { s.language = v; save(); }));

    new Setting(reading)
      .setName("采样温度")
      .addText((t) => t.setValue(String(s.temperature)).onChange(v => { s.temperature = v.trim(); save(); }));

    new Setting(reading)
      .setName("上下文字符上限").setDesc("注入正文的字符上限")
      .addText((t) => t.setValue(String(s.maxChars)).onChange(v => { const n = parseInt(v, 10); s.maxChars = isNaN(n) ? 60000 : n; save(); }));

    new Setting(reading)
      .setName("回答长度上限（token）").setDesc("填 0 采用服务端默认上限")
      .addText((t) => t.setValue(String(s.maxTokens)).onChange(v => { const n = parseInt(v, 10); s.maxTokens = isNaN(n) ? 0 : n; save(); }));

    new Setting(reading)
      .setName("联网搜索密钥").setDesc("使用 Serper 搜索网页时填写。")
      .addText((t) => { t.setPlaceholder("serper.dev — web_search 必填").setValue(s.serperKey).onChange(v => { s.serperKey = v.trim(); save(); }); t.inputEl.type = "password"; });

    const editing = section("编辑工具", "pencil-line");
    const prefs = this.plugin.editorPreferences;
    for (const [key, name] of [
      ["twitterEmoji", "在阅读视图和表情选择器中显示 Twitter Emoji（通过 CDN 加载）"],
      ["cardMenu", "在编辑器右键菜单中显示链接卡片操作"],
      ["cardAutoPaste", "粘贴网址时自动生成链接卡片"],
    ] as const) {
      new Setting(editing).setName(name).addToggle(toggle => toggle.setValue(prefs[key])
        .onChange(async value => { prefs[key] = value; await this.plugin.saveEditorPreferences(); }));
    }

    containerEl.querySelectorAll<HTMLElement>(".setting-item").forEach(row => {
      const label = row.querySelector(".setting-item-name")?.textContent;
      const field = row.querySelector<HTMLElement>("input, select, .checkbox-container");
      if (label && field) field.setAttribute("aria-label", label);
    });
  }

  private async runTest(): Promise<string> {
    const llm = this.plugin.llm;
    if (!llm.normBase()) throw new Error("请先填写服务地址。");
    const s = this.plugin.settings;
    if (!s.apiKey) throw new Error("请先填写 API 密钥。");
    if (!s.model) throw new Error("请先填写模型 ID。");
    const fmt = llm.fmt();
    const msgs = [{ role: "user", content: "ping" }];
    const url = llm.endpointFor(fmt);
    const body = fmt === "responses"
      ? {model: s.model, input: msgs, max_output_tokens: 16, stream: false}
      : {model: s.model, messages: msgs, max_tokens: 16, stream: false};
    const resp = await httpText(url, { method: "POST", headers: llm.headersFor(fmt), body: JSON.stringify(body) }, { retries: 0 });
    if (!resp.ok) throw new Error("HTTP " + resp.status + " @ " + url + "\n" + resp.text.slice(0, 600));
    let data: any; try { data = JSON.parse(resp.text); } catch (e) { throw new Error("响应不是 JSON @ " + url + "\n" + resp.text.slice(0, 600)); }
    if (data.error) throw new Error(data.error.message || JSON.stringify(data.error));
    return "连接成功 · " + (data.model || s.model);
  }
}
