import { ui } from "./ai-reader/ui-language";
import { App, Notice, PluginSettingTab, Setting } from "obsidian";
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
    void this.plugin.saveSettings().catch(() => new Notice(ui("保存模型设置失败，请重试。", "Could not save model settings. Try again.")));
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
    const section = (name: string) => {
      const group = containerEl.createEl("section", {cls: "air-settings-section"});
      group.createEl("h3", {text: name});
      return group.createDiv("air-settings-rows");
    };
    const connection = section(ui("模型连接", "Model connection"));
    let revision = 0;
    const connectionChanged = () => {
      revision++;
      result.setText("");
      delete result.dataset.state;
      save();
    };

    new Setting(connection)
      .setName(ui("接口格式", "API format"))
      .addDropdown(d => d
        .addOption("chat", "OpenAI · Chat Completions")
        .addOption("responses", "OpenAI · Responses")
        .addOption("anthropic", "Anthropic · Messages")
        .setValue(s.apiFormat)
        .onChange(v => { s.apiFormat = v as typeof s.apiFormat; connectionChanged(); }));

    new Setting(connection)
      .setName(ui("服务地址", "Base URL")).setDesc(ui("填写服务商提供的 API 基础地址。", "Enter the API base URL from your provider."))
      .addText(t => t.setPlaceholder("https://api.openai.com/v1").setValue(s.baseURL)
        .onChange(v => { s.baseURL = v.trim(); connectionChanged(); }));

    new Setting(connection)
      .setName(ui("API 密钥", "API key"))
      .addText(t => {
        t.inputEl.type = "password";
        t.inputEl.autocomplete = "off";
        t.setValue(s.apiKey).onChange(v => { s.apiKey = v.trim(); connectionChanged(); });
      });

    new Setting(connection)
      .setName(ui("模型 ID", "Model ID")).setDesc(ui("与服务商模型列表中的名称一致。", "Use the model identifier listed by your provider."))
      .addText(t => t.setPlaceholder("gpt-4o-mini").setValue(s.model)
        .onChange(v => { s.model = v.trim(); connectionChanged(); }));

    const test = new Setting(connection).setName(ui("连接测试", "Connection test"));
    const result = test.descEl.createSpan({cls: "air-settings-result", attr: {role: "status"}});
    test.addButton(b => b.setButtonText(ui("测试连接", "Test connection")).onClick(async () => {
      const started = revision;
      b.setDisabled(true);
      result.setText(ui("正在等待模型响应…", "Waiting for the model…"));
      delete result.dataset.state;
      try {
        const message = await this.runTest();
        if (started === revision) { result.setText(message); result.dataset.state = "success"; }
      } catch (error) {
        if (started === revision) { result.setText(error.message || String(error)); result.dataset.state = "error"; }
      } finally { b.setDisabled(false); }
    }));

    const reading = section(ui("回答与上下文", "Responses"));
    new Setting(reading)
      .setName(ui("回答语言", "Response language")).setDesc(ui("用于 AI 回答和选文翻译", "Language for answers and translations of selected text."))
      .addDropdown((d) => d.addOption("中文", "中文").addOption("English", "English").addOption("日本語", "日本語")
        .setValue(s.language).onChange(v => { s.language = v; save(); }));

    new Setting(reading)
      .setName(ui("联网搜索密钥", "Web search API key")).setDesc(ui("使用 Serper 搜索网页时填写。", "Required to search the web with Serper."))
      .addText((t) => { t.setPlaceholder(ui("serper.dev — web_search 必填", "Serper API key")).setValue(s.serperKey).onChange(v => { s.serperKey = v.trim(); save(); }); t.inputEl.type = "password"; });

    const disclosure = containerEl.createEl("details", {cls: "air-settings-advanced"});
    disclosure.createEl("summary", {text: ui("高级生成参数", "Advanced generation settings")});
    const advanced = disclosure.createDiv("air-settings-rows");
    new Setting(advanced)
      .setName(ui("采样温度", "Temperature"))
      .addText((t) => t.setValue(String(s.temperature)).onChange(v => { s.temperature = v.trim(); save(); }));

    new Setting(advanced)
      .setName(ui("上下文字符上限", "Context character limit")).setDesc(ui("注入正文的字符上限", "Maximum number of document characters sent as context."))
      .addText((t) => t.setValue(String(s.maxChars)).onChange(v => { const n = parseInt(v, 10); s.maxChars = isNaN(n) ? 60000 : n; save(); }));

    new Setting(advanced)
      .setName(ui("回答长度上限（token）", "Response token limit")).setDesc(ui("填 0 采用服务端默认上限", "Set to 0 to use the default limit."))
      .addText((t) => t.setValue(String(s.maxTokens)).onChange(v => { const n = parseInt(v, 10); s.maxTokens = isNaN(n) ? 0 : n; save(); }));

    this.labelControls(containerEl);
  }

  displayEditorPreferences(editing: HTMLElement) {
    editing.addClass("air-settings", "air-settings-rows");
    const prefs = this.plugin.editorPreferences;
    for (const [key, name] of [
      ["twitterEmoji", ui("在阅读视图和表情选择器中显示 Twitter Emoji（通过 CDN 加载）", "Show Twitter emoji in Reading view and the emoji picker (loaded from a CDN)")],
      ["cardMenu", ui("在编辑器右键菜单中显示链接卡片操作", "Show link card actions in the editor context menu")],
      ["cardAutoPaste", ui("粘贴网址时自动生成链接卡片", "Create a link card when pasting a URL")],
    ] as const) {
      new Setting(editing).setName(name).addToggle(toggle => toggle.setValue(prefs[key])
        .onChange(async value => { prefs[key] = value; await this.plugin.saveEditorPreferences(); }));
    }

    this.labelControls(editing);
  }

  private labelControls(containerEl: HTMLElement) {
    containerEl.querySelectorAll<HTMLElement>(".setting-item").forEach(row => {
      const label = row.querySelector(".setting-item-name")?.textContent;
      const field = row.querySelector<HTMLElement>("input, select, .checkbox-container");
      if (label && field) field.setAttribute("aria-label", label);
    });
  }

  private async runTest(): Promise<string> {
    const llm = this.plugin.llm;
    if (!llm.normBase()) throw new Error(ui("请先填写服务地址。", "Enter a base URL first."));
    const s = this.plugin.settings;
    if (!s.apiKey) throw new Error(ui("请先填写 API 密钥。", "Enter an API key first."));
    if (!s.model) throw new Error(ui("请先填写模型 ID。", "Enter a model ID first."));
    const fmt = llm.fmt();
    const msgs = [{ role: "user", content: "ping" }];
    const url = llm.endpointFor(fmt);
    const body = fmt === "responses"
      ? {model: s.model, input: msgs, max_output_tokens: 16, stream: false}
      : {model: s.model, messages: msgs, max_tokens: 16, stream: false};
    const resp = await httpText(url, { method: "POST", headers: llm.headersFor(fmt), body: JSON.stringify(body) }, { retries: 0 });
    if (!resp.ok) throw new Error("HTTP " + resp.status + " @ " + url + "\n" + resp.text.slice(0, 600));
    let data: any; try { data = JSON.parse(resp.text); } catch (e) { throw new Error(ui("响应不是 JSON @ ", "Invalid JSON response from ") + url + "\n" + resp.text.slice(0, 600)); }
    if (data.error) throw new Error(data.error.message || JSON.stringify(data.error));
    return ui("连接成功 · ", "Connected · ") + (data.model || s.model);
  }
}
