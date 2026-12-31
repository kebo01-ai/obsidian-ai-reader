import { readFile } from "fs/promises";
import { extname, join } from "path";
import { FileView, Notice, TFile, WorkspaceLeaf, setIcon } from "obsidian";
import { EditorState, Compartment } from "@codemirror/state";
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter } from "@codemirror/view";
import { ui } from "../ui-language";
import type { VaultMcp } from "../mcp/service";
import { ApplyTemplateModal, DiffPreviewModal, LatexMcpModal, NewLatexProjectModal } from "./modals";
import { isAutoSnapshot, type HistoryFilter } from "./history";
import { LatexPdfViewer } from "./pdf-viewer";
import {
  LATEX_SNIPPETS,
  countLatexWords,
  flashDiagnosticLine,
  insertLatexSnippet,
  latexHighlightExtension,
  type FlashSeverity,
} from "./latex-lang";
import { LatexProjectManager, parseLatexOutline } from "./projects";
import type {
  CompileDiagnostic,
  CompileResult,
  GitSnapshot,
  LatexEngine,
  LatexFileEntry,
  LatexProject,
  LatexSettings,
} from "./types";

export const LATEX_STUDIO_VIEW_TYPE = "ai-reader-latex-studio";

export interface LatexStudioHost {
  latexManager: LatexProjectManager;
  vaultMcp: VaultMcp;
  getLatexSettings(): LatexSettings;
  saveLatexSettings(next: LatexSettings): Promise<void>;
  openMcpSettings(): void;
  openLatexSettings(): void;
  askAi(file: TFile, prompt?: string, opts?: { broad?: boolean }): Promise<void>;
}

type SidebarTab = "files" | "outline" | "search" | "history";

export class LatexStudioView extends FileView {
  private projects: LatexProject[] = [];
  private activeProject?: LatexProject;
  private activeFileRel?: string;
  private files: LatexFileEntry[] = [];
  private snapshots: GitSnapshot[] = [];
  private sidebarTab: SidebarTab = "files";
  private compiling = false;
  private autoCompile = false;
  private lastCompile?: CompileResult;
  private showLogs = false;
  private showRawLog = false;
  private dirty = false;
  private ignoreEditorChange = false;
  private saveTimer?: ReturnType<typeof setTimeout>;
  private compileTimer?: ReturnType<typeof setTimeout>;
  private wordCountTimer?: ReturnType<typeof setTimeout>;
  private searchTimer?: ReturnType<typeof setTimeout>;
  private pdfViewer?: LatexPdfViewer;
  private pdfPage = 1;
  private historyFilter: HistoryFilter = "all";

  // Workspace layout state
  private sidebarWidth = 248;
  private previewRatio = 0.48;
  private sidebarCollapsed = false;
  private previewCollapsed = false;
  private activeDragCleanup?: () => void;

  // File tree inline state
  private inlineCreateMode: "file" | "folder" | null = null;
  private renamingPath: string | null = null;

  // Project-wide search state
  private searchQuery = "";
  private searchMatches: Array<{ path: string; line: number; text: string }> = [];
  private searchTruncated = false;
  private searchLoading = false;
  private searchSeq = 0;

  // Editor status state
  private cachedWordCount = 0;

  private editorView?: EditorView;
  private readOnlyCompartment = new Compartment();
  private unsubLocks?: () => void;
  private unsubChanges?: () => void;

  // DOM refs
  private toolbarEl!: HTMLElement;
  private sidebarToggleBtnEl!: HTMLButtonElement;
  private previewToggleBtnEl!: HTMLButtonElement;
  private projectSelectEl!: HTMLSelectElement;
  private mainFileSelectEl!: HTMLSelectElement;
  private engineSelectEl!: HTMLSelectElement;
  private compileBtnEl!: HTMLButtonElement;
  private compileStatusEl!: HTMLElement;
  private autoCompileBtnEl!: HTMLButtonElement;
  private agentsBtnEl!: HTMLButtonElement;

  private workspaceEl!: HTMLElement;
  private sidebarEl!: HTMLElement;
  private splitterLeftEl!: HTMLElement;
  private splitterRightEl!: HTMLElement;
  private previewPaneEl!: HTMLElement;

  private sidebarBodyEl!: HTMLElement;
  private sidebarTabBtns = new Map<SidebarTab, HTMLButtonElement>();
  private editorHeaderEl!: HTMLElement;
  private quickInsertBarEl!: HTMLElement;
  private lockBannerEl!: HTMLElement;
  private editorHostEl!: HTMLElement;
  private editorStatusBarEl!: HTMLElement;
  private pdfHeaderEl!: HTMLElement;
  private pdfBodyEl!: HTMLElement;
  private logPanelEl!: HTMLElement;

  constructor(leaf: WorkspaceLeaf, private host: LatexStudioHost) {
    super(leaf);
    this.allowNoFile = true;
    this.autoCompile = host.getLatexSettings().autoCompile;
  }

  getViewType(): string {
    return LATEX_STUDIO_VIEW_TYPE;
  }

  getDisplayText(): string {
    if (this.activeProject) return `LeafRS · ${this.activeProject.name}`;
    return "LeafRS";
  }

  getActiveVaultFile(): TFile | null {
    if (this.activeProject && this.activeFileRel) {
      const vaultRel = this.activeProject.id === "." ? this.activeFileRel : `${this.activeProject.id}/${this.activeFileRel}`;
      const f = this.app.vault.getAbstractFileByPath(vaultRel);
      if (f instanceof TFile) return f;
    }
    return this.file ?? null;
  }

  getIcon(): string {
    return "file-code-2";
  }

  canAcceptExtension(extension: string): boolean {
    return ["tex", "bib", "sty", "cls"].includes(extension.toLowerCase());
  }

  async onOpen() {
    this.contentEl.empty();
    this.contentEl.addClass("air-latex-studio");
    this.buildShell();

    this.unsubLocks = this.host.latexManager.locks.watch(() => {
      this.renderLockBanner();
      if (this.sidebarTab === "files") void this.refreshFileList();
    });

    this.unsubChanges = this.host.latexManager.watchChanges((projectId, relPath) => {
      if (!this.activeProject || this.activeProject.id !== projectId) return;
      void this.refreshFileList();
      if (relPath && relPath === this.activeFileRel && !this.dirty) {
        void this.reloadOpenFileFromDisk();
      }
      if (relPath && relPath.toLowerCase().endsWith(".pdf")) {
        void this.loadPdfPreview(relPath);
      }
    });

    await this.refreshProjects();
    if (!this.activeProject && this.projects.length > 0) {
      await this.selectProject(this.projects[0].id);
    } else if (!this.activeProject) {
      this.renderEmptyState();
    }
  }

  async onLoadFile(file: TFile) {
    await super.onLoadFile(file);
    const match = await this.host.latexManager.findProjectForFile(file.path);
    await this.refreshProjects();
    if (match) {
      await this.selectProject(match.projectId, match.relPath);
    }
  }

  async onClose() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    if (this.compileTimer) clearTimeout(this.compileTimer);
    if (this.wordCountTimer) clearTimeout(this.wordCountTimer);
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.activeDragCleanup?.();
    this.activeDragCleanup = undefined;
    if (this.dirty) await this.saveCurrentFile(false);
    this.unsubLocks?.();
    this.unsubChanges?.();
    this.editorView?.destroy();
    this.editorView = undefined;
    this.pdfViewer?.destroy();
    this.pdfViewer = undefined;
  }

  private buildShell() {
    const root = this.contentEl;

    // 1. Top Toolbar
    this.toolbarEl = root.createDiv("air-latex-toolbar");
    const leftGroup = this.toolbarEl.createDiv("air-latex-toolbar-group");

    this.sidebarToggleBtnEl = leftGroup.createEl("button", {
      cls: "air-latex-icon-btn air-latex-pane-toggle is-active",
      attr: { title: ui("折叠/展开侧边栏", "Toggle sidebar"), "aria-label": ui("折叠/展开侧边栏", "Toggle sidebar") },
    });
    setIcon(this.sidebarToggleBtnEl, "panel-left");
    this.sidebarToggleBtnEl.onclick = () => {
      this.sidebarCollapsed = !this.sidebarCollapsed;
      this.applyLayoutVars();
    };

    this.projectSelectEl = leftGroup.createEl("select", { cls: "air-latex-select" });
    this.projectSelectEl.setAttr("aria-label", ui("选择 LaTeX 项目", "Select LaTeX project"));
    this.projectSelectEl.onchange = () => {
      if (this.projectSelectEl.value) void this.selectProject(this.projectSelectEl.value);
    };

    this.addToolBtn(leftGroup, "plus", ui("新建 / 导入", "New / Import"), () => {
      new NewLatexProjectModal(this.app, this.host.latexManager, proj => {
        void this.refreshProjects().then(() => this.selectProject(proj.id, proj.main_file));
      }).open();
    });

    this.addToolBtn(leftGroup, "layout-template", ui("套用模板", "Template"), () => {
      if (!this.activeProject) { new Notice(ui("请先打开一个 LaTeX 项目", "Open a LaTeX project first.")); return; }
      new ApplyTemplateModal(
        this.app,
        this.host.latexManager,
        this.activeProject,
        async proj => {
          await this.selectProject(proj.id);
          void this.runCompile();
        }
      ).open();
    });

    this.addToolBtn(leftGroup, "download", ui("导出 .zip", "Export .zip"), () => void this.exportCurrentZip());

    const centerGroup = this.toolbarEl.createDiv("air-latex-toolbar-group");
    this.mainFileSelectEl = centerGroup.createEl("select", { cls: "air-latex-select air-latex-select-sm" });
    this.mainFileSelectEl.setAttr("title", ui("主编译文件", "Main .tex target"));
    this.mainFileSelectEl.onchange = () => void this.onMainFileChanged();

    this.engineSelectEl = centerGroup.createEl("select", { cls: "air-latex-select air-latex-select-sm" });
    for (const eng of ["pdflatex", "xelatex", "lualatex", "tectonic"] as LatexEngine[]) {
      this.engineSelectEl.createEl("option", { value: eng, text: eng });
    }
    this.engineSelectEl.onchange = () => void this.onEngineChanged();

    this.compileBtnEl = centerGroup.createEl("button", { cls: "air-latex-btn is-primary" });
    setIcon(this.compileBtnEl.createSpan("air-latex-btn-icon"), "play");
    this.compileBtnEl.createSpan({ text: ui("编译", "Compile") });
    this.compileBtnEl.onclick = () => void this.runCompile();

    this.autoCompileBtnEl = centerGroup.createEl("button", {
      cls: "air-latex-btn" + (this.autoCompile ? " is-active" : ""),
      text: ui("自动编译", "Auto"),
    });
    this.autoCompileBtnEl.setAttr("title", ui("停止输入 0.7 秒后自动编译", "Auto-compile 0.7s after typing stops"));
    this.autoCompileBtnEl.onclick = () => {
      this.autoCompile = !this.autoCompile;
      this.autoCompileBtnEl.toggleClass("is-active", this.autoCompile);
    };

    this.compileStatusEl = centerGroup.createSpan("air-latex-status-pill");
    this.compileStatusEl.onclick = () => {
      this.showLogs = !this.showLogs;
      this.renderLogsPanel();
    };

    const rightGroup = this.toolbarEl.createDiv("air-latex-toolbar-group");
    this.addToolBtn(rightGroup, "arrow-right-to-line", ui("SyncTeX 跳转", "SyncTeX → PDF"), () => void this.triggerForwardSync());

    this.agentsBtnEl = this.addToolBtn(rightGroup, "bot", "AGENTS.md", () => void this.openOrInitAgentsMd());
    this.addToolBtn(rightGroup, "plug", "MCP", () => {
      if (!this.activeProject) { new Notice(ui("请先打开一个 LaTeX 项目", "Open a LaTeX project first.")); return; }
      new LatexMcpModal(
        this.app,
        this.host.vaultMcp,
        this.activeProject.id,
        this.host.getLatexSettings().defaultAuthor,
        () => this.host.openMcpSettings(),
        this.host.latexManager
      ).open();
    });
    this.addToolBtn(rightGroup, "settings", ui("设置", "Settings"), () => {
      this.host.openLatexSettings();
    });

    this.previewToggleBtnEl = rightGroup.createEl("button", {
      cls: "air-latex-icon-btn air-latex-pane-toggle is-active",
      attr: { title: ui("折叠/展开预览面板", "Toggle PDF preview"), "aria-label": ui("折叠/展开预览面板", "Toggle PDF preview") },
    });
    setIcon(this.previewToggleBtnEl, "panel-right");
    this.previewToggleBtnEl.onclick = () => {
      this.previewCollapsed = !this.previewCollapsed;
      this.applyLayoutVars();
    };

    // 2. Three-Pane Workspace (with draggable splitters)
    this.workspaceEl = root.createDiv("air-latex-workspace");

    // Left Sidebar
    this.sidebarEl = this.workspaceEl.createDiv("air-latex-sidebar");
    const tabBar = this.sidebarEl.createDiv("air-latex-tabs");
    const tabDefs: Array<{ id: SidebarTab; label: string; icon: string }> = [
      { id: "files", label: ui("文件", "Files"), icon: "folder-tree" },
      { id: "outline", label: ui("大纲", "Outline"), icon: "list-tree" },
      { id: "search", label: ui("搜索", "Search"), icon: "search" },
      { id: "history", label: ui("历史", "History"), icon: "history" },
    ];
    for (const t of tabDefs) {
      const btn = tabBar.createEl("button", { cls: "air-latex-tab" + (t.id === this.sidebarTab ? " is-active" : "") });
      setIcon(btn.createSpan("air-latex-tab-icon"), t.icon);
      btn.createSpan({ text: t.label });
      btn.onclick = () => this.switchSidebarTab(t.id);
      this.sidebarTabBtns.set(t.id, btn);
    }
    this.sidebarBodyEl = this.sidebarEl.createDiv("air-latex-sidebar-body");

    // Splitter 1: Sidebar <-> Editor
    this.splitterLeftEl = this.workspaceEl.createDiv({
      cls: "air-latex-splitter",
      attr: { title: ui("拖动调整侧边栏宽度（双击重置）", "Drag to resize sidebar (double-click to reset)") },
    });
    this.bindSplitter(this.splitterLeftEl, "sidebar");

    // Center Editor Pane
    const centerPane = this.workspaceEl.createDiv("air-latex-editor-pane");
    this.editorHeaderEl = centerPane.createDiv("air-latex-pane-header");
    this.quickInsertBarEl = centerPane.createDiv("air-latex-quick-bar");
    this.buildQuickInsertBar();
    this.lockBannerEl = centerPane.createDiv("air-latex-lock-banner is-hidden");
    this.editorHostEl = centerPane.createDiv("air-latex-editor-host");
    this.editorStatusBarEl = centerPane.createDiv("air-latex-status-bar");
    this.renderEditorStatusBar();

    // Splitter 2: Editor <-> Preview
    this.splitterRightEl = this.workspaceEl.createDiv({
      cls: "air-latex-splitter",
      attr: { title: ui("拖动调整预览区宽度（双击重置）", "Drag to resize preview pane (double-click to reset)") },
    });
    this.bindSplitter(this.splitterRightEl, "preview");

    // Right PDF + Logs Pane
    this.previewPaneEl = this.workspaceEl.createDiv("air-latex-preview-pane");
    this.pdfHeaderEl = this.previewPaneEl.createDiv("air-latex-pane-header");
    this.pdfBodyEl = this.previewPaneEl.createDiv("air-latex-pdf-body");
    this.logPanelEl = this.previewPaneEl.createDiv("air-latex-log-panel is-hidden");

    this.applyLayoutVars();
  }

  private applyLayoutVars() {
    if (!this.workspaceEl) return;
    this.workspaceEl.style.setProperty("--air-sidebar-w", `${Math.round(this.sidebarWidth)}px`);
    const previewFlex = Math.max(0.2, Math.min(0.75, this.previewRatio));
    const editorFlex = Math.max(0.25, 1 - previewFlex);
    this.workspaceEl.style.setProperty("--air-editor-flex", editorFlex.toFixed(4));
    this.workspaceEl.style.setProperty("--air-preview-flex", previewFlex.toFixed(4));

    this.sidebarEl.toggleClass("is-collapsed", this.sidebarCollapsed);
    this.splitterLeftEl.toggleClass("is-collapsed", this.sidebarCollapsed);
    this.previewPaneEl.toggleClass("is-collapsed", this.previewCollapsed);
    this.splitterRightEl.toggleClass("is-collapsed", this.previewCollapsed);

    this.sidebarToggleBtnEl?.toggleClass("is-active", !this.sidebarCollapsed);
    this.previewToggleBtnEl?.toggleClass("is-active", !this.previewCollapsed);
  }

  private bindSplitter(handle: HTMLElement, target: "sidebar" | "preview") {
    handle.ondblclick = () => {
      if (target === "sidebar") this.sidebarWidth = 248;
      else this.previewRatio = 0.48;
      this.applyLayoutVars();
    };

    handle.onmousedown = (ev: MouseEvent) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      this.activeDragCleanup?.();

      this.workspaceEl.addClass("is-resizing");
      handle.addClass("is-dragging");

      const onMove = (moveEv: MouseEvent) => {
        const wsRect = this.workspaceEl.getBoundingClientRect();
        if (target === "sidebar") {
          const maxW = Math.max(200, Math.min(480, wsRect.width - 360));
          this.sidebarWidth = Math.max(170, Math.min(maxW, moveEv.clientX - wsRect.left));
        } else {
          const sidebarUsed = this.sidebarCollapsed ? 0 : this.sidebarWidth + 5;
          const avail = Math.max(320, wsRect.width - sidebarUsed);
          const previewPx = wsRect.right - moveEv.clientX;
          this.previewRatio = Math.max(0.2, Math.min(0.75, previewPx / avail));
        }
        this.applyLayoutVars();
      };

      const cleanup = () => {
        this.workspaceEl.removeClass("is-resizing");
        handle.removeClass("is-dragging");
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", cleanup);
        this.activeDragCleanup = undefined;
      };

      this.activeDragCleanup = cleanup;
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", cleanup);
    };
  }

  private buildQuickInsertBar() {
    this.quickInsertBarEl.empty();
    for (const item of LATEX_SNIPPETS) {
      const btn = this.quickInsertBarEl.createEl("button", {
        cls: "air-latex-quick-btn",
        text: item.label,
        attr: { title: item.title },
      });
      if (item.id === "bold") btn.addClass("is-bold");
      if (item.id === "italic") btn.addClass("is-italic");
      if (item.id === "inline-math") btn.addClass("is-mono");
      // Keep editor focus & selection when clicking quick-insert buttons
      btn.onmousedown = e => e.preventDefault();
      btn.onclick = () => {
        if (!this.editorView) return;
        insertLatexSnippet(this.editorView, item.id);
      };
    }
  }

  private addToolBtn(parent: HTMLElement, icon: string, label: string, onClick: () => void): HTMLButtonElement {
    const btn = parent.createEl("button", { cls: "air-latex-btn" });
    setIcon(btn.createSpan("air-latex-btn-icon"), icon);
    btn.createSpan({ text: label });
    btn.onclick = onClick;
    return btn;
  }

  private switchSidebarTab(tab: SidebarTab) {
    this.sidebarTab = tab;
    for (const [id, btn] of this.sidebarTabBtns) {
      btn.toggleClass("is-active", id === tab);
    }
    if (tab === "files") this.renderFilesTab();
    else if (tab === "outline") this.renderOutlineTab();
    else if (tab === "search") this.renderSearchTab();
    else if (tab === "history") void this.refreshHistoryTab();
  }

  private async refreshProjects() {
    this.projects = await this.host.latexManager.listProjects();
    this.projectSelectEl.empty();
    if (!this.projects.length) {
      this.projectSelectEl.createEl("option", { value: "", text: ui("暂无 LaTeX 项目", "No LaTeX projects") });
      return;
    }
    for (const p of this.projects) {
      this.projectSelectEl.createEl("option", {
        value: p.id,
        text: p.id === "." ? p.name : p.id,
      });
    }
    if (this.activeProject) {
      this.projectSelectEl.value = this.activeProject.id;
    }
  }

  private renderEmptyState() {
    this.sidebarBodyEl.empty();
    this.editorHostEl.empty();
    this.pdfBodyEl.empty();
    const box = this.editorHostEl.createDiv("air-latex-empty");
    box.createEl("h3", { text: ui("欢迎使用 LaTeX Studio (LeafRS)", "Welcome to LaTeX Studio (LeafRS)") });
    box.createEl("p", {
      text: ui(
        "Vault 中尚未发现 .tex 文件。你可以从 NeurIPS / ICML / CVPR / IEEEtran / 中文 XeLaTeX 模板快速创建项目，或直接导入会议官网 .zip 包。",
        "No .tex files found in this vault yet. Create a project from a conference template or import a .zip package."
      ),
    });
    const btn = box.createEl("button", { cls: "air-latex-btn is-primary", text: ui("新建 / 导入 LaTeX 项目", "New / Import LaTeX Project") });
    btn.onclick = () => {
      new NewLatexProjectModal(this.app, this.host.latexManager, proj => {
        void this.refreshProjects().then(() => this.selectProject(proj.id, proj.main_file));
      }).open();
    };
  }

  async selectProject(projectId: string, preferredFile?: string) {
    if (this.dirty) await this.saveCurrentFile(false);
    await this.refreshProjects();
    const proj = this.projects.find(p => p.id === projectId);
    if (!proj) return;
    this.activeProject = proj;
    this.projectSelectEl.value = proj.id;
    this.engineSelectEl.value = proj.engine;
    this.lastCompile = undefined;
    this.inlineCreateMode = null;
    this.renamingPath = null;
    this.searchMatches = [];
    this.searchTruncated = false;
    this.updateCompileStatus();
    this.renderEditorStatusBar();

    await this.refreshFileList();

    // Populate main .tex dropdown
    this.mainFileSelectEl.empty();
    const texFiles = this.files.filter(f => !f.is_dir && f.path.toLowerCase().endsWith(".tex"));
    for (const tf of texFiles) {
      this.mainFileSelectEl.createEl("option", { value: tf.path, text: tf.path });
    }
    this.mainFileSelectEl.value = proj.main_file;

    this.agentsBtnEl.toggleClass("is-active", proj.has_agents_md);

    const target = preferredFile && this.files.some(f => !f.is_dir && f.path === preferredFile)
      ? preferredFile
      : proj.main_file;
    if (target) await this.openProjectFile(target);

    // Try loading existing compiled PDF if present
    const pdfRel = proj.pdf_file || (proj.main_file.slice(0, proj.main_file.length - extname(proj.main_file).length) + ".pdf");
    await this.loadPdfPreview(pdfRel);
    this.renderPdfHeader();
    if (this.sidebarTab === "search") {
      this.renderSearchTab();
      if (this.searchQuery.trim()) void this.runProjectSearch();
    }
    (this.leaf as any).updateHeader?.();
  }

  private async refreshFileList() {
    if (!this.activeProject) return;
    const res = await this.host.latexManager.listFiles(this.activeProject.id);
    this.files = res.files;
    this.activeProject.has_agents_md = Boolean(res.agents_md);
    this.agentsBtnEl.toggleClass("is-active", this.activeProject.has_agents_md);
    if (this.sidebarTab === "files") this.renderFilesTab();
  }

  private renderFilesTab() {
    const el = this.sidebarBodyEl;
    el.empty();
    if (!this.activeProject) return;

    const actions = el.createDiv("air-latex-file-actions");
    const addSmallBtn = (icon: string, title: string, onClick: () => void, active = false) => {
      const b = actions.createEl("button", { cls: "air-latex-icon-btn" + (active ? " is-active" : ""), attr: { title } });
      setIcon(b, icon);
      b.onclick = onClick;
    };
    addSmallBtn("file-plus", ui("新建文件", "New file"), () => this.startInlineCreate("file"), this.inlineCreateMode === "file");
    addSmallBtn("folder-plus", ui("新建文件夹", "New folder"), () => this.startInlineCreate("folder"), this.inlineCreateMode === "folder");
    addSmallBtn("upload", ui("上传图片/资源", "Upload asset"), () => this.triggerAssetUpload());
    addSmallBtn("refresh-cw", ui("刷新", "Refresh"), () => void this.refreshFileList());

    if (this.inlineCreateMode) {
      const mode = this.inlineCreateMode;
      const createRow = el.createDiv("air-latex-inline-input-row");
      setIcon(createRow.createSpan("air-latex-file-icon"), mode === "file" ? "file-plus" : "folder-plus");
      const input = createRow.createEl("input", {
        type: "text",
        cls: "air-latex-inline-input",
        attr: {
          placeholder: mode === "file"
            ? ui("sections/03_exp.tex", "sections/03_exp.tex")
            : ui("figures", "figures"),
        },
      });
      const confirmBtn = createRow.createEl("button", {
        cls: "air-latex-icon-btn is-confirm",
        attr: { title: ui("确认 (Enter)", "Confirm (Enter)") },
      });
      setIcon(confirmBtn, "check");
      const cancelBtn = createRow.createEl("button", {
        cls: "air-latex-icon-btn",
        attr: { title: ui("取消 (Esc)", "Cancel (Esc)") },
      });
      setIcon(cancelBtn, "x");

      const cancel = () => {
        this.inlineCreateMode = null;
        this.renderFilesTab();
      };
      const submit = async () => {
        const val = input.value.trim();
        if (!val) {
          cancel();
          return;
        }
        await this.commitInlineCreate(mode, val);
      };
      confirmBtn.onclick = () => void submit();
      cancelBtn.onclick = cancel;
      input.onkeydown = ev => {
        if (ev.key === "Enter") {
          ev.preventDefault();
          void submit();
        } else if (ev.key === "Escape") {
          ev.preventDefault();
          cancel();
        }
      };
      requestAnimationFrame(() => input.focus());
    }

    const list = el.createDiv("air-latex-file-list");
    const sorted = [...this.files].sort((a, b) => {
      if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
      return a.path.localeCompare(b.path);
    });

    for (const f of sorted) {
      const depth = f.path.split("/").length - 1;
      const isRenaming = !f.is_dir && this.renamingPath === f.path;
      const row = list.createDiv({
        cls:
          "air-latex-file-row" +
          (f.path === this.activeFileRel ? " is-active" : "") +
          (f.is_dir ? " is-dir" : "") +
          (isRenaming ? " is-renaming" : ""),
      });
      row.style.paddingLeft = `${10 + depth * 14}px`;

      const iconName = f.is_dir
        ? "folder"
        : f.name.endsWith(".tex") ? "file-code"
        : f.name.endsWith(".bib") ? "book-marked"
        : f.name.endsWith(".pdf") ? "file-text"
        : /\.(png|jpe?g|svg|webp)$/i.test(f.name) ? "image"
        : "file";
      setIcon(row.createSpan("air-latex-file-icon"), iconName);

      if (isRenaming) {
        const input = row.createEl("input", {
          type: "text",
          cls: "air-latex-inline-input",
          value: f.path,
        });
        input.onclick = ev => ev.stopPropagation();

        const okBtn = row.createEl("button", {
          cls: "air-latex-icon-btn is-confirm",
          attr: { title: ui("确认重命名", "Confirm rename") },
        });
        setIcon(okBtn, "check");
        const cancelBtn = row.createEl("button", {
          cls: "air-latex-icon-btn",
          attr: { title: ui("取消", "Cancel") },
        });
        setIcon(cancelBtn, "x");

        const cancelRename = () => {
          this.renamingPath = null;
          this.renderFilesTab();
        };
        const submitRename = async () => {
          const nextPath = input.value.trim();
          if (!nextPath || nextPath === f.path) {
            cancelRename();
            return;
          }
          await this.commitInlineRename(f.path, nextPath);
        };
        okBtn.onclick = ev => { ev.stopPropagation(); void submitRename(); };
        cancelBtn.onclick = ev => { ev.stopPropagation(); cancelRename(); };
        input.onkeydown = ev => {
          if (ev.key === "Enter") {
            ev.preventDefault();
            void submitRename();
          } else if (ev.key === "Escape") {
            ev.preventDefault();
            cancelRename();
          }
        };
        requestAnimationFrame(() => {
          input.focus();
          const lastSlash = f.path.lastIndexOf("/");
          const dotIdx = f.path.lastIndexOf(".");
          const selStart = lastSlash + 1;
          const selEnd = dotIdx > selStart ? dotIdx : f.path.length;
          input.setSelectionRange(selStart, selEnd);
        });
        continue;
      }

      row.createSpan({ cls: "air-latex-file-name", text: f.name, attr: { title: f.path } });

      if (f.lock) {
        const lockTag = row.createSpan({ cls: "air-latex-lock-chip", text: `🔒 ${f.lock.author}` });
        lockTag.setAttr("title", `${f.lock.author} (${f.lock.remaining_seconds}s)${f.lock.intent ? " · " + f.lock.intent : ""}`);
      }

      if (!f.is_dir) {
        row.onclick = () => void this.openProjectFile(f.path);
        const rowActions = row.createDiv("air-latex-row-actions");
        const ren = rowActions.createEl("button", {
          cls: "air-latex-row-action",
          attr: { title: ui("重命名", "Rename") },
        });
        setIcon(ren, "pencil");
        ren.onclick = ev => {
          ev.stopPropagation();
          this.inlineCreateMode = null;
          this.renamingPath = f.path;
          this.renderFilesTab();
        };

        const del = rowActions.createEl("button", {
          cls: "air-latex-row-action is-danger",
          attr: { title: ui("删除", "Delete") },
        });
        setIcon(del, "trash-2");
        del.onclick = ev => {
          ev.stopPropagation();
          void this.confirmDeleteFile(f.path);
        };
      }
    }
  }

  private renderSearchTab() {
    const el = this.sidebarBodyEl;
    el.empty();
    if (!this.activeProject) return;

    const bar = el.createDiv("air-latex-search-bar");
    setIcon(bar.createSpan("air-latex-search-icon"), "search");
    const input = bar.createEl("input", {
      type: "text",
      cls: "air-latex-search-input",
      value: this.searchQuery,
      attr: { placeholder: ui("搜索项目内文件（支持正则）…", "Search across project files...") },
    });
    const clearBtn = bar.createEl("button", {
      cls: "air-latex-icon-btn air-latex-search-clear" + (this.searchQuery ? "" : " is-hidden"),
      attr: { title: ui("清空", "Clear") },
    });
    setIcon(clearBtn, "x");

    const resultsEl = el.createDiv("air-latex-search-results");

    const scheduleSearch = () => {
      this.searchQuery = input.value;
      clearBtn.toggleClass("is-hidden", !this.searchQuery);
      if (this.searchTimer) clearTimeout(this.searchTimer);
      if (!this.searchQuery.trim()) {
        this.searchMatches = [];
        this.searchTruncated = false;
        this.searchLoading = false;
        this.renderSearchResultsInto(resultsEl);
        return;
      }
      this.searchLoading = true;
      this.renderSearchResultsInto(resultsEl);
      this.searchTimer = setTimeout(() => void this.runProjectSearch(resultsEl), 250);
    };

    input.oninput = scheduleSearch;
    input.onkeydown = ev => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        if (this.searchTimer) clearTimeout(this.searchTimer);
        void this.runProjectSearch(resultsEl);
      } else if (ev.key === "Escape") {
        input.value = "";
        scheduleSearch();
      }
    };
    clearBtn.onclick = () => {
      input.value = "";
      scheduleSearch();
      input.focus();
    };

    this.renderSearchResultsInto(resultsEl);
    requestAnimationFrame(() => input.focus());
  }

  private async runProjectSearch(targetContainer?: HTMLElement) {
    if (!this.activeProject) return;
    const query = this.searchQuery.trim();
    if (!query) {
      this.searchMatches = [];
      this.searchTruncated = false;
      this.searchLoading = false;
      if (targetContainer) this.renderSearchResultsInto(targetContainer);
      return;
    }

    const seq = ++this.searchSeq;
    this.searchLoading = true;
    try {
      const res = await this.host.latexManager.searchFiles(this.activeProject.id, query);
      if (seq !== this.searchSeq) return;
      this.searchMatches = res.matches;
      this.searchTruncated = res.truncated;
    } catch (e: any) {
      if (seq !== this.searchSeq) return;
      this.searchMatches = [];
      this.searchTruncated = false;
      new Notice(ui("搜索失败：", "Search failed: ") + (e.message || String(e)));
    } finally {
      if (seq === this.searchSeq) {
        this.searchLoading = false;
        if (this.sidebarTab === "search") {
          const box = targetContainer ?? this.sidebarBodyEl.querySelector<HTMLElement>(".air-latex-search-results");
          if (box) this.renderSearchResultsInto(box);
        }
      }
    }
  }

  private renderSearchResultsInto(container: HTMLElement) {
    container.empty();
    const query = this.searchQuery.trim();
    if (!query) {
      container.createDiv({
        cls: "air-latex-muted",
        text: ui("输入关键词以搜索所有 .tex / .bib / .sty 文件。", "Type to search across .tex, .bib, and .sty files."),
      });
      return;
    }
    if (this.searchLoading) {
      container.createDiv({ cls: "air-latex-muted", text: ui("搜索中…", "Searching...") });
      return;
    }
    if (!this.searchMatches.length) {
      container.createDiv({ cls: "air-latex-muted", text: ui("未找到匹配结果。", "No matches found.") });
      return;
    }

    const summary = container.createDiv("air-latex-search-summary");
    summary.setText(
      ui(
        `共 ${this.searchMatches.length} 条匹配${this.searchTruncated ? "（已截断）" : ""}`,
        `${this.searchMatches.length} match${this.searchMatches.length === 1 ? "" : "es"}${this.searchTruncated ? " (truncated)" : ""}`
      )
    );

    let highlightRe: RegExp;
    try {
      highlightRe = new RegExp(query, "gi");
    } catch {
      const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      highlightRe = new RegExp(escaped, "gi");
    }

    for (const m of this.searchMatches) {
      const row = container.createDiv("air-latex-search-row");
      const loc = row.createDiv("air-latex-search-loc");
      loc.createSpan({ cls: "air-latex-search-file", text: m.path });
      loc.createSpan({ cls: "air-latex-search-line", text: `:${m.line}` });

      const snippet = row.createDiv("air-latex-search-snippet");
      const trimmed = m.text.trim();
      highlightRe.lastIndex = 0;
      let lastIdx = 0;
      let match: RegExpExecArray | null;
      let guard = 0;
      while ((match = highlightRe.exec(trimmed)) !== null && guard < 20) {
        guard++;
        if (match[0].length === 0) {
          highlightRe.lastIndex++;
          continue;
        }
        if (match.index > lastIdx) {
          snippet.appendText(trimmed.slice(lastIdx, match.index));
        }
        snippet.createEl("mark", { cls: "air-latex-search-mark", text: match[0] });
        lastIdx = match.index + match[0].length;
      }
      if (lastIdx < trimmed.length) {
        snippet.appendText(trimmed.slice(lastIdx));
      }

      row.onclick = async () => {
        if (m.path !== this.activeFileRel) {
          await this.openProjectFile(m.path).catch(() => {});
        }
        this.jumpToLine(m.line, "search");
      };
    }
  }

  private renderOutlineTab() {
    const el = this.sidebarBodyEl;
    el.empty();
    const docText = this.editorView?.state.doc.toString() || "";
    const items = parseLatexOutline(docText);
    if (!items.length) {
      el.createDiv({ cls: "air-latex-muted", text: ui("当前文件未检测到 \\section 大纲", "No \\section headings found in current file.") });
      return;
    }
    const list = el.createDiv("air-latex-outline-list");
    for (const item of items) {
      const row = list.createDiv("air-latex-outline-row");
      row.style.paddingLeft = `${8 + Math.max(0, item.level - 1) * 14}px`;
      row.createSpan({ cls: "air-latex-outline-title", text: item.title });
      row.createSpan({ cls: "air-latex-outline-line", text: `L${item.line}` });
      row.onclick = () => this.jumpToLine(item.line, "search");
    }
  }

  private async refreshHistoryTab() {
    const el = this.sidebarBodyEl;
    el.empty();
    if (!this.activeProject) return;

    const bar = el.createDiv("air-latex-snapshot-bar");
    const input = bar.createEl("input", {
      type: "text",
      cls: "air-latex-snapshot-input",
      attr: { placeholder: ui("快照说明（如：完成引言修改）", "Snapshot label...") },
    });
    const saveBtn = bar.createEl("button", { cls: "air-latex-btn is-primary", text: ui("存快照", "Save") });
    saveBtn.onclick = async () => {
      const msg = input.value.trim() || "Manual snapshot";
      saveBtn.disabled = true;
      try {
        const res = await this.host.latexManager.createManualSnapshot(
          this.activeProject!.id,
          msg,
          this.host.getLatexSettings().defaultAuthor
        );
        new Notice(res.created ? ui("快照已保存", "Snapshot saved.") : ui("自上次快照以来没有变更", "No changes since last snapshot."));
        input.value = "";
        await this.refreshHistoryTab();
      } catch (e: any) {
        new Notice(e.message || String(e));
      } finally {
        saveBtn.disabled = false;
      }
    };

    const filterBar = el.createDiv("air-latex-history-filter");
    for (const opt of [
      { id: "all" as HistoryFilter, label: ui("全部记录", "All") },
      { id: "manual" as HistoryFilter, label: ui("仅看标签", "Labeled") },
    ]) {
      const fBtn = filterBar.createEl("button", {
        cls: "air-latex-mini-btn" + (this.historyFilter === opt.id ? " is-active" : ""),
        text: opt.label,
      });
      fBtn.onclick = () => {
        this.historyFilter = opt.id;
        void this.refreshHistoryTab();
      };
    }

    const listEl = el.createDiv("air-latex-history-list");
    listEl.createDiv({ cls: "air-latex-muted", text: ui("加载 Git 历史…", "Loading Git history...") });
    try {
      const res = await this.host.latexManager.listHistory(this.activeProject.id, 50);
      this.snapshots = this.historyFilter === "manual"
        ? res.snapshots.filter(s => !isAutoSnapshot(s))
        : res.snapshots;
      listEl.empty();
      if (!this.snapshots.length) {
        listEl.createDiv({ cls: "air-latex-muted", text: ui("暂无历史快照", "No snapshots yet.") });
        return;
      }
      for (const snap of this.snapshots) {
        const card = listEl.createDiv("air-latex-history-card");
        const top = card.createDiv("air-latex-history-top");
        top.createSpan({ cls: "air-latex-hash", text: snap.short_hash });
        top.createSpan({ cls: "air-latex-history-author", text: snap.author });
        card.createDiv({ cls: "air-latex-history-msg", text: snap.message });
        const meta = card.createDiv("air-latex-history-meta");
        meta.createSpan({ text: snap.date.replace("T", " ").slice(0, 16) });
        const btns = meta.createDiv("air-latex-history-btns");
        const diffBtn = btns.createEl("button", { cls: "air-latex-mini-btn", text: "Diff" });
        diffBtn.onclick = () => void this.openDiffModal(snap);
      }
    } catch (e: any) {
      listEl.empty();
      listEl.createDiv({ cls: "air-latex-muted", text: e.message || String(e) });
    }
  }

  private async openDiffModal(snap: GitSnapshot) {
    if (!this.activeProject) return;
    const projectId = this.activeProject.id;
    const { diff } = await this.host.latexManager.getDiff(projectId, snap.hash);
    const author = this.host.getLatexSettings().defaultAuthor;
    new DiffPreviewModal(
      this.app,
      `${snap.short_hash} · ${snap.message}`,
      diff,
      async () => {
        await this.host.latexManager.restoreProjectSnapshot(projectId, snap.hash, author);
        new Notice(ui("已整项目回退至 ", "Restored project to ") + snap.short_hash);
        await this.reloadOpenFileFromDisk();
        await this.refreshFileList();
        await this.refreshHistoryTab();
      },
      this.activeFileRel,
      this.activeFileRel
        ? async () => {
            await this.host.latexManager.restoreProjectSnapshot(projectId, snap.hash, author, this.activeFileRel);
            new Notice(ui(`已回退 ${this.activeFileRel} 至 `, `Restored ${this.activeFileRel} to `) + snap.short_hash);
            await this.reloadOpenFileFromDisk();
            await this.refreshHistoryTab();
          }
        : undefined
    ).open();
  }

  async openProjectFile(relPath: string) {
    if (!this.activeProject) return;
    if (this.dirty && this.activeFileRel && this.activeFileRel !== relPath) {
      await this.saveCurrentFile(false);
    }
    this.activeFileRel = relPath;
    if (this.sidebarTab === "files") this.renderFilesTab();

    // If PDF or image, show preview message in editor pane
    const ext = extname(relPath).toLowerCase();
    if (ext === ".pdf") {
      await this.loadPdfPreview(relPath);
      return;
    }
    if ([".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"].includes(ext)) {
      this.editorView?.destroy();
      this.editorView = undefined;
      this.editorHostEl.empty();
      this.renderEditorHeader();
      this.renderEditorStatusBar();
      const { dir } = await this.host.latexManager.resolveProjectDir(this.activeProject.id);
      const bytes = await readFile(join(dir, relPath));
      const mime = ext === ".svg" ? "image/svg+xml" : `image/${ext.slice(1).replace("jpg", "jpeg")}`;
      const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
      const wrap = this.editorHostEl.createDiv("air-latex-img-preview");
      const img = wrap.createEl("img", { attr: { src: url, alt: relPath } });
      img.onload = () => URL.revokeObjectURL(url);
      return;
    }

    const { content } = await this.host.latexManager.readRawText(this.activeProject.id, relPath);
    this.dirty = false;
    this.mountEditor(content);
    this.renderEditorHeader();
    this.renderLockBanner();
    if (this.sidebarTab === "outline") this.renderOutlineTab();
  }

  private async reloadOpenFileFromDisk() {
    if (!this.activeProject || !this.activeFileRel || !this.editorView) return;
    try {
      const { content } = await this.host.latexManager.readRawText(this.activeProject.id, this.activeFileRel);
      const current = this.editorView.state.doc.toString();
      if (content === current) return;
      const sel = this.editorView.state.selection.main;
      const anchor = Math.min(sel.anchor, content.length);
      this.ignoreEditorChange = true;
      this.editorView.dispatch({
        changes: { from: 0, to: current.length, insert: content },
        selection: { anchor },
      });
      this.ignoreEditorChange = false;
      this.dirty = false;
      this.renderEditorHeader();
      if (this.sidebarTab === "outline") this.renderOutlineTab();
    } catch {
      // file may have been deleted
    }
  }

  private mountEditor(initialDoc: string) {
    this.editorView?.destroy();
    this.editorHostEl.empty();

    const lock = this.activeProject && this.activeFileRel
      ? this.host.latexManager.locks.get(this.activeProject.id, this.activeFileRel)
      : undefined;

    const state = EditorState.create({
      doc: initialDoc,
      extensions: [
        lineNumbers(),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        EditorView.lineWrapping,
        latexHighlightExtension(),
        this.readOnlyCompartment.of(EditorState.readOnly.of(Boolean(lock))),
        keymap.of([
          {
            key: "Mod-s",
            run: () => {
              void this.saveCurrentFile(true);
              return true;
            },
          },
        ]),
        EditorView.updateListener.of(update => {
          if (update.selectionSet || update.docChanged) {
            this.renderEditorStatusBar();
          }
          if (!update.docChanged || this.ignoreEditorChange) return;
          this.dirty = true;
          this.renderEditorHeader();
          if (this.wordCountTimer) clearTimeout(this.wordCountTimer);
          this.wordCountTimer = setTimeout(() => {
            if (!this.editorView) return;
            this.cachedWordCount = countLatexWords(this.editorView.state.doc.toString());
            this.renderEditorStatusBar();
          }, 300);
          if (this.saveTimer) clearTimeout(this.saveTimer);
          this.saveTimer = setTimeout(() => void this.saveCurrentFile(false), 350);
          if (this.autoCompile) {
            if (this.compileTimer) clearTimeout(this.compileTimer);
            const delay = this.host.getLatexSettings().autoCompileDelayMs || 700;
            this.compileTimer = setTimeout(() => void this.runCompile(), delay);
          }
          if (this.sidebarTab === "outline") this.renderOutlineTab();
        }),
      ],
    });

    this.editorView = new EditorView({ state, parent: this.editorHostEl });
    this.cachedWordCount = countLatexWords(initialDoc);
    this.renderEditorStatusBar();
  }

  private renderEditorStatusBar() {
    if (!this.editorStatusBarEl) return;
    this.editorStatusBarEl.empty();
    const left = this.editorStatusBarEl.createDiv("air-latex-status-group");
    const right = this.editorStatusBarEl.createDiv("air-latex-status-group");

    if (this.editorView) {
      const state = this.editorView.state;
      const head = state.selection.main.head;
      const line = state.doc.lineAt(head);
      const col = head - line.from + 1;
      left.createSpan({ cls: "air-latex-status-item", text: `Ln ${line.number}, Col ${col}` });
      left.createSpan({ cls: "air-latex-status-sep", text: "·" });
      left.createSpan({
        cls: "air-latex-status-item",
        text: ui(`${state.doc.lines} 行`, `${state.doc.lines} lines`),
      });
      left.createSpan({ cls: "air-latex-status-sep", text: "·" });
      left.createSpan({
        cls: "air-latex-status-item",
        text: ui(`约 ${this.cachedWordCount} 词`, `~${this.cachedWordCount} words`),
      });
    } else {
      left.createSpan({
        cls: "air-latex-status-item is-muted",
        text: this.activeFileRel ? ui("非文本预览", "Binary preview") : ui("就绪", "Ready"),
      });
    }

    right.createSpan({ cls: "air-latex-status-item", text: "UTF-8" });
    const engine = this.activeProject?.engine || (this.engineSelectEl?.value as LatexEngine) || "pdflatex";
    right.createSpan({ cls: "air-latex-status-sep", text: "·" });
    right.createSpan({ cls: "air-latex-status-item is-engine", text: engine });
  }

  private renderEditorHeader() {
    this.editorHeaderEl.empty();
    const pathEl = this.editorHeaderEl.createSpan({
      cls: "air-latex-editor-path",
      text: this.activeFileRel || ui("未选择文件", "No file selected"),
    });
    if (this.dirty) {
      pathEl.createSpan({ cls: "air-latex-dirty-dot", text: " ●" });
    }
    const right = this.editorHeaderEl.createDiv("air-latex-header-actions");
    const saveBtn = right.createEl("button", { cls: "air-latex-mini-btn", text: ui("保存", "Save") });
    saveBtn.onclick = () => void this.saveCurrentFile(false);
  }

  private renderLockBanner() {
    if (!this.activeProject || !this.activeFileRel) {
      this.lockBannerEl.addClass("is-hidden");
      return;
    }
    const lock = this.host.latexManager.locks.get(this.activeProject.id, this.activeFileRel);
    if (this.editorView) {
      this.editorView.dispatch({
        effects: this.readOnlyCompartment.reconfigure(EditorState.readOnly.of(Boolean(lock))),
      });
    }
    if (!lock) {
      this.lockBannerEl.addClass("is-hidden");
      this.lockBannerEl.empty();
      return;
    }
    this.lockBannerEl.removeClass("is-hidden");
    this.lockBannerEl.empty();
    this.lockBannerEl.createSpan({
      text: ui(
        `🔒 当前文件正由 ${lock.author} 锁定编辑（剩余 ${lock.remaining_seconds}s${lock.intent ? ` · ${lock.intent}` : ""}），编辑器暂为只读。`,
        `🔒 Locked by ${lock.author} (${lock.remaining_seconds}s left${lock.intent ? ` · ${lock.intent}` : ""}). Editor is read-only.`
      ),
    });
    const unlockBtn = this.lockBannerEl.createEl("button", { cls: "air-latex-mini-btn", text: ui("强制解锁", "Force Unlock") });
    unlockBtn.onclick = async () => {
      await this.host.latexManager.releaseLock(this.activeProject!.id, this.host.getLatexSettings().defaultAuthor, this.activeFileRel, true);
      new Notice(ui("已强制解除文件锁", "File lock force-released."));
    };
  }

  private async saveCurrentFile(triggerCompile: boolean) {
    if (!this.activeProject || !this.activeFileRel || !this.editorView) return;
    const text = this.editorView.state.doc.toString();
    try {
      await this.host.latexManager.writeFile(
        this.activeProject.id,
        this.activeFileRel,
        { content: text },
        this.host.getLatexSettings().defaultAuthor,
        undefined,
        "Obsidian Studio edit",
        undefined,
        false
      );
      this.dirty = false;
      this.renderEditorHeader();
      if (triggerCompile) await this.runCompile();
    } catch (e: any) {
      new Notice(ui("保存失败：", "Save failed: ") + (e.message || String(e)));
    }
  }

  private async runCompile() {
    if (!this.activeProject || this.compiling) return;
    if (this.dirty) await this.saveCurrentFile(false);
    this.compiling = true;
    this.compileBtnEl.disabled = true;
    this.compileStatusEl.setText(ui("编译中…", "Compiling..."));
    this.compileStatusEl.removeClass("is-ok", "is-err");
    try {
      const engine = (this.engineSelectEl.value || this.activeProject.engine) as LatexEngine;
      const mainFile = this.mainFileSelectEl.value || this.activeProject.main_file;
      const res = await this.host.latexManager.compileProject(this.activeProject.id, {
        engine,
        mainFile,
        author: this.host.getLatexSettings().defaultAuthor,
      });
      this.lastCompile = res;
      this.updateCompileStatus();
      if (!res.ok) this.showLogs = true;
      this.renderLogsPanel();
      if (res.pdf_path) {
        if (this.activeProject) this.activeProject.pdf_file = res.pdf_path;
        await this.loadPdfPreview(res.pdf_path, undefined, true);
      }
      this.renderPdfHeader();
      if (this.sidebarTab === "history") void this.refreshHistoryTab();
    } catch (e: any) {
      new Notice(ui("编译异常：", "Compile error: ") + (e.message || String(e)));
    } finally {
      this.compiling = false;
      this.compileBtnEl.disabled = false;
    }
  }

  private updateCompileStatus() {
    this.compileStatusEl.removeClass("is-ok", "is-err");
    if (!this.lastCompile) {
      this.compileStatusEl.setText("");
      return;
    }
    const errs = this.lastCompile.diagnostics.filter(d => d.severity === "error").length;
    const warns = this.lastCompile.diagnostics.filter(d => d.severity !== "error").length;
    const sec = (this.lastCompile.duration_ms / 1000).toFixed(1);
    if (this.lastCompile.ok) {
      this.compileStatusEl.addClass("is-ok");
      this.compileStatusEl.setText(`✓ ${this.lastCompile.page_count ?? "?"}p · ${sec}s${warns ? ` · ${warns}W` : ""}`);
    } else {
      this.compileStatusEl.addClass("is-err");
      this.compileStatusEl.setText(`✗ ${errs || 1}E${warns ? ` · ${warns}W` : ""} · ${sec}s`);
    }
  }

  private renderPdfHeader() {
    this.pdfHeaderEl.empty();
    const main = this.activeProject?.main_file || "main.tex";
    const pdfName = this.activeProject?.pdf_file || (main.slice(0, main.length - extname(main).length) + ".pdf");
    this.pdfHeaderEl.createSpan({ cls: "air-latex-editor-path", text: `PDF · ${pdfName}` });
    const actions = this.pdfHeaderEl.createDiv("air-latex-header-actions");

    const logBtn = actions.createEl("button", {
      cls: "air-latex-mini-btn" + (this.showLogs ? " is-active" : ""),
      text: ui("日志", "Logs"),
    });
    logBtn.onclick = () => {
      this.showLogs = !this.showLogs;
      logBtn.toggleClass("is-active", this.showLogs);
      this.renderLogsPanel();
    };

    const cleanBtn = actions.createEl("button", {
      cls: "air-latex-mini-btn",
      text: ui("清缓存", "Clean Aux"),
      attr: { title: ui("清理 .aux/.log/.fls 等编译临时文件", "Remove .aux/.log/.fls build artifacts") },
    });
    cleanBtn.onclick = async () => {
      if (!this.activeProject) return;
      try {
        const res = await this.host.latexManager.cleanAuxFiles(this.activeProject.id);
        new Notice(res.removed.length
          ? ui(`已清理 ${res.removed.length} 个编译临时文件`, `Removed ${res.removed.length} build artifact(s).`)
          : ui("没有需要清理的编译临时文件", "No build artifacts to clean."));
      } catch (e: any) {
        new Notice(e.message || String(e));
      }
    };

    const aiReviewBtn = actions.createEl("button", {
      cls: "air-latex-mini-btn",
      text: ui("AI 审阅", "AI Review"),
      attr: { title: ui("在 AI 对话面板中审阅已编译的 PDF", "Review compiled PDF in AI Reader") },
    });
    aiReviewBtn.onclick = async () => {
      if (!this.activeProject) return;
      const vaultRel = this.activeProject.id === "." ? pdfName : `${this.activeProject.id}/${pdfName}`;
      const f = this.app.vault.getAbstractFileByPath(vaultRel);
      if (!(f instanceof TFile)) {
        new Notice(ui("尚未生成 PDF，请先点击编译。", "PDF not generated yet. Click Compile first."));
        return;
      }
      let agentsSection = "";
      try {
        const agents = await this.host.latexManager.readAgentsMd(this.activeProject.id);
        if (agents.exists && agents.content?.trim()) {
          const trimmed = agents.content.trim();
          const clipped = trimmed.length > 4000 ? trimmed.slice(0, 4000) + "\n...(truncated)" : trimmed;
          agentsSection = `\n\n【项目写作规范 / AGENTS.md】\n请严格遵循以下项目约定进行审阅：\n${clipped}`;
        }
      } catch {
        // Ignore if AGENTS.md cannot be read
      }
      const structuredReviewPrompt = [
        "请以顶会学术审稿人的视角，对这篇编译后的 PDF 进行结构化同行评审，按以下五个部分输出：",
        "1. **Summary（核心摘要）**：用 2-4 句话概括研究问题、核心方法与主要结论。",
        "2. **Strengths（主要优点）**：列出 3-5 条具体亮点。",
        "3. **Major Issues（主要问题）**：指出方法、实验、论证、逻辑或结构上的关键缺陷，并给出可执行的修改建议。",
        "4. **Minor Issues（次要问题与排版细节）**：指出表述、符号一致性、引用、图表标注或版面问题。",
        "5. **Questions for Authors（给作者的问题）**：列出需要澄清的关键问题。",
        "",
        "审阅要求：",
        "- 所有具体论断、批评和定位请用 `[B<id>]` 标注正文依据块，方便作者直接跳转核对。",
        "- 如需评价图表、表格、公式或页面排版/溢出问题，请先调用 `view_pdf_page(page)` 视觉检查对应页面，切勿仅凭提取文本猜测版面或图形内容。",
        "- 给出建设性、具体、可落地的改进建议，避免空泛评价。",
      ].join("\n") + agentsSection;
      void this.host.askAi(f, structuredReviewPrompt, { broad: true });
    };

    const openTabBtn = actions.createEl("button", { cls: "air-latex-mini-btn", text: ui("新标签打开", "Open Tab") });
    openTabBtn.onclick = () => {
      if (!this.activeProject) return;
      const vaultRel = this.activeProject.id === "." ? pdfName : `${this.activeProject.id}/${pdfName}`;
      const f = this.app.vault.getAbstractFileByPath(vaultRel);
      if (f instanceof TFile) void this.app.workspace.getLeaf("tab").openFile(f);
      else new Notice(ui("尚未生成 PDF，请先点击编译。", "PDF not generated yet. Click Compile first."));
    };
  }

  private ensurePdfViewer(): LatexPdfViewer {
    if (!this.pdfViewer) {
      this.pdfViewer = new LatexPdfViewer(this.pdfBodyEl, {
        onInverseSync: (page, x, y) => void this.handleInverseSync(page, x, y),
        onPageChange: page => { this.pdfPage = page; },
      });
    }
    return this.pdfViewer;
  }

  private async handleInverseSync(page: number, x: number, y: number) {
    if (!this.activeProject) return;
    const res = await this.host.latexManager.inverseSync(this.activeProject.id, page, x, y);
    if (!res.ok || !res.file || !res.line) {
      new Notice(ui("SyncTeX 反向定位未匹配：", "SyncTeX inverse lookup missed: ") + (res.error || "no match"));
      return;
    }
    if (res.file !== this.activeFileRel) {
      await this.openProjectFile(res.file).catch(() => {});
    }
    this.jumpToLine(res.line, "search");
  }

  private async loadPdfPreview(pdfRelPath: string, page?: number, preserveScroll = false) {
    if (!this.activeProject) return;
    if (page) this.pdfPage = page;
    const viewer = this.ensurePdfViewer();
    try {
      const { dir } = await this.host.latexManager.resolveProjectDir(this.activeProject.id);
      const bytes = await readFile(join(dir, pdfRelPath));
      await viewer.loadPdf(new Uint8Array(bytes), {
        page: page ?? (preserveScroll ? undefined : this.pdfPage),
        preserveScroll,
      });
      if (page) viewer.highlightSyncPoint(page);
    } catch {
      viewer.clear(ui("尚未生成 PDF 预览。点击顶部「编译」按钮即可构建。", "No compiled PDF yet. Click Compile to build."));
    }
  }

  private renderLogsPanel() {
    if (!this.showLogs) {
      this.logPanelEl.addClass("is-hidden");
      return;
    }
    this.logPanelEl.removeClass("is-hidden");
    this.logPanelEl.empty();

    const bar = this.logPanelEl.createDiv("air-latex-log-bar");
    bar.createSpan({ text: ui("编译诊断与日志", "Diagnostics & Compiler Log") });
    const right = bar.createDiv("air-latex-header-actions");
    const rawBtn = right.createEl("button", {
      cls: "air-latex-mini-btn" + (this.showRawLog ? " is-active" : ""),
      text: this.showRawLog ? ui("诊断列表", "Diagnostics") : ui("原始日志", "Raw Log"),
    });
    rawBtn.onclick = () => {
      this.showRawLog = !this.showRawLog;
      this.renderLogsPanel();
    };
    const closeBtn = right.createEl("button", { cls: "air-latex-mini-btn", text: "✕" });
    closeBtn.onclick = () => {
      this.showLogs = false;
      this.renderLogsPanel();
    };

    const body = this.logPanelEl.createDiv("air-latex-log-body");
    if (!this.lastCompile) {
      body.createDiv({ cls: "air-latex-muted", text: ui("暂无编译记录", "No compilation output yet.") });
      return;
    }
    if (this.showRawLog) {
      body.createEl("pre", { cls: "air-latex-raw-log", text: this.lastCompile.log_excerpt || this.lastCompile.error || "(empty)" });
      return;
    }
    const diags: CompileDiagnostic[] = this.lastCompile.diagnostics;
    if (!diags.length) {
      body.createDiv({ cls: "air-latex-muted", text: ui("0 错误，0 警告", "0 errors, 0 warnings.") });
      return;
    }
    for (const d of diags) {
      const row = body.createDiv({ cls: `air-latex-diag-row is-${d.severity}` });
      row.createSpan({ cls: "air-latex-diag-badge", text: d.severity.toUpperCase() });
      if (d.file || d.line) {
        row.createSpan({ cls: "air-latex-diag-loc", text: `${d.file ?? ""}${d.line ? ":" + d.line : ""}` });
      }
      row.createSpan({ cls: "air-latex-diag-msg", text: d.message });
      if (d.severity === "error") {
        const aiBtn = row.createEl("button", { cls: "air-latex-mini-btn", text: ui("AI 诊断", "Ask AI") });
        aiBtn.onclick = ev => {
          ev.stopPropagation();
          void this.askAiAboutDiagnostic(d);
        };
      }
      if (d.line) {
        row.onclick = async () => {
          if (d.file && d.file !== this.activeFileRel) {
            await this.openProjectFile(d.file).catch(() => {});
          }
          this.jumpToLine(d.line!, d.severity);
        };
      }
    }
  }

  private async askAiAboutDiagnostic(d: CompileDiagnostic) {
    let targetFile: TFile | null = null;
    if (d.file && this.activeProject) {
      const diagVaultRel = this.activeProject.id === "." ? d.file : `${this.activeProject.id}/${d.file}`;
      const abs = this.app.vault.getAbstractFileByPath(diagVaultRel);
      if (abs instanceof TFile) targetFile = abs;
    }
    if (!targetFile) targetFile = this.getActiveVaultFile();
    if (!targetFile) {
      new Notice(ui("请先打开对应的 .tex 文件", "Open a .tex file first."));
      return;
    }
    let snippet = "";
    if (d.line) {
      if (d.file && d.file !== this.activeFileRel && this.activeProject) {
        try {
          const { content } = await this.host.latexManager.readRawText(this.activeProject.id, d.file);
          const allLines = content.split(/\r?\n/);
          const total = allLines.length;
          if (total > 0) {
            const from = Math.max(1, d.line - 15);
            const to = Math.min(total, d.line + 15);
            const lines: string[] = [];
            for (let i = from; i <= to; i++) {
              lines.push(`${i}: ${allLines[i - 1]}`);
            }
            snippet = `\n\n相关源码片段（${d.file} 第 ${from}-${to} 行）：\n\`\`\`latex\n${lines.join("\n")}\n\`\`\``;
          }
        } catch {
          // Ignore if error file cannot be read
        }
      } else if (this.editorView) {
        const total = this.editorView.state.doc.lines;
        const from = Math.max(1, d.line - 15);
        const to = Math.min(total, d.line + 15);
        const lines: string[] = [];
        for (let i = from; i <= to; i++) {
          lines.push(`${i}: ${this.editorView.state.doc.line(i).text}`);
        }
        snippet = `\n\n相关源码片段（${this.activeFileRel ?? targetFile.name} 第 ${from}-${to} 行）：\n\`\`\`latex\n${lines.join("\n")}\n\`\`\``;
      }
    }
    const prompt = `LaTeX 编译报错：${d.file ? d.file + (d.line ? ":" + d.line : "") + " — " : ""}${d.message}${snippet}\n\n请诊断报错原因并给出最小修改建议。`;
    await this.host.askAi(targetFile, prompt);
  }

  public jumpToLine(lineNum: number, flashSeverity?: FlashSeverity) {
    if (!this.editorView) return;
    const clamped = Math.max(1, Math.min(lineNum, this.editorView.state.doc.lines));
    const line = this.editorView.state.doc.line(clamped);
    this.editorView.dispatch({
      selection: { anchor: line.from },
      effects: EditorView.scrollIntoView(line.from, { y: "center" }),
    });
    if (flashSeverity) {
      flashDiagnosticLine(this.editorView, clamped, flashSeverity);
    }
    this.editorView.focus();
  }

  private async triggerForwardSync() {
    if (!this.activeProject || !this.activeFileRel || !this.editorView) return;
    const pos = this.editorView.state.selection.main.head;
    const line = this.editorView.state.doc.lineAt(pos).number;
    const res = await this.host.latexManager.forwardSync(this.activeProject.id, this.activeFileRel, line, 1);
    if (!res.ok || !res.page) {
      new Notice(ui("SyncTeX 跳转失败：", "SyncTeX jump failed: ") + (res.error || "no match"));
      return;
    }
    const pdfRel = this.activeProject.pdf_file || (this.activeProject.main_file.slice(0, this.activeProject.main_file.length - extname(this.activeProject.main_file).length) + ".pdf");
    await this.loadPdfPreview(pdfRel, res.page);
    new Notice(ui(`已跳转到 PDF 第 ${res.page} 页`, `Jumped to PDF page ${res.page}`));
  }

  private async onMainFileChanged() {
    if (!this.activeProject) return;
    const nextMain = this.mainFileSelectEl.value;
    this.activeProject.main_file = nextMain;
    const { dir } = await this.host.latexManager.resolveProjectDir(this.activeProject.id);
    const meta = await this.host.latexManager.readProjectMeta(dir);
    await this.host.latexManager.writeProjectMeta(dir, { ...meta, mainFile: nextMain });
    this.renderPdfHeader();
  }

  private async onEngineChanged() {
    if (!this.activeProject) return;
    const nextEng = this.engineSelectEl.value as LatexEngine;
    this.activeProject.engine = nextEng;
    this.renderEditorStatusBar();
    const { dir } = await this.host.latexManager.resolveProjectDir(this.activeProject.id);
    const meta = await this.host.latexManager.readProjectMeta(dir);
    await this.host.latexManager.writeProjectMeta(dir, { ...meta, engine: nextEng });
  }

  private async openOrInitAgentsMd() {
    if (!this.activeProject) return;
    const existing = await this.host.latexManager.readAgentsMd(this.activeProject.id);
    if (existing.exists && existing.path) {
      await this.openProjectFile(existing.path);
      return;
    }
    await this.host.latexManager.initAgentsMd(
      this.activeProject.id,
      this.host.getLatexSettings().defaultAuthor
    );
    new Notice(ui("已初始化 AGENTS.md（MCP 接入后将自动读取）", "Initialized AGENTS.md (auto-loaded by MCP)."));
    await this.refreshFileList();
    await this.openProjectFile("AGENTS.md");
  }

  private startInlineCreate(mode: "file" | "folder") {
    if (!this.activeProject) return;
    this.renamingPath = null;
    this.inlineCreateMode = this.inlineCreateMode === mode ? null : mode;
    this.renderFilesTab();
  }

  private async commitInlineCreate(mode: "file" | "folder", relPath: string) {
    if (!this.activeProject) return;
    try {
      if (mode === "file") {
        await this.host.latexManager.writeFile(
          this.activeProject.id,
          relPath,
          { content: "" },
          this.host.getLatexSettings().defaultAuthor,
          undefined,
          "Create file",
          undefined,
          false
        );
        this.inlineCreateMode = null;
        await this.refreshFileList();
        await this.openProjectFile(relPath);
      } else {
        await this.host.latexManager.createFolder(this.activeProject.id, relPath);
        this.inlineCreateMode = null;
        await this.refreshFileList();
      }
    } catch (e: any) {
      new Notice(e.message || String(e));
    }
  }

  private async commitInlineRename(oldPath: string, newPath: string) {
    if (!this.activeProject) return;
    try {
      await this.host.latexManager.renamePath(this.activeProject.id, oldPath, newPath);
      this.renamingPath = null;
      if (this.activeFileRel === oldPath) {
        this.activeFileRel = newPath;
        this.renderEditorHeader();
      }
      await this.refreshFileList();
    } catch (e: any) {
      new Notice(ui("重命名失败：", "Rename failed: ") + (e.message || String(e)));
    }
  }

  private triggerAssetUpload() {
    if (!this.activeProject) return;
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.accept = ".png,.jpg,.jpeg,.pdf,.eps,.sty,.cls,.bib,.tex";
    input.onchange = async () => {
      if (!input.files?.length || !this.activeProject) return;
      for (const file of Array.from(input.files)) {
        const buf = Buffer.from(await file.arrayBuffer());
        const target = /\.(png|jpe?g|pdf|eps)$/i.test(file.name) ? `figures/${file.name}` : file.name;
        await this.host.latexManager.writeFile(
          this.activeProject.id,
          target,
          { base64_content: buf.toString("base64") },
          this.host.getLatexSettings().defaultAuthor,
          undefined,
          "Upload asset",
          undefined,
          false
        );
      }
      new Notice(ui("资源上传完成", "Assets uploaded."));
      await this.refreshFileList();
    };
    input.click();
  }

  private async confirmDeleteFile(relPath: string) {
    if (!this.activeProject) return;
    if (!window.confirm(ui(`确认删除文件 "${relPath}"？`, `Delete file "${relPath}"?`))) return;
    try {
      await this.host.latexManager.deletePath(this.activeProject.id, relPath);
      if (this.activeFileRel === relPath) {
        this.activeFileRel = undefined;
        this.editorView?.destroy();
        this.editorView = undefined;
        this.editorHostEl.empty();
      }
      await this.refreshFileList();
    } catch (e: any) {
      new Notice(e.message || String(e));
    }
  }

  private async exportCurrentZip() {
    if (!this.activeProject) return;
    try {
      const bytes = await this.host.latexManager.exportProjectZip(this.activeProject.id);
      const blob = new Blob([bytes.slice().buffer as ArrayBuffer], { type: "application/zip" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${this.activeProject.name || "latex-project"}.zip`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (e: any) {
      new Notice(ui("导出失败：", "Export failed: ") + (e.message || String(e)));
    }
  }
}
