import { Component, Menu, Modal, setIcon, ItemView, MarkdownView, Notice, requestUrl, TFile, WorkspaceLeaf } from "obsidian";
import type AIReaderPlugin from "./ai-reader/plugin";
import { Conversation } from "./ai-reader/conversations";
import { ConversationPicker } from "./ai-reader/conversation-picker";
import { StreamPreview } from "./ai-reader/stream-preview";
import { watchComposerLayout } from "./ai-reader/composer-layout";
import { AppliedAnnotation, Block, ChatMessage } from "./types";
import { buildSections, figKind, locLabel, hasLoc, indexBlocks } from "./source";
import { buildContextBounded, buildRetrievedContext } from "./retrieval";
import { renderAssistant, RenderCtx } from "./render";
import { toolSchemas, execTool, ToolCtx, ToolBlockSpec } from "./agent";
import { ApplyItem, CATEGORY_LABELS, colorForCategory } from "./annotate";
import type { PdfSource } from "./pdf-annotate";
import { isPdfView, extractPdfBlocks, extractStoredPdf, pdfGoToPage } from "./pdf";
import { saveConversationToNote } from "./notes";
import { webSearch, webFetch } from "./websearch";

export const VIEW_TYPE = "ai-reader-view";
const HISTORY_PAGE_SIZE = 24;

interface SourceDoc { kind: "md" | "pdf"; file: TFile; path: string; blocks: Block[] | null; pdfDigest?: string; }

const PRESETS = [
  { label: "总结全文", q: "请分【研究问题 / 方法 / 主要发现 / 结论与意义 / 局限】五部分，结构化总结这篇文档。", broad: true },
  { label: "总结(含图表)", q: "结合正文与图表，分【研究问题 / 方法 / 主要发现(含关键图表) / 结论与意义 / 局限】结构化总结。", broad: true, withFigures: true },
  { label: "三行摘要", q: "用三行中文给出极简摘要：问题、方法、结论各一行。", broad: true },
  { label: "关键词", q: "列出 6-10 个关键术语，每个一句话解释，并用 [B<id>] 标注来源。", broad: true },
  { label: "核心贡献", q: "这篇文档的核心贡献是什么？", broad: false },
  { label: "方法", q: "它用了什么方法？简要说明。", broad: false },
  { label: "主要结论", q: "主要结论或实验结果是什么？", broad: false },
  { label: "局限", q: "有哪些局限或未来工作？", broad: false },
  { label: "自动高亮", q: "从全文挑选 6-10 个最关键的句子，对每一句用 [[hl:<id>]] 标出；可附 [[note:<id>|一句话理由]]。逐条给出指令并简要说明理由。", broad: true, autoApply: true },
  { label: "总结我的高亮", q: "请总结我在这篇文档里高亮和批注的内容，并说明它们之间的联系与整体脉络。", broad: false, annos: true },
  { label: "基于我的批注", q: "基于我在笔记里的高亮和批注回答：它们共同说明了什么？我可能在关注哪些问题？有没有遗漏的要点？", broad: false, annos: true },
];

const FOLLOWUPS: [string, string][] = [
  ["更详细", "请在上一条回答基础上展开讲得更详细，补充细节与例子。"],
  ["举个例子", "针对上一条回答，给一个具体例子帮助理解。"],
  ["继续", "继续补充上一条回答里没展开的要点。"],
  ["通俗点", "把上一条回答用更通俗、面向非专业读者的方式再讲一遍。"],
];

export class AIReaderView extends ItemView {
  private statusEl!: HTMLElement;
  private sourceEl!: HTMLButtonElement;
  private titleText!: HTMLElement;
  private session?: Conversation;
  private selection = 0;
  private opening?: Promise<void>;
  private newButton!: HTMLButtonElement;
  private sourceNameEl!: HTMLElement;
  private sourceMetaEl!: HTMLElement;
  private msgsEl!: HTMLElement;
  private inputEl!: HTMLTextAreaElement;
  private sendEl!: HTMLButtonElement;
  private modelPillEl!: HTMLButtonElement;
  private previewEl!: HTMLElement;
  private modelMenu: HTMLElement | null = null;
  private modelList: string[] | null = null;
  private sourceIcon!: HTMLElement;
  private jumpEl!: HTMLButtonElement;
  private presetsEl!: HTMLButtonElement;
  private deepEl!: HTMLButtonElement;
  private quoteEl!: HTMLElement;
  private quoteText!: HTMLElement;
  private quote = "";
  private followLatest = true;
  private renderOwners = new Map<HTMLElement, Component>();
  private restoring: Promise<void> | null = null;
  private closed = false;
  private historyFailed = false;
  private interruptTurn?: () => void;
  private controller?: AbortController;
  private composerLayout?: ReturnType<typeof watchComposerLayout>;

  private source: SourceDoc | null = null;
  private sourceEpoch = 0;
  streaming = false;
  cancel = false;

  constructor(leaf: WorkspaceLeaf, private plugin: AIReaderPlugin) { super(leaf); }

  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return "AI 对话"; }
  getIcon() { return "bot"; }

  async onOpen() {
    this.closed = false;
    this.buildSkeleton();
    this.registerEvent(this.app.workspace.on("layout-change", this.composerLayout.refresh));
    this.registerEvent(this.app.workspace.on("css-change", this.composerLayout.refresh));
    this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.refresh()));
    this.registerEvent(this.app.workspace.on("file-open", () => this.refresh()));
    this.registerEvent(this.app.vault.on("rename", () => {
      if (this.source && this.session) {
        this.source.path = this.source.file.path;
        this.updateSourceHeader(this.source);
      }
    }));
    this.registerEvent(this.app.vault.on("delete", file => {
      if (this.session && this.source?.file === file) void this.showSession(this.session, true);
    }));
    this.registerEvent(this.app.vault.on("modify", (file) => {
      if (this.source?.kind !== "md" || file.path !== this.source.path) return;
      this.source.blocks = null;
      this.updateSourceHeader(this.source, "文档已更新");
    }));
    await this.refresh();
  }
  async onClose() {
    this.interruptTurn?.();
    this.interruptTurn = undefined;
    this.releaseRenders();
    this.composerLayout?.disconnect();
    this.rememberDraft();
    this.closed = true;
    this.cancel = true;
    this.controller?.abort();
    this.sourceEpoch++;
    this.source = null;
    this.session = undefined;
    this.opening = undefined;
    this.restoring = null;
    ++this.selection;
    this.closeModelMenu();
  }

  private rememberDraft() {
    if (!this.session) return;
    if (this.inputEl.value || this.quote) this.plugin.drafts.set(this.session.id, {text: this.inputEl.value, quote: this.quote});
    else this.plugin.drafts.delete(this.session.id);
  }

  // --------------------------------------------------------------- skeleton
  private buildSkeleton() {
    const root = this.contentEl;
    root.empty();
    root.addClass("air-root");
    const header = root.createDiv("air-header");
    const history = header.createEl("button", {cls: "air-history"});
    history.setAttr("aria-label", "对话历史");
    history.setAttr("aria-haspopup", "dialog");
    history.title = "对话历史";
    this.titleText = history.createSpan({text: "对话历史"});
    setIcon(history.createSpan(), "chevron-down");
    history.onclick = async () => {
      await this.plugin.conversations.ready();
      const path = this.app.workspace.getActiveFile()?.path ?? this.source?.path;
      new ConversationPicker(this.app, this.plugin.conversations.recent(), path, this.session?.id,
        item => { void this.showSession(item); }).open();
    };
    this.newButton = header.createEl("button", {cls: "air-icon"});
    this.iconButton(this.newButton, "plus", "新对话");
    this.newButton.onclick = () => {
      const file = this.source?.file ?? this.resolveActiveLeaf()?.file;
      if (file) void this.askDocument(file, true);
    };

    const more = header.createEl("button", {cls: "air-icon"});
    this.iconButton(more, "ellipsis", "对话选项");
    more.onclick = () => {
      const menu = new Menu();
      const source = this.source;
      const hasChat = !!(source && this.plugin.chatStore.get(this.session!.id)?.length);
      menu.addItem(i => i.setTitle("将对话存为笔记").setIcon("file-plus").setDisabled(!hasChat).onClick(() => this.saveNote(source)));
      menu.addItem(i => i.setTitle("清空当前对话…").setIcon("trash-2").setDisabled(!hasChat || this.streaming).onClick(() => {
        if (source && source === this.source) this.confirmClear(source);
      }));
      menu.addSeparator();
      menu.addItem(i => i.setTitle("对话设置").setIcon("settings").onClick(() => this.openSettings()));
      this.showMenu(menu, more);
    };

    this.msgsEl = root.createDiv("air-chat-msgs");
    this.msgsEl.setAttr("role", "region");
    this.msgsEl.setAttr("aria-label", "当前对话");
    this.msgsEl.tabIndex = 0;
    this.jumpEl = root.createEl("button", {cls: "air-jump", text: "回到最新"});
    this.jumpEl.hidden = true;
    this.jumpEl.onclick = () => { this.followLatest = true; this.scrollLatest(); };
    this.msgsEl.onscroll = () => {
      const el = this.msgsEl;
      this.followLatest = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
      this.jumpEl.hidden = this.followLatest;
    };

    const dock = root.createDiv("air-dock");
    this.composerLayout = watchComposerLayout(root, dock);
    this.statusEl = dock.createDiv("air-status");
    this.statusEl.setAttr("role", "status");
    const composer = dock.createDiv("air-composer");
    this.sourceEl = composer.createEl("button", {cls: "air-source", attr: {type: "button"}});
    this.sourceEl.disabled = true;
    this.sourceEl.onclick = async () => {
      if (!this.source) return;
      try {
        const leaf = await this.revealSourceFile(this.source);
        this.app.workspace.setActiveLeaf(leaf, {focus: true});
      } catch { new Notice("打开原文失败，请检查文档是否仍在库中。"); }
    };
    this.sourceIcon = this.sourceEl.createSpan("air-source-icon");
    const heading = this.sourceEl.createSpan("air-source-heading");
    this.sourceNameEl = heading.createSpan("air-source-name");
    this.sourceMetaEl = heading.createSpan("air-source-meta");
    setIcon(this.sourceEl.createSpan("air-source-open"), "arrow-up-right");

    this.quoteEl = composer.createDiv("air-quote");
    this.quoteText = this.quoteEl.createSpan();
    const remove = this.quoteEl.createEl("button", {cls: "air-icon"});
    this.iconButton(remove, "x", "移除引用");
    remove.onclick = () => { this.setQuote(""); this.inputEl.focus(); };
    this.setQuote("");
    this.inputEl = composer.createEl("textarea", {cls: "air-chat-input"});
    this.inputEl.rows = 1;
    this.inputEl.placeholder = "问这篇文档…";
    this.inputEl.setAttr("aria-label", "向当前文档提问");
    this.inputEl.title = "Enter 发送，Shift+Enter 换行";
    this.inputEl.onkeydown = ev => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === "Enter" && !ev.shiftKey) {
        ev.preventDefault();
        this.onSend();
      } else if (ev.key === "Escape" && this.streaming) {
        ev.preventDefault();
        this.stop();
      }
    };
    this.inputEl.oninput = () => this.syncInput();

    const tools = composer.createDiv("air-composer-tools");
    this.presetsEl = tools.createEl("button", {cls: "air-icon"});
    this.iconButton(this.presetsEl, "list-plus", "阅读工具和快捷提问");
    this.presetsEl.onclick = () => {
      const menu = new Menu();
      menu.addItem(i => i.setTitle("通读并标注全文").setIcon("highlighter").onClick(() => this.agentAnnotate()));
      menu.addSeparator();
      for (const preset of PRESETS) menu.addItem(i => i.setTitle(preset.label).onClick(() => this.send(preset.q, preset)));
      this.showMenu(menu, this.presetsEl);
    };
    this.modelPillEl = tools.createEl("button", {cls: "air-modelpill"});
    this.modelPillEl.onclick = e => { e.stopPropagation(); this.toggleModelMenu(); };
    this.deepEl = tools.createEl("button", {cls: "air-deep", text: "深读"});
    this.deepEl.title = "逐章阅读并识读图表";
    this.deepEl.setAttr("aria-pressed", String(this.plugin.deepRead));
    this.deepEl.onclick = () => {
      this.plugin.deepRead = !this.plugin.deepRead;
      this.deepEl.setAttr("aria-pressed", String(this.plugin.deepRead));
    };
    tools.createDiv("air-spacer");
    this.sendEl = tools.createEl("button", {cls: "air-send"});
    this.sendEl.onclick = () => this.streaming ? this.stop() : this.onSend();
    this.previewEl = root.createDiv("air-preview");
    this.previewEl.style.display = "none";
    this.modelPillEl.setAttr("aria-expanded", "false");
    this.updateModelPill();
    this.updateSendButton();
  }

  private iconButton(button: HTMLButtonElement, icon: string, label: string) {
    if (button.dataset.airIcon !== icon) {
      setIcon(button, icon);
      button.dataset.airIcon = icon;
    }
    button.title = label;
    button.setAttr("aria-label", label);
  }

  private showMenu(menu: Menu, anchor: HTMLElement) {
    const rect = anchor.getBoundingClientRect();
    menu.showAtPosition({x: rect.left, y: rect.bottom}, anchor.ownerDocument);
  }

  private openSettings() {
    const settings = (this.app as any).setting;
    settings?.open?.();
    settings?.openTabById?.(this.plugin.manifest.id);
  }

  private scrollLatest() {
    if (this.followLatest) {
      this.msgsEl.scrollTop = this.msgsEl.scrollHeight;
      this.jumpEl.hidden = true;
    }
  }

  private setQuote(text: string) {
    this.quote = text;
    this.quoteEl.hidden = !text;
    this.quoteText.setText(text);
    this.quoteText.title = text;
  }

  private syncInput() {
    this.inputEl.style.height = "auto";
    this.inputEl.style.height = Math.min(140, this.inputEl.scrollHeight) + "px";
    this.updateSendButton();
  }

  private stop() {
    this.cancel = true;
    this.controller?.abort();
    this.setStatus("正在停止…", "muted");
    this.updateSendButton();
  }

  private emptyChat() {
    this.releaseRenders();
    this.msgsEl.empty();
    const empty = this.msgsEl.createDiv("air-empty");
    empty.createEl("h3", {text: this.source?.file.basename || "打开一篇笔记或 PDF"});
    if (!this.source) return;
    const starters = empty.createDiv("air-starters");
    for (const [preset, icon] of [[2, "align-left"], [4, "scan-line"], [9, "highlighter"]] as const) {
      const p = PRESETS[preset];
      const b = starters.createEl("button", {cls: "air-starter"});
      setIcon(b.createSpan("air-starter-icon"), icon);
      b.createSpan({cls: "air-starter-label", text: p.label});
      setIcon(b.createSpan("air-starter-open"), "chevron-right");
      b.onclick = () => this.send(p.q, p);
    }
  }

  private setStatus(msg: string, kind?: string) { this.statusEl.setText(msg || ""); this.statusEl.className = "air-status" + (kind ? " air-status-" + kind : ""); }
  private updateSendButton() {
    this.iconButton(this.sendEl, this.streaming ? "square" : "arrow-up", this.streaming ? "停止生成" : "发送问题");
    this.sendEl.toggleClass("air-send-stop", this.streaming);
    this.sendEl.disabled = this.streaming ? this.cancel : !this.source || this.historyFailed || !!this.restoring || !this.inputEl.value.trim();
    this.presetsEl.disabled = this.historyFailed || !this.source || this.streaming || !!this.restoring;
    this.modelPillEl.disabled = this.deepEl.disabled = this.streaming;
    this.newButton.disabled = this.streaming || (!this.source && !this.resolveActiveLeaf());
    this.contentEl.toggleClass("air-working", this.streaming);
    this.inputEl.disabled = !this.source || this.historyFailed;
  }
  private updateModelPill() {
    const name = this.plugin.settings.model || "选择模型";
    this.modelPillEl.setText(name);
    setIcon(this.modelPillEl.createSpan(), "chevron-down");
    this.modelPillEl.title = name + " · " + this.plugin.llm.fmt();
    this.modelPillEl.setAttr("aria-label", "选择模型，当前为 " + name);
  }
  private updateSourceHeader(source: SourceDoc | null, state?: string) {
    setIcon(this.sourceIcon, source?.kind === "pdf" ? "file-text" : "book-open");
    this.sourceEl.disabled = !source;
    this.sourceEl.title = source ? "打开原文 · " + source.path : "";
    this.sourceEl.setAttr("aria-label", source ? "打开原文：" + source.path : "原文不可用");
    if (!source) {
      this.sourceNameEl.setText(this.session?.path || "未打开文档");
      this.sourceMetaEl.setText(this.session ? "原文未找到" : "");
      return;
    }
    this.sourceNameEl.setText(source.file.basename || source.file.name);
    const kind = source.kind === "pdf" ? "PDF" : "Markdown";
    const count = source.blocks?.length ? " · " + source.blocks.length + " 个文本块" : "";
    this.sourceMetaEl.setText((state || kind) + count);
  }

  // ----------------------------------------------------------- active source
  private resolveActiveLeaf(): { kind: "md" | "pdf"; file: TFile } | null {
    // Prefer the most recent markdown/pdf leaf in the main area.
    const mdView = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (mdView && mdView.file) return { kind: "md", file: mdView.file };
    const active = this.app.workspace.getMostRecentLeaf();
    const v: any = active && active.view;
    if (v && isPdfView(v) && v.file) return { kind: "pdf", file: v.file };
    if (v instanceof MarkdownView && v.file) return {kind: "md", file: v.file};
    // When focus is in the sidebar, keep the previous source if it is still open.
    let found: any = null;
    this.app.workspace.iterateAllLeaves((leaf) => {
      const lv: any = leaf.view;
      if (found && lv.file?.path !== this.source?.path) return;
      if (lv instanceof MarkdownView && lv.file) found = { kind: "md", file: lv.file };
      else if (lv && isPdfView(lv) && lv.file) found = { kind: "pdf", file: lv.file };
    });
    return found;
  }

  async refresh(preferredFile?: TFile) {
    if (this.closed) return;
    // Browsing another note must never replace the selected conversation or abort its turn.
    if (this.opening) return this.opening;
    if (this.session) {
      await this.restoring;
      return;
    }
    const epoch = this.selection;
    const opening = this.opening = (async () => {
      const store = this.plugin.conversations;
      await store.ready();
      if (epoch !== this.selection || this.closed) return;
      const item = store.items.get(store.lastId) ?? store.recent()[0];
      const file = preferredFile && ["md","pdf"].includes(preferredFile.extension) ? preferredFile : this.resolveActiveLeaf()?.file;
      if (item) await this.showSession(item);
      else if (file) await this.askDocument(file);
      else { this.emptyChat(); this.updateSourceHeader(null); this.updateSendButton(); }
    })();
    try { await opening; }
    finally { if (this.opening === opening) this.opening = undefined; }
  }

  private pdfLeaf(file: TFile) {
    return this.app.workspace.getLeavesOfType("pdf").find(l => (l.view as any).file === file);
  }

  async askDocument(file: TFile, fresh = false) {
    if (!["md", "pdf"].includes(file.extension)) return;
    const serial = ++this.selection;
    if (file.path === this.source?.path && !this.historyFailed && (!fresh ||
        (!this.streaming && !this.inputEl.value && !this.quote && this.plugin.chatStore.get(this.session!.id)?.length === 0))) {
      await this.restoring;
      this.inputEl.focus();
      return;
    }
    const store = this.plugin.conversations;
    await store.ready();
    if (this.closed || serial !== this.selection) return;
    const existing = fresh ? undefined : store.recent(file.path)[0];
    const item = existing ?? store.draft(file.path);
    if (!existing) await store.save(item, []);
    if (this.closed || serial !== this.selection) return;
    await this.showSession(item);
  }

  async showSession(item: Conversation, reload = false) {
    if (this.closed) return;
    ++this.selection;
    if (!reload && !this.historyFailed && item.id === this.session?.id) { await this.restoring; return; }
    this.interruptTurn?.();
    this.interruptTurn = undefined;
    this.rememberDraft();
    this.sourceEpoch++;
    this.cancel = true;
    this.controller?.abort();
    this.streaming = false;
    const epoch = this.sourceEpoch;
    this.historyFailed = false;
    this.session = item;
    this.plugin.conversations.select(item.id);
    this.titleText.setText(item.title);
    const file = this.app.vault.getFileByPath ? this.app.vault.getFileByPath(item.path) : this.app.vault.getAbstractFileByPath(item.path) as TFile;
    this.source = file && ["md","pdf"].includes(file.extension) ? {file, path: file.path,
      kind: file.extension === "pdf" ? "pdf" : "md", blocks: null} : null;
    const source = this.source;
    const draft = this.plugin.drafts.get(item.id);
    this.inputEl.value = draft?.text ?? "";
    this.setQuote(draft?.quote ?? "");
    this.followLatest = true;
    this.jumpEl.hidden = true;
    this.closeModelMenu();
    this.releaseRenders();
    this.msgsEl.empty();
    this.setStatus("");
    this.updateSourceHeader(source, "加载对话中…");
    this.restoring = this.restoreChat(item);
    this.syncInput();
    try { await this.restoring; }
    catch (e) {
      if (this.sourceEpoch === epoch) {
        this.historyFailed = true;
        this.setStatus("读取对话失败：" + e.message, "error");
      }
    } finally {
      if (this.sourceEpoch === epoch && !this.closed) {
        this.restoring = null;
        if (!this.historyFailed) this.setStatus("");
        this.updateSourceHeader(source);
        this.updateSendButton();
      }
    }
  }

  private async restoreChat(item: Conversation) {
    const epoch = this.sourceEpoch;
    const id = item.id;
    let hist = this.plugin.chatStore.get(id);
    if (!hist) {
      const saved = await this.plugin.conversations.messages(item);
      hist = this.plugin.chatStore.get(id) ?? saved;
      this.plugin.chatStore.set(id, hist);
    }
    if (this.sourceEpoch === epoch && !this.closed) await this.renderHistory(hist);
  }

  private async ensureBlocks(source = this.source): Promise<Block[]> {
    if (!source) throw new Error("没有活动文档");
    if (source.kind === "pdf" && source.blocks?.length) return source.blocks;
    let blocks: Block[];
    if (source.kind === "md") {
      blocks = await this.plugin.markdownBlocks.get(source.file);
    } else {
      if (this.source === source) this.setStatus("正在读取文档…", "busy");
      const viewer = this.pdfLeaf(source.file)?.view;
      const isCurrent = () => this.source === source && !this.closed;
      const pdf = viewer ? await extractPdfBlocks(viewer, isCurrent) :
        await extractStoredPdf(await this.app.vault.readBinary(source.file), isCurrent);
      blocks = pdf.blocks;
      source.pdfDigest = pdf.digest;
    }
    if (!blocks.length) throw new Error("无法提取结构化文本。");
    source.blocks = blocks;
    return blocks;
  }

  private pdfSource(source: SourceDoc): PdfSource {
    if (!source.pdfDigest) throw new Error("PDF 尚未定位正文，请重新打开后再试。");
    return { file: source.file, digest: source.pdfDigest };
  }

  private applyAnnotations(source: SourceDoc, items: ApplyItem[]): Promise<AppliedAnnotation[]> {
    if (source.kind === "md") return this.plugin.annotator.applyMany(source.file, items);
    return this.plugin.pdfAnnotator.apply(this.pdfSource(source), items);
  }

  private removeAnnotations(source: SourceDoc, uids: string[]): Promise<number> {
    if (source.kind === "md") return this.plugin.annotator.removeByUids(source.file, uids);
    return this.plugin.pdfAnnotator.remove(this.pdfSource(source), uids);
  }

  private lang() { return this.plugin.settings.language || "中文"; }
  private maxChars() { return Number(this.plugin.settings.maxChars) || 60000; }
  private requireKey(): boolean {
    if (!this.plugin.settings.apiKey) { this.setStatus("先在设置里填 API Key。", "error"); this.openSettings(); return false; }
    return true;
  }

  // ------------------------------------------------------------- chat render
  // Keep the full transcript for generation and export. Only mount a window of
  // Markdown components until the reader explicitly asks for earlier messages.
  private async renderHistory(hist: ChatMessage[], end = hist.length, earlier?: HTMLButtonElement) {
    if (!end) { this.emptyChat(); return; }
    const source = this.source;
    const epoch = this.sourceEpoch;
    const start = Math.max(0, end - HISTORY_PAGE_SIZE);
    const page = hist.slice(start, end);
    if (source && !source.blocks && page.some(m => m.role === "assistant" && /\[\[?(?:B\d|hl:|note:|fig:)/.test(String(m.content)))) {
      try { await this.ensureBlocks(source); } catch { /* The viewer may still be loading. */ }
    }
    if (this.closed || this.sourceEpoch !== epoch) return;
    const turns = this.msgsEl.ownerDocument.createElement("div");
    const renders: {bubble: HTMLElement; content: string}[] = [];
    for (const [offset, message] of page.entries()) {
      const content = String(message.content);
      if (message.role === "user") this.appendUser(content, turns);
      else if (message.role === "assistant") {
        const {msg, bubble} = this.appendAssistant(turns);
        renders.push({bubble, content});
        let question: string | null = null;
        if (start + offset === hist.length - 1) {
          question = "";
          for (let i = hist.length - 2; i >= 0; i--) {
            if (hist[i].role === "user") { question = String(hist[i].content); break; }
          }
        }
        this.addActions(msg, content, question, source);
      }
    }
    const nodes = Array.from(turns.children);
    if (earlier) earlier.after(...nodes);
    else this.msgsEl.replaceChildren(...nodes);
    if (start) {
      const more = earlier ?? this.msgsEl.createEl("button", {cls: "air-history-earlier", attr: {type: "button"}});
      if (!earlier) this.msgsEl.prepend(more);
      more.textContent = "显示更早的 " + Math.min(start, HISTORY_PAGE_SIZE) + " 条消息";
      more.onclick = async () => {
        if (more.disabled || this.closed || this.sourceEpoch !== epoch) return;
        more.disabled = true;
        this.followLatest = false;
        this.jumpEl.hidden = false;
        try { await this.renderHistory(hist, start, more); }
        finally { more.disabled = false; }
      };
    } else earlier?.remove();
    if (earlier && nodes.length) {
      const first = nodes[0] as HTMLElement;
      first.tabIndex = -1;
      first.focus({preventScroll: true});
      this.msgsEl.scrollTop = 0;
    } else this.scrollLatest();
    // Render the visible end first. Stop scheduling work when the document changes.
    const renderNext = async () => {
      while (!this.closed && this.sourceEpoch === epoch && renders.length) {
        const {bubble, content} = renders.pop();
        if (!this.msgsEl.contains(bubble)) return;
        await this.renderInto(bubble, content, source);
      }
    };
    await Promise.all(Array.from({length: Math.min(4, renders.length)}, renderNext));
    if (!earlier && !this.closed && this.sourceEpoch === epoch) this.scrollLatest();
  }

  private appendUser(text: string, parent = this.msgsEl) {
    const empty = parent === this.msgsEl && parent.firstElementChild;
    if (empty && empty.classList.contains("air-empty")) empty.remove();
    const msg = parent.createDiv("air-msg air-msg-user");
    msg.createDiv({cls: "air-bubble", text});
    if (parent === this.msgsEl) this.scrollLatest();
  }

  private appendAssistant(parent = this.msgsEl): {msg: HTMLElement; bubble: HTMLElement} {
    const msg = parent.createDiv("air-msg air-msg-assistant");
    const byline = msg.createDiv("air-byline");
    setIcon(byline.createSpan({cls: "air-reader-mark", attr: {"aria-hidden": "true"}}), "book-open-text");
    byline.createSpan({text: "知识助手"});
    const bubble = msg.createDiv("air-bubble");
    if (parent === this.msgsEl) this.scrollLatest();
    return {msg, bubble};
  }

  private releaseRenders(within?: HTMLElement) {
    for (const [bubble, owner] of this.renderOwners) {
      if (within && !within.contains(bubble)) continue;
      owner.unload();
      this.renderOwners.delete(bubble);
    }
  }

  private renderCtx(source: SourceDoc | null, owner: Component): Omit<RenderCtx, "sourcePath" | "blocks"> {
    return {
      app: this.app, component: owner,
      onNavigate: (b) => { if (this.source === source) void this.navigateTo(b); },
      onApply: (b, kind, comment, btn) => { if (source) void this.applyFromButton(source, b, kind, comment, btn); },
      onFig: (b) => { if (this.source === source) void this.explainFigure(b); },
      onPreview: (b, ev) => this.showPreview(b, ev),
      onPreviewOut: () => (this.previewEl.style.display = "none"),
    };
  }
  private async renderInto(bubble: HTMLElement, text: string, source = this.source) {
    if (this.closed || source !== this.source) return;
    this.renderOwners.get(bubble)?.unload();
    const owner = new Component();
    owner.load();
    this.renderOwners.set(bubble, owner);
    try {
      await renderAssistant(bubble, text, {sourcePath: source?.path ?? "", blocks: source?.blocks ?? [], ...this.renderCtx(source, owner)});
    } catch (error) {
      if (this.renderOwners.get(bubble) !== owner) return;
      owner.unload();
      this.renderOwners.delete(bubble);
      bubble.setText(text);
      console.warn("AI Reader: Markdown rendering failed", error);
    }
  }

  private addActions(msg: HTMLElement, fullText: string, question: string | null, source = this.source) {
    const row = msg.createDiv("air-actions");
    const mk = (label: string) => row.createEl("button", { cls: "air-action", text: label });
    const copy = mk("复制");
    copy.onclick = async () => {
      try { await navigator.clipboard.writeText(fullText); copy.setText("已复制"); }
      catch { copy.setText("复制失败"); }
      setTimeout(() => copy.setText("复制"), 1200);
    };
    if (question && source) {
      const retry = mk("重新生成");
      retry.addClass("air-regen");
      retry.onclick = () => {
        if (source !== this.source || msg !== this.msgsEl.lastElementChild) return;
        const preset = PRESETS.find(p => p.q === question);
        void this.send(question, {replace: msg, broad: preset?.broad, annos: preset?.annos, withFigures: preset?.withFigures});
      };
    }
    const dCount = new Set(Array.from(fullText.matchAll(/\[\[(?:hl|note):B?(\d+)/g), (m) => m[1])).size;
    if (dCount > 0 && source) {
      const applyAll = mk("应用全部标注 (" + dCount + ")");
      applyAll.onclick = async () => {
        if ((applyAll as any)._busy) return; (applyAll as any)._busy = true; applyAll.setText("应用中…");
        try {
          const n = await this.autoApplyDirectives(source, fullText);
          applyAll.setText(n ? "已应用 " + n + " 处" : "没有新增标注");
        } catch (e: any) { applyAll.setText("失败：" + e.message); }
        finally { (applyAll as any)._busy = false; }
      };
    }
    if (question !== null && source) {
      const follow = row.createEl("button", {cls: "air-action air-followups", text: "追问"});
      follow.setAttr("aria-haspopup", "menu");
      setIcon(follow.createSpan(), "chevron-down");
      follow.onclick = () => {
        const menu = new Menu();
        for (const [label, q] of FOLLOWUPS) menu.addItem(i => i.setTitle(label).onClick(() => {
          if (this.source === source) void this.send(q, {broad: false});
        }));
        this.showMenu(menu, follow);
      };
    }
  }
  // ------------------------------------------------------------------- send
  private onSend() {
    const question = this.inputEl.value.trim();
    if (!question || !this.source || this.streaming || this.restoring || !this.requireKey()) return;
    const text = this.quote ? "引用原文：\n" + this.quote + "\n\n" + question : question;
    this.inputEl.value = "";
    this.setQuote("");
    this.rememberDraft();
    this.syncInput();
    this.followLatest = true;
    void this.send(text);
  }

  async send(text: string, opts: { broad?: boolean; replace?: HTMLElement; autoApply?: boolean; annos?: boolean; withFigures?: boolean } = {}) {
    if (!this.source) { new Notice("打开一篇笔记或 PDF 再提问。"); return; }
    if (this.streaming || this.restoring || this.historyFailed || !this.requireKey()) return;
    const source = this.source;
    const epoch = this.sourceEpoch;
    const id = this.session!.id;
    let hist = this.plugin.chatStore.get(id); if (!hist) { hist = []; this.plugin.chatStore.set(id, hist); }

    if (opts.replace && (hist.at(-1)?.role !== "assistant" || hist.at(-2)?.content !== text)) return;
    const contextHistory = opts.replace ? hist.slice(0, -2) : hist.slice();
    if (!opts.replace) this.appendUser(text);
    const { msg, bubble } = this.appendAssistant();
    bubble.addClass("air-streaming");
    this.streaming = true; this.cancel = false; this.updateSendButton();

    const controller = this.controller = new AbortController();
    const meta: any = {};
    let partial = "";
    let committed = false;
    const current = () => this.source === source && this.sourceEpoch === epoch;
    const stopped = () => !current() || this.cancel;
    const ensureCurrent = () => { if (stopped()) throw new Error("已停止"); };
    const commit = (answer: string) => {
      if (opts.replace) {
        hist.splice(-1, 1, {role: "assistant", content: answer});
        this.releaseRenders(opts.replace);
        opts.replace.remove();
      } else {
        hist.push({role: "user", content: text}, {role: "assistant", content: answer});
      }
      committed = true;
      void this.saveHistory(hist);
    };
    this.interruptTurn = () => {
      if (!committed && !opts.replace) commit((partial.trim() ? partial + "\n\n" : "") + "（已停止生成）");
    };
    try {
      const blocks = await this.ensureBlocks(source);
      ensureCurrent();
      this.updateSourceHeader(source);
      let ctx = opts.broad ? buildContextBounded(blocks, this.maxChars()) : buildRetrievedContext(blocks, text, this.maxChars());
      if (opts.annos && source.kind === "md") {
        const ua = await this.plugin.annotator.getUserAnnotations(source.file);
        ensureCurrent();
        if (ua.length) ctx = "【用户在笔记中的高亮与批注】（优先结合这些回答）：\n" + ua.join("\n") + "\n\n——\n\n正文：\n" + ctx;
        else this.setStatus("这篇笔记还没有你的高亮/批注。", "muted");
      }
      if (opts.withFigures) { this.setStatus("正在识读图表…", "busy"); try { const fd = await this.figureDigest(2, source, stopped); if (fd) ctx = fd + "——\n\n正文：\n" + ctx; } catch (e) {} }
      ensureCurrent();
      meta.ctxChars = ctx.length;
      this.setStatus("生成中…", "busy");
      const sumNote = await this.compactHistory(id, contextHistory);
      ensureCurrent();
      const deep = this.plugin.deepRead;
      const webNote = this.serperOn()
        ? "需要文档之外的背景、最新进展、术语或相关工作时，可用 web_search 联网搜索、web_fetch 抓取网页正文。"
        : "需要抓取某个网页正文时可用 web_fetch。";
      const toolNote = "\n\n上面的正文可能是节选。你可以调用工具查阅更多内容：list_sections 看章节结构；read_section 读取某一章拿到每句 id；list_figures 列出图表；view_figure 识读某张图/表；" +
        (source.kind === "md" ? "highlight 高亮某个句子 id（给 category 和一句话 reason）。" : "") + webNote +
        (deep ? "【深读模式】回答前请主动用 list_sections + read_section 读取所有相关章节，并对相关图/表 view_figure。" : "当注入正文不足以准确回答、或涉及具体数据/图表时，请主动调用 read_section / view_figure 查阅后再答；普通问题可直接作答。");
      const sys = this.plugin.llm.systemPrompt(ctx, this.lang()) + toolNote + (sumNote ? "\n\n【早期对话要点】\n" + sumNote : "");
      const messages: ChatMessage[] = [{ role: "system", content: sys }, ...contextHistory.slice(sumNote ? this.plugin.histSummary.get(id)?.count ?? 0 : -20)];
      messages.push({ role: "user", content: text });

      const fmt = this.plugin.llm.fmt();
      const tools = toolSchemas(fmt, { serper: this.serperOn(), highlight: source.kind === "md" });
      let tc: ToolCtx | undefined;
      let trace: ReturnType<AIReaderView["createToolTrace"]>;
      let answerEl = bubble.createDiv("air-answer");
      let full = "";
      const MAX_ROUNDS = deep ? 16 : 8;
      for (let round = 0; round < MAX_ROUNDS && !this.cancel; round++) {
        const turnEl = answerEl;
        const preview = new StreamPreview(turnEl, controller.signal, () => this.scrollLatest());
        const res = await this.plugin.llm.streamAnswer(messages, tools, delta => {
          if (stopped()) return;
          partial += delta;
          preview.push(delta);
        }, stopped, meta, controller.signal).finally(() => preview.dispose());
        ensureCurrent();
        if (res.calls && res.calls.length && !this.cancel) {
          tc ??= this.buildToolCtx(source, blocks);
          this.plugin.llm.pushAssistantToolTurn(fmt, messages, { text: res.text, calls: res.calls });
          trace ??= this.createToolTrace(bubble);
          if (res.text?.trim()) {
            turnEl.addClass("air-tool-thought");
            trace.body.appendChild(turnEl);
            await this.renderInto(turnEl, res.text, source);
            ensureCurrent();
          } else {
            turnEl.remove();
          }
          this.setStatus("调用工具中…", "busy");
          const results: { id: string; name: string; output: string }[] = [];
          for (const call of res.calls) {
            ensureCurrent();
            const r = await execTool(tc, call);
            ensureCurrent();
            trace.append(r.render);
            results.push({ id: call.id, name: call.name, output: r.output });
          }
          this.plugin.llm.pushToolResults(fmt, messages, results);
          answerEl = bubble.createDiv("air-answer");
          partial = "";
          this.scrollLatest();
          continue;
        }
        full = res.text || ""; break;
      }

      bubble.removeClass("air-streaming");
      ensureCurrent();
      if (!full.trim()) throw new Error("模型没有返回正文。");
      await this.renderInto(answerEl, full, source);
      ensureCurrent();
      commit(full);
      this.addActions(msg, full, text, source);
      this.addMetaLine(msg, meta, full);
      if (tc?.run.keys.length) this.renderAgentSummary(bubble, source, tc);
      this.setStatus("");
      if (opts.autoApply) {
        const n = await this.autoApplyDirectives(source, full);
        if (current()) this.setStatus(n ? "已自动高亮 " + n + " 处。" : "未识别到可高亮的句子。");
      }
    } catch (e: any) {
      if (!current()) return;
      bubble.removeClass("air-streaming");
      if (committed) {
        this.setStatus("回答已保存，后续操作失败 · " + (e.message || e), "error");
      } else if (opts.replace) {
        this.releaseRenders(msg);
        msg.remove();
        this.setStatus(this.cancel ? "已停止，保留原回答。" : "重新生成失败 · " + (e.message || e), this.cancel ? "muted" : "error");
      } else if (this.cancel && partial.trim()) {
        const answer = partial + "\n\n（已停止生成）";
        this.releaseRenders(bubble);
        await this.renderInto(bubble, answer, source);
        if (!current()) return;
        commit(answer);
        this.addActions(msg, answer, text, source);
        this.setStatus("已停止。");
      } else {
        this.releaseRenders(bubble);
        bubble.setText(this.cancel ? "已停止生成。" : "回答失败 · " + (e.message || e));
        const retry = msg.createEl("button", {cls: "air-action", text: "重试"});
        retry.onclick = () => {
          if (this.streaming || !current() || !this.requireKey()) return;
          msg.previousElementSibling?.remove();
          this.releaseRenders(msg);
          msg.remove();
          void this.send(text, opts);
        };
        this.setStatus("");
      }
    } finally {
      if (current()) {
        this.interruptTurn = undefined;
        this.controller = undefined;
        this.streaming = false;
        this.updateSendButton();
        this.scrollLatest();
      }
    }
  }

  private addMetaLine(msg: HTMLElement, meta: any, full: string) {
    const outTok = meta.outTok != null ? meta.outTok : Math.round([...(full || "")].length / 3);
    const inTok = meta.inTok != null ? "输入 " + meta.inTok + " / " : "";
    const approx = meta.outTok != null ? "" : "≈";
    const ctxk = meta.ctxChars != null ? " · 上下文 " + (meta.ctxChars >= 1000 ? (meta.ctxChars / 1000).toFixed(1) + "k" : meta.ctxChars) + " 字" : "";
    msg.createDiv({ cls: "air-meta", text: inTok + "输出 " + approx + outTok + " token" + ctxk });
  }

  // --------------------------------------------------------------- tool ctx
  private buildToolCtx(source: SourceDoc, blocks: Block[]): ToolCtx {
    const byId = indexBlocks(blocks);
    return {
      sections: buildSections(blocks), byId, blocks,
      run: { keys: [], applied: [] }, tally: {}, reads: 0,
      highlight: async (block, cat, reason) => {
        const [result] = await this.applyAnnotations(source, [{ block, comment: reason, category: cat }]);
        return result ?? null;
      },
      viewFigure: async (block) => {
        const uri = await this.figureDataURI(block, source);
        const vm = this.plugin.llm.buildVisionMessages(this.plugin.llm.fmt(), this.lang(), "请详细描述这张" + figKind(block.type) + "展示的内容、坐标轴/变量、关键趋势与结论。", uri);
        return await this.plugin.llm.callLLM(vm);
      },
      serper: !!(this.plugin.settings.serperKey || "").trim(),
      webSearch: (q, num) => webSearch(this.plugin.settings.serperKey, q, num),
      webFetch: (url) => webFetch(url),
    };
  }
  private serperOn(): boolean { return !!(this.plugin.settings.serperKey || "").trim(); }

  private createToolTrace(parent: HTMLElement) {
    const trace = parent.createEl("details", {cls: "air-trace"});
    const summary = trace.createEl("summary", {cls: "air-trace-summary"});
    const label = summary.createSpan({text: "查阅过程"});
    const kinds = new Set<string>();
    const count = summary.createSpan("air-trace-count");
    const body = trace.createDiv("air-trace-body");
    let steps = 0;
    return {body, append: (r: ToolBlockSpec) => {
      kinds.add(r.label);
      label.setText([...kinds].slice(0, 2).join("、") + (kinds.size > 2 ? "等" : ""));
      count.setText(++steps + " 步");
      const row = r.bodyText ? body.createEl("details") : body.createDiv();
      row.addClass("air-tool");
      const header = r.bodyText ? row.createEl("summary") :
        r.jumpId != null ? row.createEl("button") : row.createDiv();
      header.addClass("air-tool-header");
      if (r.cat) header.createSpan("air-tool-dot").style.background = colorForCategory(r.cat);
      header.createSpan({cls: "air-tool-name", text: r.label});
      if (r.brief) header.createSpan({cls: "air-tool-brief", text: r.brief});
      if (r.outcome) header.createSpan({cls: "air-tool-outcome", text: r.outcome});
      if (r.bodyText) row.createDiv({cls: "air-tool-body", text: r.bodyText});
      else if (r.jumpId != null) header.onclick = () => {
        const block = this.source?.blocks && indexBlocks(this.source.blocks).get(r.jumpId);
        if (block) void this.navigateTo(block);
      };
    }};
  }

  // ----------------------------------------------- agentic read & annotate
  async agentAnnotate() {
    if (!this.source) { new Notice("打开一篇笔记或 PDF 再运行。"); return; }
    if (this.restoring || this.streaming || !this.requireKey()) return;
    const deep = this.plugin.deepRead;
    const MAX_TURNS = deep ? 80 : 30, MAX_ANN = deep ? 120 : 60, MAX_READS = deep ? 200 : 40;
    const source = this.source;
    const epoch = this.sourceEpoch;
    this.streaming = true; this.cancel = false; this.updateSendButton();
    let tc: ToolCtx;
    try {
      const blocks = await this.ensureBlocks(source);
      if (this.source !== source) return;
      if (this.cancel) throw new Error("已停止。");
      tc = this.buildToolCtx(source, blocks);
      if (!tc.sections.length) throw new Error("无法提取正文结构。");
    } catch (e: any) {
      if (this.source === source) {
        this.streaming = false;
        this.updateSendButton();
        this.setStatus(String(e.message || e), this.cancel ? "muted" : "error");
      }
      return;
    }
    const lang = this.lang(); const fmt = this.plugin.llm.fmt();

    this.appendUser("AI 通读并标注全文");
    const { bubble } = this.appendAssistant();
    const headline = bubble.createDiv({ cls: "air-agent-sum", text: "正在阅读并标注…" });
    const trace = this.createToolTrace(bubble);

    let steps = 0;
    const setHead = () => headline.setText("阅读并标注中… 第 " + steps + " 步 · 已标注 " + tc.run.keys.length + " 处");

    const sys = "你是论文精读助手，用" + lang + "工作。任务：通读这篇文档，并在文档里高亮关键句、加简短批注。\n" +
      "工具：list_sections 看章节结构；read_section 读你选的章节拿到每句 id；highlight 高亮某个句子 id 并给类别和一句话理由；list_figures 列出图表；view_figure 识读图/表。" +
      (this.serperOn() ? "需要核对背景、术语或相关工作时，可用 web_search 联网搜索、web_fetch 抓取网页。\n" : "需要抓取网页正文时可用 web_fetch。\n") +
      "流程：先 list_sections；再对值得读的章节逐个 read_section；对真正关键的句子调用 highlight（每节通常 2-6 句，精选，避免过度标注）；覆盖重要章节后调用 finish 结束。\n" +
      (deep ? "【深读模式】务必遍历所有章节（对每个 section 都 read_section），并对每张图/表 view_figure。\n" : "") +
      "类别只能是 contribution / method / result / limitation / keyterm。highlight 的 id 必须来自 read_section 返回的 id。";
    const messages: ChatMessage[] = [{ role: "system", content: sys }, { role: "user", content: deep ? "请深读本文档（遍历所有章节 + 看所有图表）并标注关键句。先 list_sections。" : "请通读本文档并标注关键句。先 list_sections。" }];
    const tools = toolSchemas(fmt, { serper: this.serperOn() });

    try {
      let finished = false, nudged = false;
      for (let turn = 0; turn < MAX_TURNS && !finished; turn++) {
        if (this.cancel || this.source !== source || this.sourceEpoch !== epoch) break;
        if (tc.run.keys.length >= MAX_ANN) { trace.append({ label: "提示", outcome: "已达标注上限" }); break; }
        this.setStatus("阅读中… 第 " + (turn + 1) + " 步", "busy");
        let parsed;
        try { parsed = await this.plugin.llm.toolTurn(messages, tools); }
        catch (e: any) { trace.append({ label: "请求失败", outcome: String(e.message || e).slice(0, 80) }); break; }
        if (!parsed.calls.length) {
          if (!nudged && tc.run.keys.length === 0) { nudged = true; this.plugin.llm.pushAssistantToolTurn(fmt, messages, parsed); messages.push({ role: "user", content: "请使用工具：先 list_sections，再 read_section，然后 highlight 关键句，最后 finish。" }); continue; }
          if (parsed.text) await this.renderInto(trace.body.createDiv("air-tool-thought"), parsed.text, source);
          break;
        }
        this.plugin.llm.pushAssistantToolTurn(fmt, messages, parsed);
        const results: { id: string; name: string; output: string }[] = [];
        for (const call of parsed.calls) {
          if (this.cancel || this.source !== source) break;
          steps++; setHead();
          if (call.name === "read_section" && tc.reads >= MAX_READS) { results.push({ id: call.id, name: call.name, output: JSON.stringify({ error: "read limit reached" }) }); continue; }
          const r = await execTool(tc, call);
          if (this.source !== source || this.sourceEpoch !== epoch) break;
          trace.append(r.render);
          results.push({ id: call.id, name: call.name, output: r.output });
          if (r.finish) finished = true;
          if (tc.run.keys.length >= MAX_ANN) break;
        }
        this.plugin.llm.pushToolResults(fmt, messages, results);
        if (this.source !== source) return;
        setHead(); this.scrollLatest();
      }
      if (this.source !== source || this.sourceEpoch !== epoch) return;
      headline.setText((this.cancel ? "已停止，" : "") + "本次共标注 " + tc.run.keys.length + " 处");
      this.renderAgentSummary(bubble, source, tc);
      this.setStatus(this.cancel ? "已停止。" : "完成，已标注 " + tc.run.keys.length + " 处。", this.cancel ? "muted" : "ok");
    } catch (e: any) { headline.setText("出错：" + (e.message || e)); }
    finally { if (this.source === source) { this.streaming = false; this.updateSendButton(); } }
  }

  private renderAgentSummary(bubble: HTMLElement, source: SourceDoc, tc: ToolCtx) {
    const legend = bubble.createDiv("air-agent-legend");
    for (const cat of ["contribution", "method", "result", "limitation", "keyterm"]) {
      if (!tc.tally[cat]) continue;
      const item = legend.createSpan({ cls: "air-agent-legenditem", text: (CATEGORY_LABELS[cat] || cat) + " " + tc.tally[cat] });
      item.style.borderBottom = "2px solid " + colorForCategory(cat);
    }
    if (!tc.run.keys.length) return;
    const btn = bubble.createEl("button", { cls: "air-followup", text: "撤销本次标注" });
    let uids = tc.run.keys.slice();
    const items: ApplyItem[] = tc.run.applied.map((a) => ({
      block: tc.byId.get(a.blockId)!, comment: a.comment, color: a.color, category: a.category,
    }));
    let undone = false;
    btn.onclick = async () => {
      btn.disabled = true;
      try {
        if (undone) {
          const applied = await this.applyAnnotations(source, items);
          uids = applied.map((a) => a.uid);
          undone = false;
          btn.setText("撤销本次标注（已重做 " + applied.length + " 处）");
        } else {
          const removed = await this.removeAnnotations(source, uids);
          undone = true;
          btn.setText("重做本次标注（已撤销 " + removed + " 处）");
        }
      } catch (e: any) { new Notice(String(e.message || e)); }
      finally { btn.disabled = false; }
    };
  }

  // Apply [[hl]]/[[note]] directives from an answer to the source of that answer.
  private async autoApplyDirectives(source: SourceDoc, text: string): Promise<number> {
    const byId = indexBlocks(await this.ensureBlocks(source));
    const re = /(?:\b(contribution|method|result|limitation|keyterm)\b[^\[]{0,40})?\[\[(hl|note):B?(\d+)(?:\|([^\]]*))?\]\]/gi;
    const perBlock = new Map<number, { comment: string; category: string | null }>();
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const cat = m[1] ? m[1].toLowerCase() : null;
      const id = Number(m[3]);
      const note = m[2].toLowerCase() === "note" ? (m[4] || "") : "";
      const cur = perBlock.get(id) || { comment: "", category: null };
      if (note && !cur.comment) cur.comment = note;
      if (cat && !cur.category) cur.category = cat;
      perBlock.set(id, cur);
    }
    const items: ApplyItem[] = [];
    for (const [id, info] of perBlock) { const b = byId.get(id); if (b) items.push({ block: b, comment: info.comment, category: info.category }); }
    return (await this.applyAnnotations(source, items)).length;
  }

  // ------------------------------------------------- navigation & previews
  private async revealSourceFile(source: SourceDoc) {
    const { workspace } = this.app;
    const existing = workspace.getLeavesOfType(source.kind === "pdf" ? "pdf" : "markdown")
      .find(leaf => (leaf.view as MarkdownView).file === source.file);
    if (existing) {
      await workspace.revealLeaf(existing);
      return existing;
    }
    const leaf = workspace.getLeaf("tab");
    await leaf.openFile(source.file);
    return leaf;
  }

  async navigateTo(block: Block) {
    if (!this.source) return;
    const source = this.source;
    if (source.kind === "pdf") {
      const leaf = this.pdfLeaf(source.file);
      if (!leaf && block.page) {
        await this.app.workspace.openLinkText(source.path + "#page=" + block.page, "", true);
        return;
      }
      if (leaf && block.page) {
        await this.app.workspace.revealLeaf(leaf);
        pdfGoToPage(leaf.view, block.page);
      }
      return;
    }
    const leaf = await this.revealSourceFile(source);
    if (this.source !== source) return;
    const view = leaf.view as MarkdownView;
    const editor = view && view.editor;
    if (editor && block.startOffset != null) {
      try {
        const from = editor.offsetToPos(block.startOffset);
        const to = editor.offsetToPos(Math.min(block.endOffset!, editor.getValue().length));
        editor.setSelection(from, to);
        editor.scrollIntoView({ from, to }, true);

      } catch (e) {}
    }
  }
  private showPreview(block: Block, ev: MouseEvent) {
    const p = this.previewEl; p.setText(block.text || ""); p.style.display = "block";
    const target = (ev.currentTarget as HTMLElement).getBoundingClientRect();
    const panel = this.contentEl.getBoundingClientRect();
    const left = Math.max(4, Math.min(target.left - panel.left, panel.width - p.offsetWidth - 4));
    const below = target.bottom - panel.top + 4;
    p.style.left = left + "px";
    p.style.top = (below + p.offsetHeight <= panel.height ? below : Math.max(4, target.top - panel.top - p.offsetHeight - 4)) + "px";
  }

  private async applyFromButton(source: SourceDoc, block: Block, kind: "hl" | "note", comment: string, btn: HTMLElement) {
    if (this.source !== source || (btn as any)._busy) return;
    (btn as any)._busy = true;
    const original = btn.getText();
    const applyClick = btn.onclick;
    btn.setText("…");
    try {
      const [result] = await this.applyAnnotations(source, [{ block, comment: kind === "note" ? comment : "" }]);
      if (!result) { btn.setText("已存在 " + locLabel(block)); return; }
      btn.empty();
      btn.addClass("air-apply-done");
      btn.createSpan({ cls: "air-apply-label", text: "已标注 " + locLabel(block) + " · 点击跳转" });
      const del = btn.createSpan({ cls: "air-apply-del", text: "✕" });
      del.title = "取消该标注";
      del.onclick = async (e) => {
        e.preventDefault();
        e.stopPropagation();
        if ((btn as any)._busy) return;
        (btn as any)._busy = true;
        try {
          await this.removeAnnotations(source, [result.uid]);
          btn.removeClass("air-apply-done");
          btn.setText(original);
          btn.onclick = applyClick;
        } catch (err: any) { new Notice(String(err.message || err)); }
        finally { (btn as any)._busy = false; }
      };
      btn.onclick = (e) => { e.preventDefault(); if (this.source === source) void this.navigateTo(block); };
    } catch (e: any) {
      btn.setText(original);
      new Notice(String(e.message || e));
    } finally { (btn as any)._busy = false; }
  }

  // --------------------------------------------------------- figure vision
  private async figureDataURI(block: Block, source = this.source): Promise<string> {
    if (!source) throw new Error("无文档");
    if (source.kind !== "md" || !block.src) throw new Error("该块不是可识读的图片。");
    let src = block.src;
    if (/^https?:\/\//i.test(src)) {
      if (this.plugin.llm.fmt() !== "anthropic") return src;
      const response = await requestUrl({ url: src, method: "GET" });
      if (response.status < 200 || response.status >= 300) throw new Error("图片下载失败：HTTP " + response.status);
      const contentType = (response.headers["content-type"] || "image/png").split(";", 1)[0].toLowerCase();
      if (!contentType.startsWith("image/")) throw new Error("链接没有返回图片。");
      return "data:" + contentType + ";base64," + arrayBufferToBase64(response.arrayBuffer);
    }
    const dest = this.app.metadataCache.getFirstLinkpathDest(src, source.path);
    if (!dest) throw new Error("找不到图片：" + src);
    const buf = await this.app.vault.readBinary(dest);
    const b64 = arrayBufferToBase64(buf);
    const ext = (dest.extension || "png").toLowerCase();
    const mime = ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "gif" ? "image/gif" : ext === "webp" ? "image/webp" : "image/png";
    return "data:" + mime + ";base64," + b64;
  }
  private async figureDigest(maxFigs: number, source: SourceDoc, stopped: () => boolean): Promise<string> {
    const blocks = source.blocks || [];
    const figs = blocks.filter((b) => (b.type === "image") && b.src).slice(0, maxFigs);
    if (!figs.length) return "";
    const out: string[] = [];
    for (const b of figs) {
      try {
        if (stopped()) break;
        const uri = await this.figureDataURI(b, source);
        if (stopped()) break;
        const vm = this.plugin.llm.buildVisionMessages(this.plugin.llm.fmt(), this.lang(), "一句话说明这张图展示了什么、关键结论。", uri);
        const ans = await this.plugin.llm.callLLM(vm);
        out.push("[B" + b.id + " " + locLabel(b) + "] 图：" + (ans || "").trim().replace(/\s+/g, " "));
      } catch (e) {}
    }
    return out.length ? "【图表视觉摘要】\n" + out.join("\n") + "\n\n" : "";
  }
  private async explainFigure(block: Block) {
    if (this.streaming || this.restoring || this.historyFailed || !this.requireKey()) return;
    const source = this.source;
    if (!source) return;
    this.streaming = true; this.cancel = false; this.updateSendButton();
    this.appendUser("看图解释 " + locLabel(block));
    const { msg, bubble } = this.appendAssistant();
    bubble.setText("正在识图…");
    try {
      const uri = await this.figureDataURI(block, source);
      if (this.source !== source || this.cancel) throw new Error("已停止");
      const idx = (source.blocks || []).findIndex((b) => b.id === block.id);
      const around = (source.blocks || []).slice(Math.max(0, idx - 2), idx + 3).map((b) => b.text).join("\n");
      const vm = this.plugin.llm.buildVisionMessages(this.plugin.llm.fmt(), this.lang(), "请结合语境解读这张" + figKind(block.type) + "：展示了什么、关键结论。附近文字：\n" + around, uri);
      const ans = await this.plugin.llm.callLLM(vm);
      if (this.source !== source) return;
      if (this.cancel) throw new Error("已停止");
      bubble.empty(); await this.renderInto(bubble, ans, source);
      if (this.source !== source) return;
      this.addActions(msg, ans, null, source);
      const hist = this.plugin.chatStore.get(this.session!.id) || [];
      hist.push({ role: "user", content: "看图解释 " + locLabel(block) }); hist.push({ role: "assistant", content: ans });
      this.plugin.chatStore.set(this.session!.id, hist);
      void this.saveHistory(hist);
    } catch (e: any) { if (this.source === source) bubble.setText(this.cancel ? "已停止。" : "看图失败：" + (e.message || e)); }
    finally { if (this.source === source) { this.streaming = false; this.setStatus(""); this.updateSendButton(); } }
  }

  // --------------------------------------------------------------- model menu
  private toggleModelMenu() {
    if (this.modelMenu) { this.closeModelMenu(); return; }
    const menu = this.modelPillEl.closest(".air-dock")!.createDiv("air-modelmenu");
    menu.onkeydown = ev => { if (ev.key === "Escape") { this.closeModelMenu(); this.modelPillEl.focus(); } };
    const fmtRow = menu.createDiv("air-fmtrow");
    const cur = this.plugin.llm.fmt();
    for (const [val, lbl] of [["chat", "chat"], ["responses", "responses"], ["anthropic", "claude"]] as [any, string][]) {
      const b = fmtRow.createEl("button", { cls: "air-fmt" + (cur === val ? " air-fmt-on" : ""), text: lbl });
      b.onclick = async (e) => { e.stopPropagation(); this.plugin.settings.apiFormat = val; this.modelList = null; await this.plugin.saveSettings(); this.updateModelPill(); this.closeModelMenu(); this.toggleModelMenu(); };
    }
    const listWrap = menu.createDiv("air-modellist");
    this.modelMenu = menu;
    this.modelPillEl.setAttr("aria-expanded", "true");
    this.populateModels(listWrap);
    const onDoc = (ev: MouseEvent) => { if (this.modelMenu && !this.modelMenu.contains(ev.target as Node) && ev.target !== this.modelPillEl) this.closeModelMenu(); };
    (this.modelMenu as any)._onDoc = onDoc;
    menu.ownerDocument.addEventListener("click", onDoc);
    menu.querySelector("button")?.focus();
  }
  private closeModelMenu() { if (this.modelMenu) { const od = (this.modelMenu as any)._onDoc; if (od) this.modelMenu.ownerDocument.removeEventListener("click", od); this.modelMenu.remove(); this.modelMenu = null; this.modelPillEl.setAttr("aria-expanded", "false"); } }
  private async populateModels(wrap: HTMLElement) {
    const render = (ids: string[]) => {
      wrap.empty(); const cur = this.plugin.settings.model;
      for (const id of ids) {
        const it = wrap.createEl("button", { cls: "air-modelitem" + (id === cur ? " air-modelitem-on" : ""), text: id });
        it.onclick = async (e) => { e.stopPropagation(); this.plugin.settings.model = id; await this.plugin.saveSettings(); this.updateModelPill(); this.closeModelMenu(); };
      }
    };
    if (this.modelList) { render(this.modelList); return; }
    wrap.setText("加载模型中…");
    try { const ids = await this.plugin.llm.fetchModels(); if (!wrap.isConnected) return; this.modelList = ids; if (ids.length) render(ids); else wrap.setText("未获取到模型列表"); }
    catch (e: any) { wrap.setText("加载失败: " + (e.message || e)); }
  }

  // --------------------------------------------------------------- misc ops
  private confirmClear(source: SourceDoc) {
    const modal = new Modal(this.app);
    modal.modalEl.classList.add("air-reader-confirm");
    modal.titleEl.setText("清空当前对话？");
    modal.contentEl.createEl("p", {text: source.file.name});
    const actions = modal.contentEl.createDiv("modal-button-container");
    actions.createEl("button", {text: "取消"}).onclick = () => modal.close();
    actions.createEl("button", {cls: "mod-warning", text: "清空对话"}).onclick = () => {
      modal.close();
      if (this.streaming || this.source !== source) return;
      this.plugin.chatStore.set(this.session!.id, []);
      this.plugin.histSummary.delete(this.session!.id);
      void this.saveHistory([]);
      this.emptyChat();
      this.setStatus("已清空对话。");
      this.inputEl.focus();
    };
    modal.open();
  }
  private async saveHistory(hist: ChatMessage[]) {
    const item = this.session!;
    try {
      await this.plugin.conversations.save(item, hist);
      if (item === this.session && !this.closed) this.titleText.setText(item.title);
    } catch (e) { new Notice("对话保存失败：" + e.message); }
  }

  private async saveNote(source = this.source) {
    if (!source) return;
    const hist = this.plugin.chatStore.get(this.session!.id) || [];
    if (!hist.length) { this.setStatus("没有可保存的对话。", "muted"); return; }
    try {
      const f = await saveConversationToNote(this.app, source.file, hist, this.plugin.settings.model);
      this.setStatus("已存为笔记：" + f.basename, "ok");
    } catch (e: any) { this.setStatus("存笔记失败: " + (e.message || e), "error"); }
  }

  // Compact long histories into a rolling summary (ported _compactHistory).
  private async compactHistory(id: string, hist: ChatMessage[]) {
    const KEEP = 12, TRIGGER = 20;
    const conversation = this.plugin.chatStore.get(id);
    const previous = this.plugin.histSummary.get(id);
    const end = hist.length - KEEP;
    if (hist.length < TRIGGER || (previous && end - previous.count < TRIGGER - KEEP)) return previous?.text;
    const older = hist.slice(previous?.count ?? 0, end);
    const convo = older.map(m => (m.role === "user" ? "用户：" : "助手：") + m.content).join("\n");
    try {
      const summary = await this.plugin.llm.callLLM([
        {role: "system", content: "把以下对话压缩成要点笔记。保留结论、问题和偏好。"},
        {role: "user", content: [previous?.text, convo].filter(Boolean).join("\n\n")},
      ]);
      if (summary?.trim() && this.plugin.chatStore.get(id) === conversation && (this.plugin.histSummary.get(id)?.count ?? 0) <= end) {
        this.plugin.histSummary.set(id, {count: end, text: summary.trim()});
        return summary.trim();
      }
    } catch { /* Recent messages are still available to the model. */ }
    return previous?.text;
  }

  // called by the selection popup / commands to quote into the composer
  quoteIntoComposer(text: string, path?: string) {
    this.setQuote((path && path !== this.source?.path ? "《" + path + "》\n" : "") + text.trim());
    this.inputEl.focus();
  }
  activeBlocks(): Block[] { return (this.source && this.source.blocks) || []; }
  activePath(): string | null { return this.source ? this.source.path : null; }
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  let binary = ""; const bytes = new Uint8Array(buf);
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunk)) as any);
  return btoa(binary);
}
