/* Reader-selection popup + editor context-menu entries.
 * Ported from zotero-ai-reader's onSelectionPopup / onReaderContextMenu /
 * _explainMessages. In Obsidian the "reader" is the Markdown editor; explain is
 * grounded with retrieval over the note + recent chat, streamed into a floating
 * glass popover, with copy and write-to-note actions. */
import { Component, Editor, MarkdownRenderer, MarkdownView, Menu, Notice, setIcon, TFile } from "obsidian";
import type AIReaderPlugin from "./ai-reader/plugin";
import { historyForModel } from "./ai-reader/citation-evidence";
import { Block, ChatMessage } from "./types";
import { onWorkspaceDocument } from "./ai-reader/workspace-documents";
import { buildRetrievedContext } from "./retrieval";

export function registerSelectionUI(plugin: AIReaderPlugin) {
  // context-menu entries (reliable fallback, always available)
  plugin.host.registerEvent(plugin.app.workspace.on("editor-menu", (menu: Menu, editor: Editor, view: MarkdownView) => {
    const text = (editor.getSelection() || "").trim();
    if (!text || !plugin.settings.apiKey) return;
    const lang = plugin.settings.language || "中文";
    menu.addItem((i) => i.setTitle("AI 对话：引用到当前对话").setIcon("bot").onClick(() => quoteToSidebar(plugin, view.file, text)));
    menu.addItem((i) => i.setTitle("AI 对话：解释").setIcon("message-square").onClick(() => explainToSidebar(plugin, view.file, text)));
    menu.addItem((i) => i.setTitle("AI 对话：翻译").setIcon("languages").onClick(async () => {
      const ans = await plugin.llm.callLLM([{ role: "system", content: "You are a professional translator. Translate into " + lang + ". Output only the translation." }, { role: "user", content: text }]).catch((e) => "翻译失败：" + e.message);
      new Notice(ans.slice(0, 500));
    }));
  }));

  // floating popup on selection
  onWorkspaceDocument(plugin.host, doc => {
    const popup = new SelectionPopup(plugin, doc);
    const mouse = (event: MouseEvent) => popup.onMouseUp(event);
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") popup.hide(); };
    doc.addEventListener("mouseup", mouse);
    doc.addEventListener("keydown", key);
    return () => {
      doc.removeEventListener("mouseup", mouse);
      doc.removeEventListener("keydown", key);
      popup.hide();
    };
  });
}

function activeMarkdown(plugin: AIReaderPlugin): { view: MarkdownView; editor: Editor } | null {
  const view = plugin.app.workspace.getActiveViewOfType(MarkdownView);
  if (view && view.editor) return { view, editor: view.editor };
  return null;
}

function quoteToSidebar(plugin: AIReaderPlugin, file: TFile | null, text: string) {
  if (!file) return;
  plugin.activateView().then(async view => {
    if (!view) return;
    if (!view.activePath()) await view.askDocument(file);
    view.quoteIntoComposer(text, file.path);
  });
}
function explainToSidebar(plugin: AIReaderPlugin, file: TFile | null, text: string) {
  if (!file) return;
  plugin.activateView(file).then(p => {
    if (p?.activePath() === file.path) p.send("请结合上下文解释这段原文，并指出它在文档中的作用：\n“" + text + "”", { broad: false });
  });
}

// Grounded explain messages (ported _explainMessages).
export async function explainMessages(plugin: AIReaderPlugin, file: TFile | null, text: string): Promise<ChatMessage[]> {
  const lang = plugin.settings.language || "中文";
  let ctx = "";
  let blocks: Block[] = [];
  if (file) {
    try {
      blocks = await plugin.markdownBlocks.get(file);
      ctx = buildRetrievedContext(blocks, text, Number(plugin.settings.maxChars) || 60000);
    } catch { /* The selected passage can still be explained on its own. */ }
  }
  const current = plugin.conversations.items.get(plugin.conversations.lastId);
  const hist = (current && current.path === file?.path && plugin.chatStore.get(current.id)) || [];
  const sys = "You explain excerpts from academic papers/notes clearly and concisely in " + lang +
    ". 2-4 sentences. The context and prior conversation are BACKGROUND only — use them to stay consistent, but answer by explaining the selected passage directly. Do NOT comment on, apologise for, or correct earlier messages." +
    (ctx ? "\n\n## 相关段落\n" + ctx : "");
  const messages: ChatMessage[] = [{ role: "system", content: sys }];
  for (const m of hist.slice(-8)) if (m && m.role && m.content) messages.push(historyForModel(m, blocks));
  messages.push({ role: "user", content: "只解释下面这段原文（可参考上下文，但不要评论之前的对话）：\n“" + text + "”" });
  return messages;
}

class SelectionPopup {
  private el: HTMLElement | null = null;
  private request?: AbortController;
  private rendered?: Component;
  private sizeObserver?: ResizeObserver;
  constructor(private plugin: AIReaderPlugin, private doc: Document) {}

  hide() { this.rendered?.unload(); this.rendered = undefined; this.sizeObserver?.disconnect(); if (this.el) { this.el.remove(); this.el = null; } this.request?.abort(); }

  onMouseUp(ev: MouseEvent) {
    if (this.el && this.el.contains(ev.target as Node)) return; // clicking inside
    const md = activeMarkdown(this.plugin);
    if (!md || md.view.containerEl.ownerDocument !== this.doc || !md.view.containerEl.contains(ev.target as Node)) { this.hide(); return; }
    const text = (md.editor.getSelection() || "").trim();
    if (!text || !this.plugin.settings.apiKey) { this.hide(); return; }
    const sel = this.doc.getSelection();
    if (!sel || sel.rangeCount === 0) { this.hide(); return; }
    let rect: DOMRect;
    try { rect = sel.getRangeAt(0).getBoundingClientRect(); } catch (e) { this.hide(); return; }
    if (!rect || (rect.width === 0 && rect.height === 0)) { this.hide(); return; }
    this.show(text, rect, md);
  }

  private show(text: string, rect: DOMRect, md: { view: MarkdownView; editor: Editor }) {
    this.hide();
    const win = this.doc.defaultView;
    const lang = this.plugin.settings.language || "中文";
    const wrap = this.doc.body.createDiv("air-sel-popup");
    this.el = wrap;
    const place = () => {
      const {width, height} = wrap.getBoundingClientRect();
      const below = rect.bottom + 6;
      const y = below + height <= win.innerHeight - 8 ? below : rect.top - height - 6;
      wrap.style.left = Math.max(8, Math.min(rect.left, win.innerWidth - width - 8)) + "px";
      wrap.style.top = Math.max(8, Math.min(y, win.innerHeight - height - 8)) + "px";
    };
    const file = md.view.file;
    const from = md.editor.getCursor("from"), to = md.editor.getCursor("to");
    const selection = md.editor.getRange(from, to);
    const toolbar = wrap.createDiv({cls: "air-sel-toolbar", attr: {role: "group", "aria-label": "选文操作"}});

    const result = wrap.createDiv("air-sel-result"); result.style.display = "none";
    const actions = wrap.createDiv("air-sel-actions"); actions.style.display = "none";
    let lastResult = "";

    const mkItem = (label: string, icon: string, primary: boolean, run: () => void) => {
      const b = toolbar.createEl("button", { cls: "air-sel-item" + (primary ? " air-sel-primary" : "") });
      setIcon(b.createSpan(), icon);
      b.createSpan({text: label});
      b.onmousedown = e => e.preventDefault();
      b.onclick = run; return b;
    };
    const runStream = async (wait: string, showActions: boolean, producer: (onDelta: (d: string) => void, signal: AbortSignal) => Promise<string>) => {
      this.request?.abort();
      this.rendered?.unload();
      this.rendered = undefined;
      const {signal} = this.request = new AbortController();
      result.style.display = "block"; result.setText(wait + "…"); actions.style.display = "none"; lastResult = "";
      let acc = "", lastR = 0;
      try {
        await producer((d) => { acc += d; const now = Date.now(); if (!signal.aborted && now - lastR > 90) { lastR = now; result.setText(acc); try { result.scrollTop = result.scrollHeight; } catch (e) {} } }, signal);
        if (signal.aborted) return;
        lastResult = acc.trim();
        if (lastResult) {
          const owner = this.rendered = new Component();
          owner.load();
          const content = result.createDiv();
          result.replaceChildren(content);
          await MarkdownRenderer.render(this.plugin.app, lastResult, content, file?.path || "", owner);
          if (signal.aborted) return;
        } else result.setText("(空响应)");
        if (showActions && lastResult) actions.style.display = "flex";
      } catch (e: any) { if (!signal.aborted) result.setText("出错：" + (e.message || e)); }
    };

    mkItem("引用提问", "quote", true, () => { quoteToSidebar(this.plugin, md.view.file, text); result.style.display = "block"; result.setText("已引用到侧栏输入框"); });
    mkItem("解释", "book-open", false, () => runStream("解释中", true, async (onDelta, signal) => this.plugin.llm.callLLMStream(await explainMessages(this.plugin, file, text), onDelta, () => signal.aborted, undefined, signal)));
    mkItem("翻译", "languages", false, () => runStream("翻译中", false, (onDelta, signal) => this.plugin.llm.callLLMStream([{ role: "system", content: "You are a professional translator. Translate into " + lang + ". Output only the translation." }, { role: "user", content: text }], onDelta, () => signal.aborted, undefined, signal)));

    const copy = actions.createEl("button", { cls: "air-sel-mini", text: "复制" });
    copy.onclick = async () => {
      if (!lastResult) return;
      try { await win.navigator.clipboard.writeText(lastResult); copy.setText("已复制"); setTimeout(() => copy.setText("复制"), 1400); }
      catch { copy.setText("复制失败"); setTimeout(() => copy.setText("复制"), 1400); }
    };
    const write = actions.createEl("button", { cls: "air-sel-mini", text: "写入批注" });
    write.onclick = () => {
      if (!lastResult) return;
      try {
        if (md.view.file !== file || md.editor.getRange(from, to) !== selection) { write.setText("原选区已变化"); return; }
        const esc = lastResult.replace(/\n+/g, " ").replace(/%%/g, "%");
        const selected = escapeHtml(selection);
        const id = Math.random().toString(36).slice(2, 8);
        md.editor.replaceRange('<mark class="air-hl" data-air="' + id + '" style="background:#ffd400;color:inherit">' + selected + "</mark>%%air:" + id + " AI 解释：" + esc + "%%", from, to);
        write.setText("已写入"); setTimeout(() => { if (this.el === wrap) this.hide(); }, 900);
      } catch (e) { write.setText("写入失败"); }
    };
    place();
    this.sizeObserver = new win.ResizeObserver(place);
    this.sizeObserver.observe(wrap);
  }
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
