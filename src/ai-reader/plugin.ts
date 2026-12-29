import { ChatHistoryCache } from "./chat-history-cache";
import { ConversationPicker } from "./conversation-picker";
import { App, type FileView, Notice, Plugin, TFile, TFolder, WorkspaceLeaf } from "obsidian";
import { AIReaderSettings, DEFAULT_SETTINGS } from "../types";
import { LLM } from "../llm";
import { Annotator } from "../annotate";
import type { PdfAnnotator } from "../pdf-annotate";
import { MarkdownBlocks } from "./markdown-blocks";
import { Conversation, Conversations } from "./conversations";
import { Persist } from "../persist";
import { AIReaderView, VIEW_TYPE } from "../view";

import { registerCalloutStyles } from "./callout-styles";
import { registerCallouts } from "./callouts";
import { registerMarkdownTables } from "./markdown-tables";
import { registerReadingNavigation } from "./reading-navigation";
import { registerImageMenu } from "./image-menu";
import { registerEditorTools } from "./editor-tools";
import { registerSelectionUI } from "../popup";

import { registerEmojiPicker } from "./emoji-picker";
import { registerCardLinks } from "./card-links";
import type { EditorPreferences } from "./editor-preferences";

export interface AIReaderHost extends Plugin {
  openReaderSettings(): void;
  openMcpSettings(): void;
  loadEditorPreferences(): Promise<EditorPreferences>;
  saveEditorPreferences(prefs: EditorPreferences): Promise<void>;
  loadAIReaderData: () => Promise<Partial<AIReaderSettings>>;
  saveAIReaderData: (settings: AIReaderSettings) => Promise<void>;
}

/** AI Reader feature hosted by the unified ai-reader plugin. */
export default class AIReaderPlugin {
  readonly app: App;
  readonly manifest: Plugin["manifest"];
  settings!: AIReaderSettings;
  editorPreferences!: EditorPreferences;
  llm!: LLM;
  annotator!: Annotator;
  private pdfAnnotations?: PdfAnnotator;
  get pdfAnnotator(): PdfAnnotator {
    if (!this.pdfAnnotations) {
      const {PdfAnnotator}: typeof import("../pdf-annotate") = require("../pdf-annotate");
      this.pdfAnnotations = new PdfAnnotator(this.app.vault);
    }
    return this.pdfAnnotations;
  }
  persist!: Persist;

  conversations!: Conversations;
  // Transient view state is isolated by conversation ID.
  readonly chatStore = new ChatHistoryCache(id => this.histSummary.delete(id));
  markdownBlocks!: MarkdownBlocks;
  private disposed = false;
  histSummary = new Map<string, {count: number; text: string}>();
  unsentConversations = new WeakMap<TFile, Conversation>();
  drafts = new Map<string, {text: string; quote: string}>();
  deepRead = false;

  constructor(readonly host: AIReaderHost) {
    this.app = host.app;
    this.manifest = host.manifest;
  }

  async onload() {
    await this.loadSettings();
    if (this.disposed) return;
    this.editorPreferences = await this.host.loadEditorPreferences();
    if (this.disposed) return;
    this.llm = new LLM(() => this.settings);
    this.annotator = new Annotator(this.app);
    this.persist = new Persist(this.app, "ai-reader", "obsidian-ai-reader");

    this.conversations = new Conversations(this.app, this.manifest.id);
    this.host.registerEvent(this.app.vault.on("rename", (file, old) => {
      void this.conversations.rename(old, file.path, file instanceof TFolder).catch(e => new Notice("更新对话来源失败：" + e.message));
    }));
    this.markdownBlocks = new MarkdownBlocks(this.app.vault, this.persist);
    this.host.registerView(VIEW_TYPE, (leaf: WorkspaceLeaf) => new AIReaderView(leaf, this));
    this.host.registerEvent(this.app.vault.on("modify", file => {
      if (file instanceof TFile && ["md", "tex"].includes(file.extension.toLowerCase())) this.markdownBlocks.invalidate(file);
    }));
    const activeDocumentFile = (): TFile | null => {
      const active = this.app.workspace.getActiveFile();
      if (active) return active;
      const leaf = this.app.workspace.activeLeaf;
      if (leaf?.view?.getViewType() === "ai-reader-latex-studio") {
        const f = (leaf.view as any).getActiveVaultFile?.() ?? (leaf.view as any).file;
        if (f && typeof f.path === "string" && typeof f.extension === "string") return f as TFile;
      }
      return null;
    };
    const openPanel = () => {
      const file = activeDocumentFile();
      const ext = file?.extension.toLowerCase();
      return this.activateView(ext === "pdf" || ext === "tex" ? file! : undefined);
    };
    this.host.addRibbonIcon("bot", "AI 对话", openPanel);

    this.host.addCommand({ id: "open-panel", name: "打开 AI 对话面板", callback: openPanel });
    const documentCommand = (id: string, name: string, run?: (view: AIReaderView) => void) => {
      this.host.addCommand({id, name, checkCallback: checking => {
        const file = activeDocumentFile();
        if (!file || !["md", "pdf", "tex"].includes(file.extension.toLowerCase())) return false;
        if (!checking) void this.activateView(file).then(view => {
          if (view?.activePath() === file.path) run?.(view);
        });
        return true;
      }});
    };
    documentCommand("ask-document", "问这篇文档");
    documentCommand("summarize", "总结当前文档", view => view.send("请分【研究问题 / 方法 / 主要发现 / 结论与意义 / 局限】五部分，结构化总结这篇文档。", {broad: true}));
    documentCommand("agent-annotate", "阅读并标注文档", view => view.agentAnnotate());
    this.host.registerEvent(this.app.workspace.on("file-menu", (menu, file) => {
      if (file instanceof TFile && ["md", "pdf", "tex"].includes(file.extension.toLowerCase())) {
        menu.addItem(i => i.setTitle("问这篇文档").setIcon("bot").onClick(() => this.activateView(file)));
      }
    }));

    const addPdfAction = (leaf: WorkspaceLeaf | null) => {
      const view = leaf?.view as FileView;
      if (view?.getViewType() !== "pdf" || !view.file || typeof view.addAction !== "function" ||
          view.containerEl.querySelector(".air-ask-pdf")) return;
      const button = view.addAction("message-square", "问这份 PDF", () => this.activateView(view.file));
      button.addClass("air-ask-pdf");
    };
    const workspace = this.app.workspace;
    this.host.registerEvent(workspace.on("active-leaf-change", addPdfAction));
    this.host.registerEvent(workspace.on("file-open", () => addPdfAction(workspace.activeLeaf)));
    workspace.onLayoutReady(() => {
      if (!this.disposed) workspace.getLeavesOfType("pdf").forEach(addPdfAction);
    });
    this.host.register(() => workspace.getLeavesOfType("pdf").forEach(leaf => leaf.view.containerEl.querySelector(".air-ask-pdf")?.remove()));

    registerEditorTools(this.host);
    registerCallouts(this.host, this.editorPreferences);
    registerCalloutStyles(this.host, this.editorPreferences, () => this.saveEditorPreferences());
    registerImageMenu(this.host);
    registerMarkdownTables(this.host);
    registerReadingNavigation(this.host);
    registerEmojiPicker(this.host, this.editorPreferences);
    // Obsidian permits only one processor for a code-block language.
    if (!(this.app as any).plugins?.enabledPlugins?.has("auto-card-link")) {
      registerCardLinks(this.host, this.editorPreferences);
    }
    registerSelectionUI(this);
  }

  onunload() {
    this.disposed = true;
    this.markdownBlocks?.dispose();
    this.histSummary.clear();
    this.drafts.clear();
  }

  async openHistory() {
    const store = this.conversations;
    await store.ready();
    new ConversationPicker(this.app, store.recent(), undefined, store.lastId,
      item => { void this.openStoredConversation(item.id); }).open();
  }

  async openStoredConversation(id: string) {
    try {
      const store = this.conversations;
      await store.ready();
      const item = store.items.get(id);
      if (!item) { new Notice("找不到这段对话，请从对话历史重新选择。"); return; }
      await (await this.activateView())?.showSession(item);
    } catch { new Notice("无法打开这段对话"); }
  }

  async activateView(file?: TFile): Promise<AIReaderView | null> {
    if (this.disposed) return null;
    const { workspace } = this.app;
    const activeLeafView = workspace.activeLeaf?.view;
    const studioFile = activeLeafView?.getViewType() === "ai-reader-latex-studio"
      ? ((activeLeafView as any).getActiveVaultFile?.() ?? (activeLeafView as any).file ?? null)
      : null;
    const preferred = workspace.getActiveFile() ?? studioFile;
    let leaf: WorkspaceLeaf | null = null;
    const existing = workspace.getLeavesOfType(VIEW_TYPE);
    if (existing.length) leaf = existing[0];
    else { leaf = workspace.getRightLeaf(false); await leaf?.setViewState({ type: VIEW_TYPE, active: true }); }
    if (leaf) await workspace.revealLeaf(leaf);
    const view = leaf?.view;
    if (this.disposed || !(view instanceof AIReaderView)) return null;
    if (file) await view.askDocument(file);
    else await view.refresh(preferred);
    return this.disposed ? null : view;
  }

  async loadSettings() {
    const saved = await this.host.loadAIReaderData();
    this.settings = Object.assign({}, DEFAULT_SETTINGS, saved || {});
  }
  saveEditorPreferences() { return this.host.saveEditorPreferences(this.editorPreferences); }
  async saveSettings() {
    await this.host.saveAIReaderData(this.settings);
  }
}
