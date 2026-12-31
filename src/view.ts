import { executeAnnotationRun, annotationSummary, annotationRunTitle } from "./ai-reader/annotation-run";
import { Component, Menu, Modal, setIcon, ItemView, MarkdownView, Notice, requestUrl, TFile, WorkspaceLeaf } from "obsidian";
import type AIReaderPlugin from "./ai-reader/plugin";
import { Conversation } from "./ai-reader/conversations";
import { ConversationPicker } from "./ai-reader/conversation-picker";
import { captureEvidence, historyForModel, resolveEvidence, verifyMarkdownBatch } from "./ai-reader/citation-evidence";
import { StreamPreview } from "./ai-reader/stream-preview";
import { watchComposerLayout } from "./ai-reader/composer-layout";
import { AnnotationRun, AppliedAnnotation, Block, ChatMessage, CitationEvidence } from "./types";
import { buildSections, figKind, locLabel, hasLoc, indexBlocks, parseLatexBlocks, parseMarkdownBlocks } from "./source";
import { buildContextBounded, buildRetrievedContext } from "./retrieval";
import { AnnotationSuggestion, renderAssistant } from "./render";
import { toolSchemas, execTool, ToolCtx, ToolBlockSpec } from "./agent";
import { annotationTextRange, ApplyItem, CATEGORY_LABELS, colorForCategory } from "./annotate";
import type { PdfSource } from "./pdf-annotate";
import { isPdfView, extractPdfBlocks, extractStoredPdf, pdfGoToPage } from "./pdf";
import { saveConversationToNote } from "./notes";
import { webSearch, webFetch } from "./websearch";
import { assertSafePublicUrl } from "./net";
import { renderPdfPageToPng } from "./ai-reader/latex/compiler";

export const VIEW_TYPE = "ai-reader-view";
const HISTORY_PAGE_SIZE = 24;

interface SourceDoc { kind: "md" | "pdf" | "tex"; file: TFile; path: string; blocks: Block[] | null; pdfDigest?: string; pdfStamp?: string; pdfChanged?: number; }

const SUPPORTED_EXTS = ["md", "pdf", "tex"];
const LATEX_STUDIO_VIEW_TYPE = "ai-reader-latex-studio";
function sourceKind(file: TFile): "md" | "pdf" | "tex" {
  const ext = file.extension.toLowerCase();
  return ext === "pdf" ? "pdf" : ext === "tex" ? "tex" : "md";
}

const PRESETS = [
  { label: "总结全文", q: "请分【研究问题 / 方法 / 主要发现 / 结论与意义 / 局限】五部分，结构化总结这篇文档。", broad: true },
  { label: "总结(含图表)", q: "结合正文与图表，分【研究问题 / 方法 / 主要发现(含关键图表) / 结论与意义 / 局限】结构化总结。", broad: true, withFigures: true },
  { label: "三行摘要", q: "用三行中文给出极简摘要：问题、方法、结论各一行。", broad: true },
  { label: "关键词", q: "列出 6-10 个关键术语，每个一句话解释，并用 [B<id>] 标注来源。", broad: true },
  { label: "核心贡献", q: "这篇文档的核心贡献是什么？", broad: false },
  { label: "方法", q: "它用了什么方法？简要说明。", broad: false },
  { label: "主要结论", q: "主要结论或实验结果是什么？", broad: false },
  { label: "局限", q: "有哪些局限或未来工作？", broad: false },
  { label: "自动高亮", q: "从全文挑选 6-10 个最关键的句子，每句只给一个指令：划线用 [[hl:<id>]]，需要写理由时用 [[note:<id>|一句话理由]]。逐条给出指令并简要说明理由。", broad: true, autoApply: true },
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
        if (!this.plugin.conversations.items.has(this.session.id)) this.session.path = this.source.path;
        this.updateSourceHeader(this.source);
      }
    }));
    this.registerEvent(this.app.vault.on("delete", file => {
      if (this.session && this.source?.file === file) void this.showSession(this.session, true);
    }));
    this.registerEvent(this.app.vault.on("modify", (file) => {
      if (!this.source || file !== this.source.file) return;
      this.source.blocks = null;
      if (this.source.kind === "pdf") this.source.pdfChanged = (this.source.pdfChanged ?? 0) + 1;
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
    if (this.session) this.plugin.chatStore.release(this.session.id);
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
      const file = this.readingFile() ?? this.source?.file;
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
      menu.addItem(i => i.setTitle(annotationRunTitle(this.plugin.deepRead)).setIcon("highlighter").onClick(() => this.agentAnnotate()));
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
    this.plugin.host.openReaderSettings();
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
    this.newButton.disabled = this.streaming || (!this.source && !this.readingFile());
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
    setIcon(this.sourceIcon, source?.kind === "pdf" ? "file-text" : source?.kind === "tex" ? "file-code-2" : "book-open");
    this.sourceEl.disabled = !source;
    this.sourceEl.title = source ? "打开原文 · " + source.path : "";
    this.sourceEl.setAttr("aria-label", source ? "打开原文：" + source.path : "原文不可用");
    if (!source) {
      this.sourceNameEl.setText(this.session?.path || "未打开文档");
      this.sourceMetaEl.setText(this.session ? "原文未找到" : "");
      return;
    }
    this.sourceNameEl.setText(source.file.basename || source.file.name);
    const kind = source.kind === "pdf" ? "PDF" : source.kind === "tex" ? "LaTeX" : "Markdown";
    const count = source.blocks?.length ? " · " + source.blocks.length + " 个文本块" : "";
    this.sourceMetaEl.setText((state || kind) + count);
  }

  // ----------------------------------------------------------- active source
  private readingFile(): TFile | null {
    // A sidebar click can take focus; the workspace keeps the last active document pane.
    const workspace = this.app.workspace;
    const view = workspace.getMostRecentLeaf(this.leaf?.getContainer?.())?.view;
    if (view instanceof MarkdownView || isPdfView(view)) return (view as MarkdownView).file;
    if (view?.getViewType?.() === LATEX_STUDIO_VIEW_TYPE) {
      const f = (view as any).getActiveVaultFile?.() ?? (view as any).file;
      if (f && typeof f.path === "string" && typeof f.extension === "string") return f as TFile;
    }
    const file = workspace.getActiveFile();
    return file && SUPPORTED_EXTS.includes(file.extension.toLowerCase()) ? file : null;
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
      const file = preferredFile && SUPPORTED_EXTS.includes(preferredFile.extension.toLowerCase()) ? preferredFile : this.readingFile();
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
    if (!SUPPORTED_EXTS.includes(file.extension.toLowerCase())) return;
    const serial = ++this.selection;
    if (file.path === this.source?.path && !this.historyFailed && (!fresh ||
        (!this.streaming && !this.restoring && !this.inputEl.value && !this.quote && !this.plugin.chatStore.get(this.session!.id)?.length))) {
      await this.restoring;
      this.inputEl.focus();
      return;
    }
    const store = this.plugin.conversations;
    await store.ready();
    if (this.closed || serial !== this.selection) return;
    const existing = fresh ? undefined : store.recent(file.path)[0];
    const draft = fresh ? undefined : this.plugin.unsentConversations.get(file);
    const item = draft && !store.items.has(draft.id) && this.plugin.drafts.has(draft.id) ? draft : existing ?? draft ?? store.draft(file.path);
    if (!store.items.has(item.id)) this.plugin.unsentConversations.set(file, item);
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
    if (this.session?.id !== item.id) {
      this.plugin.chatStore.retain(item.id);
      if (this.session) this.plugin.chatStore.release(this.session.id);
    }
    this.session = item;
    this.plugin.conversations.select(item.id);
    this.titleText.setText(item.title);
    const file = this.app.vault.getFileByPath ? this.app.vault.getFileByPath(item.path) : this.app.vault.getAbstractFileByPath(item.path) as TFile;
    this.source = file && SUPPORTED_EXTS.includes(file.extension.toLowerCase()) ? {file, path: file.path,
      kind: sourceKind(file), blocks: null} : null;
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
      if (this.sourceEpoch !== epoch || this.closed) return;
      if (saved.length) this.plugin.chatStore.restore(id, saved);
      hist = this.plugin.chatStore.get(id) ?? saved;
    }
    if (this.sourceEpoch === epoch && !this.closed) await this.renderHistory(hist);
  }

  private async ensureBlocks(source = this.source, fromVault = false): Promise<Block[]> {
    if (!source) throw new Error("没有活动文档");
    const stamp = source.file.stat.mtime + ":" + source.file.stat.size;
    if (source.kind === "pdf" && source.pdfStamp === stamp && source.blocks?.length) return source.blocks;
    let blocks: Block[];
    if (source.kind === "md" || source.kind === "tex") {
      blocks = await this.plugin.markdownBlocks.get(source.file);
    } else {
      if (this.source === source) this.setStatus("正在读取文档…", "busy");
      const generation = source.pdfChanged;
      // A visible PDF.js viewer can still hold its previous bytes after a vault edit.
      const viewer = !fromVault && generation === undefined && !source.pdfStamp && this.pdfLeaf(source.file)?.view;
      const isCurrent = () => this.source === source && !this.closed && source.pdfChanged === generation &&
        stamp === source.file.stat.mtime + ":" + source.file.stat.size;
      const readFile = async () => extractStoredPdf(await this.app.vault.readBinary(source.file), isCurrent);
      const pdf = await extractPdfBlocks(viewer || undefined, isCurrent, readFile);
      if (!isCurrent()) throw new Error("PDF 在读取时已变化，请重试。");
      blocks = pdf.blocks;
      source.pdfDigest = pdf.digest;
      source.pdfStamp = stamp;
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
    if (source.kind === "pdf") return this.plugin.pdfAnnotator.apply(this.pdfSource(source), items);
    return Promise.reject(new Error("LaTeX 源文件暂不支持写入高亮标注。"));
  }

  private removeAnnotations(source: SourceDoc, uids: string[]): Promise<number> {
    if (source.kind === "md") return this.plugin.annotator.removeByUids(source.file, uids);
    if (source.kind === "pdf") return this.plugin.pdfAnnotator.remove(this.pdfSource(source), uids);
    return Promise.reject(new Error("LaTeX 源文件暂不支持移除高亮标注。"));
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
    if (source && !source.blocks && page.some(m => m.evidence?.anchors?.length)) {
      try { await this.ensureBlocks(source, true); } catch { /* Keep the answer readable if its source is unavailable. */ }
    }
    if (this.closed || this.sourceEpoch !== epoch) return;
    const turns = this.msgsEl.ownerDocument.createElement("div");
    const renders: {bubble: HTMLElement; message: ChatMessage}[] = [];
    for (const [offset, message] of page.entries()) {
      const content = String(message.content);
      if (message.role === "user") this.appendUser(content, turns);
      else if (message.role === "assistant") {
        const {msg, bubble} = this.appendAssistant(turns);
        if (message.annotationRun) {
          this.restoreAnnotationRun(msg, bubble, source, message);
          continue;
        }
        renders.push({bubble, message});
        let question: string | null = null;
        if (start + offset === hist.length - 1) {
          question = "";
          for (let i = hist.length - 2; i >= 0; i--) {
            if (hist[i].role === "user") { question = String(hist[i].content); break; }
          }
        }
        this.addActions(msg, content, question, source, message);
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
        if (more.disabled || this.streaming || this.closed || this.sourceEpoch !== epoch) return;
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
        const {bubble, message} = renders.pop();
        if (!this.msgsEl.contains(bubble)) return;
        await this.renderInto(bubble, String(message.content), source, message);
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

  private async renderInto(bubble: HTMLElement, text: string, source = this.source, message?: ChatMessage) {
    if (this.closed || source !== this.source) return;
    const blocks = source?.blocks;
    const evidence = message ? message.evidence : captureEvidence(text, blocks, source?.pdfDigest);
    const references = resolveEvidence(evidence, blocks, source?.pdfDigest);
    const original = new Map([...references].map(([id, block]) => [block, id]));
    const checked = async (block: Block, action: (verified: Block) => void) => {
      try {
        if (!source || this.source !== source || this.closed) return;
        const latest = await this.ensureBlocks(source);
        if (this.source !== source || this.closed) return;
        const verified = latest === blocks ? block : resolveEvidence(evidence, latest, source.pdfDigest).get(original.get(block)!);
        if (verified) action(verified);
        else new Notice("原文已更改，无法确认这条引用的位置。");
      } catch (e) { new Notice("无法定位原文：" + e.message); }
    };
    const verify = (block: Block) => (current: Block[]) => resolveEvidence(evidence, current).get(original.get(block)!);
    const go = (block: Block) => void checked(block, b => void this.navigateTo(b, undefined, verify(block)));
    this.renderOwners.get(bubble)?.unload();
    const owner = new Component();
    owner.load();
    this.renderOwners.set(bubble, owner);
    try {
      const buttons = new Map<number, HTMLButtonElement>();
      const suggestions = await renderAssistant(bubble, text, {
        app: this.app, component: owner, sourcePath: source?.path ?? "", references,
        unresolvedLabel: evidence ? "原文待核对" : "缺少来源快照",
        unresolvedQuote: id => evidence?.anchors?.find(a => a.id === id)?.quote,
        onNavigate: go, onFig: b => void checked(b, verified => void this.explainFigure(verified)),
        onAnnotationButton: (id, button) => buttons.set(id, button),
        onPreview: (text, ev) => this.showPreview(text, ev),
        onPreviewOut: () => (this.previewEl.style.display = "none"),
      });
      if (source && buttons.size && this.renderOwners.get(bubble) === owner) {
        const row = message && !bubble.closest(".air-tool-thought")
          ? bubble.closest(".air-msg")?.querySelector<HTMLElement>(".air-actions") : null;
        return this.bindAnnotationActions(source, evidence, suggestions, buttons, row, go, references);
      }
    } catch (error) {
      if (this.renderOwners.get(bubble) !== owner) return;
      owner.unload();
      this.renderOwners.delete(bubble);
      bubble.setText(text);
      console.warn("AI Reader: Markdown rendering failed", error);
    }
  }

  private addActions(msg: HTMLElement, fullText: string, question: string | null, source = this.source, message?: ChatMessage) {
    if (message?.turnState) {
      const status = message.turnState === "failed" ? "回答中断 · " + (message.turnError || "请求失败")
        : message.turnState === "pending" ? "上次生成中断" : "已停止生成";
      msg.createDiv({cls: "air-meta", text: status});
    }
    const row = msg.createDiv("air-actions");
    const mk = (label: string) => row.createEl("button", { cls: "air-action", text: label });
    if (fullText) {
      const copy = mk("复制");
      copy.onclick = async () => {
        try { await navigator.clipboard.writeText(fullText); copy.setText("已复制"); }
        catch { copy.setText("复制失败"); }
        setTimeout(() => copy.setText("复制"), 1200);
      };
    }
    if (question && source) {
      const retry = mk(message?.turnState ? "重试" : "重新生成");
      retry.addClass("air-regen");
      retry.onclick = () => {
        if (source !== this.source || msg !== this.msgsEl.lastElementChild) return;
        const preset = PRESETS.find(p => p.q === question);
        void this.send(question, {replace: msg, broad: preset?.broad, annos: preset?.annos, withFigures: preset?.withFigures});
      };
    }
    if (question !== null && source && !message?.turnState) {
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
    const item = this.session!;
    const id = item.id;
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
    const prior = opts.replace ? hist.at(-1) : undefined;
    const slot = opts.replace ? hist.length - 1 : hist.length + 1;
    if (!opts.replace) hist.push({role: "user", content: text}, {role: "assistant", content: "", turnState: "pending"});
    let blocks: Block[] = [], digest: string | undefined;
    const response = (content: string, turnState?: ChatMessage["turnState"], turnError?: string): ChatMessage =>
      ({role: "assistant", content, evidence: captureEvidence(content, blocks, digest), turnState, turnError});
    let checkpoint: ReturnType<typeof setTimeout>, checkpointWrite: Promise<void> | undefined;
    let persisted: Promise<void>;
    const commit = (message: ChatMessage) => {
      clearTimeout(checkpoint);
      committed = true;
      hist[slot] = message;
      if (opts.replace) {
        this.releaseRenders(opts.replace);
        opts.replace.remove();
      }
      persisted = this.saveHistory(hist, item);
    };
    const savePartial = () => {
      if (checkpoint || checkpointWrite || (prior && !prior.turnState)) return;
      checkpoint = setTimeout(() => {
        checkpoint = undefined;
        if (!current() || committed || !partial.trim()) return;
        hist[slot] = response(partial, "pending");
        checkpointWrite = this.saveHistory(hist, item, "checkpoint").finally(() => { checkpointWrite = undefined; });
      }, 4000);
    };
    this.interruptTurn = () => {
      clearTimeout(checkpoint);
      if (!committed && (!prior || (prior.turnState && partial.trim()))) commit(response(partial, "stopped"));
    };
    try {
      if (!opts.replace || prior?.turnState) {
        await this.persistHistory(item, hist);
        ensureCurrent();
        this.titleText.setText(item.title);
      }
      blocks = await this.ensureBlocks(source);
      digest = source.pdfDigest;
      ensureCurrent();
      this.updateSourceHeader(source);
      const budget = this.maxChars();
      let extra = "";
      const prepend = (part: string) => { extra = (part + "\n\n" + extra).slice(0, Math.floor(budget / 2)); };
      if (opts.annos && source.kind === "md") {
        const ua = await this.plugin.annotator.getUserAnnotations(source.file);
        ensureCurrent();
        if (ua.length) prepend("【用户在笔记中的高亮与批注】\n" + ua.join("\n"));
        else this.setStatus("这篇笔记还没有你的高亮/批注。", "muted");
      }
      if (opts.withFigures) { this.setStatus("正在识读图表…", "busy"); try { const fd = await this.figureDigest(2, source, stopped, controller.signal); if (fd) prepend(fd); } catch (e) {} }
      ensureCurrent();
      const remaining = budget - extra.length;
      const ctx = extra + (opts.broad ? buildContextBounded(blocks, remaining) : buildRetrievedContext(blocks, text, remaining));
      meta.ctxChars = ctx.length;
      this.setStatus("生成中…", "busy");
      const sumNote = await this.compactHistory(id, contextHistory, controller.signal);
      ensureCurrent();
      const deep = this.plugin.deepRead;
      const pdfVision = source.kind === "pdf" && this.supportsVision();
      const webNote = this.serperOn()
        ? "需要文档之外的背景、最新进展、术语或相关工作时，可用 web_search 联网搜索、web_fetch 抓取网页正文。"
        : "需要抓取某个网页正文时可用 web_fetch。";
      const pdfVisionNote = pdfVision ? "view_pdf_page 渲染并视觉识读 PDF 指定页（检查图表、表格、公式和版面排版）；" : "";
      const toolNote = "\n\n上面的正文可能是节选。你可以调用工具查阅更多内容：list_sections 看章节结构；read_section 读取某一章拿到每句 id；list_figures 列出图表；view_figure 识读某张图/表；" +
        pdfVisionNote + webNote +
        (deep ? "【深读模式】回答前请主动用 list_sections + read_section 读取所有相关章节，并对相关图/表 view_figure。" : "当注入正文不足以准确回答、或涉及具体数据/图表时，请主动调用 read_section / view_figure 查阅后再答；普通问题可直接作答。");
      const sys = this.plugin.llm.systemPrompt(ctx, this.lang()) + toolNote + (sumNote ? "\n\n【早期对话要点】\n" + sumNote : "");
      const messages: ChatMessage[] = [{ role: "system", content: sys }, ...contextHistory.slice(sumNote ? this.plugin.histSummary.get(id)?.count ?? 0 : -20)
        .filter(m => m.content).map(m => historyForModel(m, blocks, digest))];
      messages.push({ role: "user", content: text });

      const fmt = this.plugin.llm.fmt();
      const tools = toolSchemas(fmt, { serper: this.serperOn(), highlight: false, pdfVision });
      let tc: ToolCtx | undefined;
      let trace: ReturnType<AIReaderView["createToolTrace"]>;
      let answerEl = bubble.createDiv("air-answer");
      let full = "";
      let exhaustedTools = false;
      const MAX_ROUNDS = deep ? 16 : 8;
      for (let round = 0; round < MAX_ROUNDS && !this.cancel; round++) {
        if (round > 0) trimOldToolOutputs(messages);
        const turnEl = answerEl;
        const preview = new StreamPreview(turnEl, controller.signal, () => this.scrollLatest());
        const res = await this.plugin.llm.streamAnswer(messages, tools, delta => {
          if (stopped()) return;
          partial += delta;
          savePartial();
          preview.push(delta);
        }, stopped, meta, controller.signal).finally(() => preview.dispose());
        ensureCurrent();
        if (res.calls && res.calls.length && !this.cancel) {
          tc ??= this.buildToolCtx(source, blocks, false, controller.signal);
          this.plugin.llm.pushAssistantToolTurn(fmt, messages, { text: res.text, calls: res.calls });
          trace ??= this.createToolTrace(bubble, blocks, digest);
          if (res.text?.trim()) {
            turnEl.addClass("air-tool-thought");
            trace.body.appendChild(turnEl);
            await this.renderInto(turnEl, res.text, source, response(res.text));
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
          if (round === MAX_ROUNDS - 1) exhaustedTools = true;
          continue;
        }
        full = res.text || ""; break;
      }

      if (!full.trim() && exhaustedTools && !this.cancel) {
        this.setStatus("正在汇总结果…", "busy");
        trimOldToolOutputs(messages);
        const nudge = "已达到工具调用轮次上限。请不再调用任何工具，直接基于前面已收集的所有正文与工具结果，综合给出完整、准确的最终回答。";
        const lastMsg = messages[messages.length - 1];
        if (fmt === "anthropic" && lastMsg?.role === "user" && Array.isArray(lastMsg.content)) {
          lastMsg.content = [...lastMsg.content, { type: "text", text: nudge }];
        } else {
          messages.push({ role: "user", content: nudge });
        }
        const synth = await this.plugin.llm.callLLM(messages, controller.signal);
        ensureCurrent();
        full = synth || "";
        partial = full;
      }

      bubble.removeClass("air-streaming");
      ensureCurrent();
      if (!full.trim()) throw new Error("模型没有返回正文。");
      if (meta?.finishReason === "length") {
        full += "\n\n> *(回复因达到长度上限被截断，可发送「继续」补全)*";
      }
      const answer = response(full);
      commit(answer);
      if (answer.evidence && !source.blocks) {
        try { await this.ensureBlocks(source); } catch { /* The saved quote remains available. */ }
      }
      this.addActions(msg, full, text, source, answer);
      const applyPending = await this.renderInto(answerEl, full, source, answer);
      ensureCurrent();
      this.addMetaLine(msg, meta, full);
      this.setStatus("");
      if (opts.autoApply && applyPending) {
        const n = await applyPending();
        if (current()) this.setStatus(n ? "已自动高亮 " + n + " 处。" : "未识别到可高亮的句子。");
      }
    } catch (e: any) {
      if (!current()) return;
      bubble.removeClass("air-streaming");
      if (committed) {
        this.setStatus("回答已生成，后续操作失败 · " + (e.message || e), "error");
      } else if (prior && (!prior.turnState || !partial.trim())) {
        this.releaseRenders(msg);
        msg.remove();
        this.setStatus(this.cancel ? "已停止，保留原回答。" : "重试失败 · " + (e.message || e), this.cancel ? "muted" : "error");
      } else {
        const answer = response(partial, this.cancel ? "stopped" : "failed", this.cancel ? undefined : String(e.message || e));
        commit(answer);
        const targetEl = bubble.querySelector(".air-trace")
          ? (bubble.querySelector<HTMLElement>(".air-answer:last-of-type") ?? bubble.createDiv("air-answer"))
          : bubble;
        this.releaseRenders(targetEl);
        this.addActions(msg, partial, text, source, answer);
        await this.renderInto(targetEl, partial, source, answer);
        if (!current()) return;
        this.setStatus("");
      }
    } finally {
      clearTimeout(checkpoint);
      await persisted;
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
  private supportsVision(): boolean {
    const fmt = this.plugin.llm.fmt();
    if (fmt === "anthropic") return true;
    const m = (this.plugin.settings.model || "").toLowerCase();
    if (!m) return false;
    if (/(deepseek-(chat|reasoner|coder|r1|v3)|gpt-3\.5|o1-mini|text-embedding|bge-|whisper|tts-)/i.test(m)) return false;
    return /(gpt-4o|gpt-4\.1|gpt-4\.5|gpt-5|gpt-4-turbo|gpt-4-vision|o1|o3|o4|claude|gemini|vision|vl|pixtral|llava|glm-4v|glm-4\.5v|internvl|minicpm-v|cogvlm|qwen2\.5-vl|qwen3-vl|step-1v)/i.test(m);
  }

  private buildToolCtx(source: SourceDoc, blocks: Block[], allowWrite = false, signal?: AbortSignal): ToolCtx {
    const byId = indexBlocks(blocks);
    const canViewPdf = source.kind === "pdf" && this.supportsVision();
    return {
      sections: buildSections(blocks), byId, blocks,
      reads: 0,
      highlight: allowWrite && source.kind !== "tex" ? async (block, cat, reason) => {
        const evidence = source.kind === "md" ? captureEvidence(`[B${block.id}]`, blocks) : undefined;
        const verifyBlock = evidence ? (snapshot: Block[]) => resolveEvidence(evidence, snapshot).get(block.id) : undefined;
        const [result] = await this.applyAnnotations(source, [{block, comment: reason, category: cat, verifyBlock}]);
        return result ?? null;
      } : undefined,
      viewFigure: async (block) => {
        const uri = await this.figureDataURI(block, source, signal);
        const vm = this.plugin.llm.buildVisionMessages(this.plugin.llm.fmt(), this.lang(), "请详细描述这张" + figKind(block.type) + "展示的内容、坐标轴/变量、关键趋势与结论。", uri);
        return await this.plugin.llm.callLLM(vm, signal);
      },
      renderPdfPage: canViewPdf ? async (page: number): Promise<string | null> => {
        try {
          const adapter: any = this.app.vault.adapter;
          if (!adapter || typeof adapter.getFullPath !== "function") return null;
          const absPath = adapter.getFullPath(source.file.path);
          if (!absPath) return null;
          const texBinPath = (this.plugin.host as any).getLatexSettings?.()?.texBinPath;
          const rendered = await renderPdfPageToPng(absPath, page, 110, texBinPath);
          return `data:${rendered.mimeType};base64,${rendered.base64}`;
        } catch {
          return null;
        }
      } : undefined,
      describeImage: canViewPdf ? async (uri: string, prompt: string) => {
        const vm = this.plugin.llm.buildVisionMessages(this.plugin.llm.fmt(), this.lang(), prompt, uri);
        return await this.plugin.llm.callLLM(vm, signal);
      } : undefined,
      serper: !!(this.plugin.settings.serperKey || "").trim(),
      webSearch: (q, num) => webSearch(this.plugin.settings.serperKey, q, num, signal),
      webFetch: (url) => webFetch(url, signal),
    };
  }
  private serperOn(): boolean { return !!(this.plugin.settings.serperKey || "").trim(); }

  private createToolTrace(parent: HTMLElement, blocks: Block[], digest?: string) {
    const source = this.source;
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
      else if (r.jumpId != null && source) {
        const id = r.jumpId, block = indexBlocks(blocks).get(id);
        const evidence = captureEvidence("[B" + id + "]", blocks, digest);
        header.onclick = async () => {
          try {
            if (!block || source !== this.source) return;
            if (source.kind === "md" && r.annotationId) { await this.navigateTo(block, r.annotationId); return; }
            const verify = (current: Block[]) => resolveEvidence(evidence, current, source.pdfDigest).get(id);
            const target = verify(await this.ensureBlocks(source));
            if (source !== this.source) return;
            if (target) await this.navigateTo(target, undefined, verify);
            else new Notice("原文已变化，无法确认这条记录的位置。");
          } catch (e) { new Notice("无法定位原文：" + e.message); }
        };
      }
    }};
  }

  // ----------------------------------------------- agentic read & annotate
  async agentAnnotate() {
    const source = this.source, item = this.session;
    if (!source || !item) { new Notice("打开一篇笔记或 PDF 再运行。"); return; }
    if (source.kind === "tex") { new Notice("LaTeX 源文件暂不支持自动高亮标注。"); return; }
    if (this.restoring || this.historyFailed || this.streaming || !this.requireKey()) return;

    const epoch = this.sourceEpoch;
    const current = () => !this.closed && this.sourceEpoch === epoch && this.session === item;
    const controller = this.controller = new AbortController();
    this.streaming = true; this.cancel = false; this.updateSendButton();
    const deep = this.plugin.deepRead;
    const question = annotationRunTitle(deep);
    const run: AnnotationRun = {status: "running", sectionsRead: 0, sectionsTotal: 0, pagesRead: 0, blocksRead: 0, blocksTotal: 0,
      figuresRead: 0, figuresTotal: 0, applied: []};
    const message: ChatMessage = {role: "assistant", content: "", annotationRun: run};
    const history = this.plugin.chatStore.get(item.id) ?? [];
    this.plugin.chatStore.set(item.id, history);
    history.push({role: "user", content: question}, message);
    this.appendUser(question);
    const {msg, bubble} = this.appendAssistant();
    const headline = bubble.createDiv({cls: "air-agent-sum", text: "正在读取原文…"});
    const checkpoint = async () => {
      message.content = annotationSummary(run);
      // A user may have cleared this chat while a previous write was settling.
      const latest = this.plugin.chatStore.get(item.id);
      if (!latest?.includes(message)) return;
      await this.persistHistory(item, latest, run.status === "running" ? "checkpoint" : "activity");
      if (current()) { this.plugin.conversations.select(item.id); this.titleText.setText(item.title); }
    };
    this.interruptTurn = () => {
      if (run.status !== "running") return;
      run.status = "interrupted";
      controller.abort();
      void checkpoint().catch(e => new Notice("标注记录保存失败：" + e.message));
    };
    this.plugin.chatStore.retain(item.id);
    try {
      // Persist the run before the model can write anything to the source.
      await checkpoint();
      if (controller.signal.aborted) return;
      const blocks = await this.ensureBlocks(source);
      if (controller.signal.aborted) return;
      const ctx = this.buildToolCtx(source, blocks, true, controller.signal);
      const trace = this.createToolTrace(bubble, blocks, source.pdfDigest);
      this.setStatus("正在阅读并标注…", "busy");
      await executeAnnotationRun(run, ctx, this.plugin.llm, {
        language: this.lang(), deep, signal: controller.signal, digest: source.pdfDigest,
        checkpoint, trace: step => {
          if (current() && !controller.signal.aborted) {
            trace.append(step); headline.setText(annotationSummary(run)); this.scrollLatest();
          }
        }
      });
    } catch (e) {
      if (!controller.signal.aborted) {
        run.status = run.pagesRead || run.figuresRead || run.applied.length ? "partial" : "failed";
        run.reason = String(e.message || e);
      }
    } finally {
      if (controller.signal.aborted && run.status === "running") run.status = "cancelled";
      try { await checkpoint(); }
      catch (e) { new Notice("标注记录保存失败：" + e.message); }
      this.plugin.chatStore.release(item.id);
      if (current()) {
        headline.setText(annotationSummary(run));
        this.renderAgentSummary(bubble, source, message);
        this.setStatus(message.content, run.status === "failed" ? "error" : run.status === "completed" ? "ok" : "muted");
        this.streaming = false; this.controller = undefined; this.interruptTurn = undefined;
        this.updateSendButton(); this.scrollLatest();
      }
    }
  }

  private restoreAnnotationRun(_msg: HTMLElement, bubble: HTMLElement, source: SourceDoc | null, message: ChatMessage) {
    const run = message.annotationRun!;
    // A process exit can leave the last durable checkpoint in a running state.
    const stored = run.status === "running" ? {...run, status: "interrupted" as const} : run;
    bubble.createDiv({cls: "air-agent-sum", text: annotationSummary(stored)});
    this.renderAgentSummary(bubble, source, message);
  }

  private renderAgentSummary(bubble: HTMLElement, source: SourceDoc | null, message: ChatMessage) {
    const run = message.annotationRun!;
    if (!run.applied.length) return;
    const legend = bubble.createDiv("air-agent-legend");
    for (const [cat, label] of Object.entries(CATEGORY_LABELS)) {
      const count = run.applied.filter(a => a.category === cat).length;
      if (!count) continue;
      const item = legend.createSpan({cls: "air-agent-legenditem", text: label + " " + count});
      item.style.borderBottom = "2px solid " + colorForCategory(cat);
    }
    if (!source || !this.session) return;
    const conversation = this.session, epoch = this.sourceEpoch;
    const button = bubble.createEl("button", {cls: "air-followup", text: run.undone ? "重做本次标注" : "撤销本次标注"});
    button.onclick = async () => {
      if (button.disabled || this.sourceEpoch !== epoch || this.streaming) return;
      button.disabled = true;
      this.plugin.chatStore.retain(conversation.id);
      try {
        if (run.undone) {
          const blocks = await this.ensureBlocks(source);
          if (this.sourceEpoch !== epoch) return;
          const references = resolveEvidence(run.evidence, blocks, source.pdfDigest);
          const verify = verifyMarkdownBatch(run.evidence);
          const items: ApplyItem[] = run.applied.map(a => {
            const block = references.get(a.blockId);
            if (!block) throw new Error("原文已变化，无法确认标注位置。");
            return {block, category: a.category, comment: a.comment, color: a.color,
              verifyBlock: current => verify(current, a.blockId)};
          });
          const applied = await this.applyAnnotations(source, items);
          if (!applied.length) throw new Error("没有新增标注，原文可能已标注或发生变化。");
          // Preserve the original evidence ID even when a paragraph moved.
          const originals = new Map<number, number[]>();
          items.forEach((it, i) => {
            const list = originals.get(it.block.id) ?? [];
            list.push(run.applied[i].blockId);
            originals.set(it.block.id, list);
          });
          run.applied = applied.map(a => {
            const list = originals.get(a.blockId);
            return {...a, blockId: list?.shift() ?? a.blockId};
          });
          run.undone = false;
        } else {
          const ids = run.applied.map(a => a.uid);
          if (source.kind === "pdf") await this.plugin.pdfAnnotator.remove({file: source.file, digest: ""}, ids);
          else await this.removeAnnotations(source, ids);
          run.undone = true;
        }
        if (run.status === "running") run.status = "interrupted";
        message.content = annotationSummary(run);
        if (!this.closed && this.sourceEpoch === epoch) {
          button.setText(run.undone ? "重做本次标注" : "撤销本次标注");
          bubble.querySelector<HTMLElement>(".air-agent-sum")?.setText(message.content);
        }
        const history = this.plugin.chatStore.get(conversation.id);
        if (history?.includes(message)) await this.persistHistory(conversation, history);
      } catch (e) { new Notice(String(e.message || e)); }
      finally { this.plugin.chatStore.release(conversation.id); button.disabled = false; }
    };
  }

  // Single, bulk and automatic apply share the same targets and undo receipts.
  private bindAnnotationActions(source: SourceDoc, evidence: CitationEvidence | undefined,
    suggestions: Map<number, AnnotationSuggestion>, buttons: Map<number, HTMLButtonElement>,
    row: HTMLElement | null, navigate: (block: Block) => void, references: ReadonlyMap<number, Block>) {
    const pending = new Set(buttons.keys());
    const bulk = row?.createEl("button", {cls: "air-action"});
    let busy = false;
    const refresh = () => {
      if (bulk) {
        bulk.disabled = busy || !pending.size;
        bulk.setText(pending.size ? "应用全部标注 (" + pending.size + ")" : "没有待应用标注");
        bulk.hidden = !pending.size;
      }
      for (const button of buttons.values()) button.disabled = busy;
    };

    const apply = async (ids: number[]) => {
      if (busy || this.source !== source || !ids.length) return 0;
      busy = true;
      refresh();
      try {
        const verified = resolveEvidence(evidence, await this.ensureBlocks(source), source.pdfDigest);
        if (this.source !== source) throw new Error("原文已切换");
        const verify = verifyMarkdownBatch(evidence);
        const items = ids.map(id => {
          const block = verified.get(id);
          if (!block || !buttons.has(id)) throw new Error("无法核对 B" + id + " 的原文，未应用标注。");
          const {category, comments} = suggestions.get(id)!;
          return {block, category, comment: comments.join("\n\n"), verifyBlock: (current: Block[]) => verify(current, id)};
        });
        const applied = await this.applyAnnotations(source, items);
        const receipts = new Map(applied.map(r => [r.blockId, r.uid]));
        for (const id of ids) {
          const button = buttons.get(id)!;
          const block = verified.get(id)!;
          const uid = receipts.get(block.id);
          const label = button.textContent;
          const applyClick = button.onclick;
          pending.delete(id);
          button.addClass("air-apply-done");
          button.setText((uid ? "已标注 " : "未新增 ") + locLabel(block) + " · 跳转");
          button.onclick = () => {
            if (this.source !== source) return;
            if (uid && source.kind === "md") void this.navigateTo(block, uid);
            else navigate(references.get(id)!);
          };
          if (!uid) continue;
          const undo = button.ownerDocument.createElement("button");
          undo.type = "button";
          undo.className = "air-apply-del";
          undo.textContent = "撤销";
          undo.setAttribute("aria-label", "撤销 " + locLabel(block) + " 的标注 · " + block.text.slice(0, 80));
          button.after(undo);
          undo.onclick = async () => {
            if (busy || this.source !== source) return;
            busy = true;
            refresh();
            undo.disabled = true;
            try {
              await this.removeAnnotations(source, [uid]);
              pending.add(id);
              button.removeClass("air-apply-done");
              button.setText(label);
              button.onclick = applyClick;
              if (undo.ownerDocument.activeElement === undo) { button.disabled = false; button.focus(); }
              undo.remove();
            } catch (e) { new Notice(String(e.message || e)); }
            finally { busy = false; undo.disabled = false; refresh(); }
          };
        }
        return applied.length;
      } finally { busy = false; refresh(); }
    };
    for (const [id, button] of buttons) {
      button.onclick = () => apply([id]).catch(e => new Notice(String(e.message || e)));
    }
    const applyPending = () => apply([...pending]);
    if (bulk) bulk.onclick = () => applyPending().catch(e => bulk.setText("失败：" + e.message));
    refresh();
    return applyPending;
  }

  // ------------------------------------------------- navigation & previews
  private async revealSourceFile(source: SourceDoc) {
    const { workspace } = this.app;
    if (source.kind === "tex") {
      const studioLeaf = workspace.getLeavesOfType(LATEX_STUDIO_VIEW_TYPE).find(leaf => {
        const f = (leaf.view as any).getActiveVaultFile?.() ?? (leaf.view as any).file;
        return f === source.file || f?.path === source.file.path;
      });
      if (studioLeaf) {
        await workspace.revealLeaf(studioLeaf);
        return studioLeaf;
      }
    }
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

  async navigateTo(block: Block, annotationId?: string, verifyBlock?: ApplyItem["verifyBlock"]) {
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
    if (leaf.view?.getViewType?.() === LATEX_STUDIO_VIEW_TYPE) {
      const line = (block.line != null ? block.line : Math.max(0, (Number(block.pageLabel) || 1) - 1)) + 1;
      (leaf.view as any).jumpToLine?.(line, "search");
      return;
    }
    const view = leaf.view as MarkdownView;
    const editor = view && view.editor;
    if (editor && block.startOffset != null) {
      try {
        const text = editor.getValue();
        const parse = source.kind === "tex" ? parseLatexBlocks : parseMarkdownBlocks;
        const target = verifyBlock ? verifyBlock(parse(text)) : block;
        const range = annotationId && source.kind === "md" ? annotationTextRange(text, annotationId) :
          target?.startOffset != null && target.endOffset != null ? [target.startOffset, target.endOffset] : undefined;
        if (!range) { new Notice("原文中无法唯一定位这处引用"); return; }
        const from = editor.offsetToPos(range[0]);
        const to = editor.offsetToPos(Math.min(range[1], text.length));
        editor.setSelection(from, to);
        editor.scrollIntoView({ from, to }, true);

      } catch (e) {}
    }
  }
  private showPreview(text: string, ev: MouseEvent) {
    const p = this.previewEl;
    p.setText(text);
    p.style.display = "block";
    const target = (ev.currentTarget as HTMLElement).getBoundingClientRect();
    const panel = this.contentEl.getBoundingClientRect();
    const left = Math.max(4, Math.min(target.left - panel.left, panel.width - p.offsetWidth - 4));
    const below = target.bottom - panel.top + 4;
    p.style.left = left + "px";
    p.style.top = (below + p.offsetHeight <= panel.height ? below : Math.max(4, target.top - panel.top - p.offsetHeight - 4)) + "px";
  }

  // --------------------------------------------------------- figure vision
  private async figureDataURI(block: Block, source = this.source, signal?: AbortSignal): Promise<string> {
    if (!source) throw new Error("无文档");
    if ((source.kind !== "md" && source.kind !== "tex") || !block.src) throw new Error("该块不是可识读的图片。");
    const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
    let src = block.src;
    if (/^https?:\/\//i.test(src)) {
      await assertSafePublicUrl(src);
      if (this.plugin.llm.fmt() !== "anthropic") return src;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let onAbort: (() => void) | undefined;
      try {
        const req = requestUrl({ url: src, method: "GET", throw: false });
        const guards: Promise<never>[] = [new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("图片下载超时")), 15000); })];
        if (signal) guards.push(new Promise((_, rej) => { onAbort = () => rej(new Error("已停止")); signal.addEventListener("abort", onAbort, { once: true }); }));
        const response = await Promise.race([req, ...guards]);
        if (response.status < 200 || response.status >= 300) throw new Error("图片下载失败：HTTP " + response.status);
        const contentType = (response.headers["content-type"] || "image/png").split(";", 1)[0].toLowerCase();
        if (!contentType.startsWith("image/")) throw new Error("链接没有返回图片。");
        if (response.arrayBuffer.byteLength > MAX_IMAGE_BYTES) throw new Error("图片超过 10 MB 限制。");
        return "data:" + contentType + ";base64," + arrayBufferToBase64(response.arrayBuffer);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
        if (signal && onAbort) signal.removeEventListener("abort", onAbort);
      }
    }
    const dest = this.app.metadataCache.getFirstLinkpathDest(src, source.path);
    if (!dest) throw new Error("找不到图片：" + src);
    const buf = await this.app.vault.readBinary(dest);
    if (buf.byteLength > MAX_IMAGE_BYTES) throw new Error("图片超过 10 MB 限制。");
    const b64 = arrayBufferToBase64(buf);
    const ext = (dest.extension || "png").toLowerCase();
    const mime = ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "gif" ? "image/gif" : ext === "webp" ? "image/webp" : "image/png";
    return "data:" + mime + ";base64," + b64;
  }
  private async figureDigest(maxFigs: number, source: SourceDoc, stopped: () => boolean, signal?: AbortSignal): Promise<string> {
    const blocks = source.blocks || [];
    const figs = blocks.filter((b) => (b.type === "image") && b.src).slice(0, maxFigs);
    if (!figs.length) return "";
    const out: string[] = [];
    for (const b of figs) {
      try {
        if (stopped()) break;
        const uri = await this.figureDataURI(b, source, signal);
        if (stopped()) break;
        const vm = this.plugin.llm.buildVisionMessages(this.plugin.llm.fmt(), this.lang(), "一句话说明这张图展示了什么、关键结论。", uri);
        const ans = await this.plugin.llm.callLLM(vm, signal);
        out.push("[B" + b.id + " " + locLabel(b) + "] 图：" + (ans || "").trim().replace(/\s+/g, " "));
      } catch (e) {}
    }
    return out.length ? "【图表视觉摘要】\n" + out.join("\n") + "\n\n" : "";
  }
  private async explainFigure(block: Block) {
    if (this.streaming || this.restoring || this.historyFailed || !this.requireKey()) return;
    const source = this.source, item = this.session;
    if (!source || !item) return;
    if (block.type === "table" || block.type === "math") {
      await this.send(`请用 view_figure 读取 [B${block.id}]（${locLabel(block)}）的${figKind(block.type)}原文，结合上下文解释其含义和结论。`);
      return;
    }
    const epoch = this.sourceEpoch;
    const current = () => !this.closed && this.sourceEpoch === epoch && this.session === item;
    const controller = this.controller = new AbortController();
    this.interruptTurn = () => controller.abort();
    this.streaming = true; this.cancel = false; this.updateSendButton();
    this.plugin.chatStore.retain(item.id);
    this.appendUser("看图解释 " + locLabel(block));
    const { msg, bubble } = this.appendAssistant();
    bubble.setText("正在识图…");
    try {
      const uri = await this.figureDataURI(block, source, controller.signal);
      if (!current() || this.cancel) throw new Error("已停止");
      const idx = (source.blocks || []).findIndex((b) => b.id === block.id);
      const around = (source.blocks || []).slice(Math.max(0, idx - 2), idx + 3).map((b) => b.text.slice(0, 1200)).join("\n");
      const vm = this.plugin.llm.buildVisionMessages(this.plugin.llm.fmt(), this.lang(), "请结合语境解读这张" + figKind(block.type) + "：展示了什么、关键结论。附近文字：\n" + around, uri);
      const ans = await this.plugin.llm.callLLM(vm, controller.signal);
      if (!current()) return;
      if (this.cancel) throw new Error("已停止");
      const evidence = captureEvidence(ans, source.blocks ?? undefined, source.pdfDigest);
      const answer: ChatMessage = { role: "assistant", content: ans, ...(evidence ? { evidence } : {}) };
      bubble.empty(); await this.renderInto(bubble, ans, source, answer);
      if (!current()) return;
      this.addActions(msg, ans, null, source, answer);
      const hist = this.plugin.chatStore.get(item.id) || [];
      hist.push({ role: "user", content: "看图解释 " + locLabel(block) }, answer);
      this.plugin.chatStore.set(item.id, hist);
      await this.persistHistory(item, hist);
    } catch (e: any) { if (current()) bubble.setText(this.cancel ? "已停止。" : "看图失败：" + (e.message || e)); }
    finally {
      this.plugin.chatStore.release(item.id);
      if (current()) { this.interruptTurn = undefined; this.controller = undefined; this.streaming = false; this.setStatus(""); this.updateSendButton(); }
    }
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
    const doc = menu.ownerDocument;
    const onDoc = (ev: MouseEvent) => { if (this.modelMenu && !this.modelMenu.contains(ev.target as Node) && ev.target !== this.modelPillEl) this.closeModelMenu(); };
    (this.modelMenu as any)._onDoc = onDoc;
    (this.modelMenu as any)._doc = doc;
    doc.addEventListener("click", onDoc);
    menu.querySelector("button")?.focus();
  }
  private closeModelMenu() { if (this.modelMenu) { const od = (this.modelMenu as any)._onDoc; const doc: Document = (this.modelMenu as any)._doc || this.modelMenu.ownerDocument; if (od) doc.removeEventListener("click", od); this.modelMenu.remove(); this.modelMenu = null; this.modelPillEl.setAttr("aria-expanded", "false"); } }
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
    modal.modalEl.classList.add("air-dialog");
    modal.titleEl.setText("清空当前对话？");
    modal.contentEl.createEl("p", {text: source.file.name});
    const actions = modal.contentEl.createDiv("modal-button-container");
    actions.createEl("button", {text: "取消"}).onclick = () => modal.close();
    actions.createEl("button", {cls: "mod-warning", text: "清空对话"}).onclick = () => {
      modal.close();
      if (this.streaming || this.source !== source) return;
      const empty: ChatMessage[] = [];
      this.plugin.chatStore.set(this.session!.id, empty);
      this.plugin.histSummary.delete(this.session!.id);
      void this.saveHistory(empty);
      this.emptyChat();
      this.setStatus("已清空对话。");
      this.inputEl.focus();
    };
    modal.open();
  }
  private persistHistory(item: Conversation, history: ChatMessage[], mode: "activity" | "checkpoint" = "activity") {
    return this.plugin.chatStore.persist(item.id, history, () => this.plugin.conversations.save(item, history, mode));
  }

  private async saveHistory(hist: ChatMessage[], item = this.session!, mode: "activity" | "checkpoint" = "activity") {
    try {
      await this.persistHistory(item, hist, mode);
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
  private async compactHistory(id: string, hist: ChatMessage[], signal?: AbortSignal) {
    const KEEP = 12, TRIGGER = 20;
    const conversation = this.plugin.chatStore.get(id);
    const previous = this.plugin.histSummary.get(id);
    const end = hist.length - KEEP;
    if (hist.length < TRIGGER || (previous && end - previous.count < TRIGGER - KEEP)) return previous?.text;
    const older = hist.slice(previous?.count ?? 0, end);
    const convo = older.map(m => (m.role === "user" ? "用户：" : "助手：") + m.content).join("\n");
    try {
      const summary = await this.plugin.llm.callLLM([
        {role: "system", content: "把以下对话压缩成要点笔记。保留结论、问题和偏好，省略依赖旧版原文的块编号。"},
        {role: "user", content: [previous?.text, convo].filter(Boolean).join("\n\n")},
      ], signal);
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

const MAX_SEND_HISTORY_CHARS = 180000;
function trimOldToolOutputs(messages: ChatMessage[]) {
  let total = messages.reduce((sum, m) => sum + JSON.stringify(m).length, 0);
  if (total <= MAX_SEND_HISTORY_CHARS) return;
  const keepTail = Math.max(2, messages.length - 6);
  for (let i = 2; i < keepTail && total > MAX_SEND_HISTORY_CHARS; i++) {
    const m: any = messages[i];
    if (m.role === "tool" && typeof m.content === "string" && m.content.length > 400) {
      total -= m.content.length - 40;
      m.content = JSON.stringify({ compacted: true });
    } else if (m.type === "function_call_output" && typeof m.output === "string" && m.output.length > 400) {
      total -= m.output.length - 40;
      m.output = JSON.stringify({ compacted: true });
    } else if (m.role === "user" && Array.isArray(m.content)) {
      for (const part of m.content) {
        if (part.type === "tool_result" && typeof part.content === "string" && part.content.length > 400) {
          total -= part.content.length - 40;
          part.content = JSON.stringify({ compacted: true });
        }
      }
    }
  }
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  let binary = ""; const bytes = new Uint8Array(buf);
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunk)) as any);
  return btoa(binary);
}
