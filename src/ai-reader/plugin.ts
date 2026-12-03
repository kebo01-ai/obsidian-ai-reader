import { App, Plugin, TFile, WorkspaceLeaf } from "obsidian";
import { AIReaderSettings, DEFAULT_SETTINGS, ChatMessage } from "../types";
import { LLM } from "../llm";
import { Annotator } from "../annotate";
import { PdfAnnotator } from "../pdf-annotate";
import { MarkdownBlocks } from "./markdown-blocks";
import { Persist } from "../persist";
import { AIReaderView, VIEW_TYPE } from "../view";
import { AIReaderSettingTab } from "../settings";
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
  pdfAnnotator!: PdfAnnotator;
  persist!: Persist;

  // in-memory stores keyed by file path (ported from the AIReader object fields)
  chatStore: Map<string, ChatMessage[]> = new Map();
  markdownBlocks!: MarkdownBlocks;
  private disposed = false;
  histSummary = new Map<string, {count: number; text: string}>();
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
    this.pdfAnnotator = new PdfAnnotator(this.app.vault);
    this.persist = new Persist(this.app, "ai-reader", "obsidian-ai-reader");

    this.markdownBlocks = new MarkdownBlocks(this.app.vault, this.persist);
    this.host.registerView(VIEW_TYPE, (leaf: WorkspaceLeaf) => new AIReaderView(leaf, this));
    this.host.registerEvent(this.app.vault.on("modify", file => {
      if (file instanceof TFile && file.extension === "md") this.markdownBlocks.invalidate(file);
    }));
    this.host.addRibbonIcon("bot", "AI Reader", () => this.activateView());
    this.host.addSettingTab(new AIReaderSettingTab(this.app, this));

    this.host.addCommand({ id: "open-panel", name: "打开 AI Reader 面板", callback: () => this.activateView() });
    this.host.addCommand({ id: "summarize", name: "总结当前文档", callback: async () => { const v = await this.activateView(); v?.send("请分【研究问题 / 方法 / 主要发现 / 结论与意义 / 局限】五部分，结构化总结这篇文档。", { broad: true }); } });
    this.host.addCommand({ id: "agent-annotate", name: "通读并标注全文", callback: async () => { const v = await this.activateView(); v?.agentAnnotate(); } });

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
    this.drafts.clear();
  }

  async activateView(file?: TFile): Promise<AIReaderView | null> {
    if (this.disposed) return null;
    const { workspace } = this.app;
    const preferred = file ?? workspace.getActiveFile();
    let leaf: WorkspaceLeaf | null = null;
    const existing = workspace.getLeavesOfType(VIEW_TYPE);
    if (existing.length) leaf = existing[0];
    else { leaf = workspace.getRightLeaf(false); await leaf?.setViewState({ type: VIEW_TYPE, active: true }); }
    if (leaf) await workspace.revealLeaf(leaf);
    const view = leaf?.view;
    if (this.disposed || !(view instanceof AIReaderView)) return null;
    await view.refresh(preferred);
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
