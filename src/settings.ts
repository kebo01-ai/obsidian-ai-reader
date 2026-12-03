import { App, PluginSettingTab, Setting } from "obsidian";
import { httpText } from "./net";
import type AIReaderPlugin from "./ai-reader/plugin";

export class AIReaderSettingTab extends PluginSettingTab {
  constructor(app: App, private plugin: AIReaderPlugin) { super(app, plugin.host); }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    const s = this.plugin.settings;
    let saveTimer: ReturnType<typeof setTimeout> | null = null;
    const save = () => {
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => { saveTimer = null; void this.plugin.saveSettings(); }, 300);
    };

    containerEl.addClass("air-settings");
    containerEl.createEl("h2", { text: "AI Reader" });
    const section = (name: string) => {
      const group = containerEl.createEl("section", {cls: "air-settings-section"});
      group.createEl("h3", {text: name});
      return group;
    };
    const connection = section("模型连接");

    new Setting(connection)
      .setName("接口格式").setDesc("chat-completions / responses / anthropic")
      .addDropdown((d) => d
        .addOption("chat", "OpenAI /chat/completions")
        .addOption("responses", "OpenAI /responses")
        .addOption("anthropic", "Anthropic /messages")
        .setValue(s.apiFormat)
        .onChange(async (v) => { s.apiFormat = v as any; await save(); }));

    new Setting(connection)
      .setName("服务地址").setDesc("仅填域名时自动补全 /v1 并使用 HTTPS")
      .addText((t) => t.setPlaceholder("https://api.openai.com/v1").setValue(s.baseURL)
        .onChange(async (v) => { s.baseURL = v.trim(); await save(); }));

    new Setting(connection)
      .setName("API 密钥")
      .addText((t) => { t.setValue(s.apiKey).onChange(async (v) => { s.apiKey = v.trim(); await save(); }); t.inputEl.type = "password"; });

    new Setting(connection)
      .setName("模型")
      .addText((t) => t.setPlaceholder("gpt-4o-mini").setValue(s.model)
        .onChange(async (v) => { s.model = v.trim(); await save(); }));

    const test = new Setting(connection).setName("连接状态");
    const result = test.descEl.createSpan({ text: "" });
    test.addButton((b) => b.setButtonText("测试连接").onClick(async () => {
      result.setText("…"); result.style.color = "";
      try {
        const txt = await this.runTest();
        result.setText(txt); result.style.color = "var(--text-success)";
      } catch (e: any) { result.setText(String(e.message || e)); result.style.color = "var(--text-error)"; }
    }));

    const reading = section("回答与上下文");
    new Setting(reading)
      .setName("回答语言").setDesc("用于 AI 回答和选文翻译")
      .addDropdown((d) => d.addOption("中文", "中文").addOption("English", "English").addOption("日本語", "日本語")
        .setValue(s.language).onChange(async (v) => { s.language = v; await save(); }));

    new Setting(reading)
      .setName("采样温度")
      .addText((t) => t.setValue(String(s.temperature)).onChange(async (v) => { s.temperature = v.trim(); await save(); }));

    new Setting(reading)
      .setName("上下文字符上限").setDesc("注入正文的字符上限")
      .addText((t) => t.setValue(String(s.maxChars)).onChange(async (v) => { const n = parseInt(v, 10); s.maxChars = isNaN(n) ? 60000 : n; await save(); }));

    new Setting(reading)
      .setName("回答长度上限（token）").setDesc("填 0 采用服务端默认上限")
      .addText((t) => t.setValue(String(s.maxTokens)).onChange(async (v) => { const n = parseInt(v, 10); s.maxTokens = isNaN(n) ? 0 : n; await save(); }));

    new Setting(reading)
      .setName("联网搜索密钥").setDesc("使用 Serper 搜索网页时填写。")
      .addText((t) => { t.setPlaceholder("serper.dev — web_search 必填").setValue(s.serperKey).onChange(async (v) => { s.serperKey = v.trim(); await save(); }); t.inputEl.type = "password"; });

    const editing = section("编辑工具");
    const prefs = this.plugin.editorPreferences;
    for (const [key, name] of [
      ["twitterEmoji", "在阅读视图和表情选择器中显示 Twitter Emoji（通过 CDN 加载）"],
      ["cardMenu", "在编辑器右键菜单中显示链接卡片操作"],
      ["cardAutoPaste", "粘贴网址时自动生成链接卡片"],
    ] as const) {
      new Setting(editing).setName(name).addToggle(toggle => toggle.setValue(prefs[key])
        .onChange(async value => { prefs[key] = value; await this.plugin.saveEditorPreferences(); }));
    }
  }

  private async runTest(): Promise<string> {
    const llm = this.plugin.llm;
    const base = llm.normBase();
    if (!base) throw new Error("Base URL 为空");
    const s = this.plugin.settings;
    if (!s.apiKey) throw new Error("API Key 为空");
    const fmt = llm.fmt();
    const msgs = [{ role: "user", content: "ping" }];
    let url: string, body: any;
    if (fmt === "responses") { url = base + "/responses"; body = { model: s.model, input: msgs, max_output_tokens: 16, stream: false }; }
    else if (fmt === "anthropic") { url = base + "/messages"; body = { model: s.model, messages: msgs, max_tokens: 16, stream: false }; }
    else { url = base + "/chat/completions"; body = { model: s.model, messages: msgs, max_tokens: 16, stream: false }; }
    const resp = await httpText(url, { method: "POST", headers: llm.headersFor(fmt), body: JSON.stringify(body) }, { retries: 0 });
    if (!resp.ok) throw new Error("HTTP " + resp.status + " @ " + url + "\n" + resp.text.slice(0, 600));
    let data: any; try { data = JSON.parse(resp.text); } catch (e) { throw new Error("响应不是 JSON @ " + url + "\n" + resp.text.slice(0, 600)); }
    if (data.error) throw new Error(data.error.message || JSON.stringify(data.error));
    return "OK · " + (data.model || s.model || "连通") + " · " + fmt;
  }
}
