import { App, Modal, Notice, Setting } from "obsidian";
import { ui } from "../ui-language";
import type { VaultMcp, ClientFormat, Connection } from "../mcp/service";
import { inside, vaultRootScope } from "../mcp/scope";
import { detectToolchain } from "./compiler";
import type { LatexProjectManager } from "./projects";
import { LATEX_TEMPLATES } from "./templates";
import type { LatexEngine, LatexProject, LatexSettings } from "./types";

function projectInScope(projectId: string, folder?: string): boolean {
  if (!folder) return false;
  if (folder === vaultRootScope) return true;
  if (!projectId || projectId === ".") return false;
  return inside(projectId, folder);
}

export interface LatexInputModalOptions {
  title: string;
  label: string;
  description?: string;
  placeholder?: string;
  defaultValue?: string;
  submitText?: string;
  allowEmpty?: boolean;
  onSubmit: (value: string) => void | Promise<void>;
}

/**
 * Reusable Obsidian Modal replacing browser window.prompt() for creating files,
 * renaming paths, naming Git snapshots, etc.
 */
export class LatexInputModal extends Modal {
  constructor(app: App, private opts: LatexInputModalOptions) {
    super(app);
  }

  onOpen() {
    this.modalEl.addClass("air-dialog", "air-latex-modal");
    this.titleEl.setText(this.opts.title);
    const root = this.contentEl;

    let value = this.opts.defaultValue ?? "";
    let inputEl: HTMLInputElement | null = null;
    let submitBtnEl: HTMLButtonElement | null = null;

    const doSubmit = async () => {
      const trimmed = value.trim();
      if (!trimmed && !this.opts.allowEmpty) {
        new Notice(ui("请输入内容", "Please enter a value."));
        inputEl?.focus();
        return;
      }
      if (submitBtnEl) submitBtnEl.disabled = true;
      try {
        await this.opts.onSubmit(trimmed);
        this.close();
      } catch (e: any) {
        new Notice(e?.message || String(e));
      } finally {
        if (submitBtnEl) submitBtnEl.disabled = false;
      }
    };

    const setting = new Setting(root).setName(this.opts.label);
    if (this.opts.description) setting.setDesc(this.opts.description);
    setting.addText(t => {
      t.setValue(value);
      if (this.opts.placeholder) t.setPlaceholder(this.opts.placeholder);
      t.onChange(v => { value = v; });
      inputEl = t.inputEl;
      t.inputEl.addClass("air-latex-input-full");
      t.inputEl.addEventListener("keydown", ev => {
        if (ev.key === "Enter" && !ev.isComposing) {
          ev.preventDefault();
          void doSubmit();
        }
      });
    });

    const actions = new Setting(root).setClass("air-dialog-actions");
    actions.addButton(b => b.setButtonText(ui("取消", "Cancel")).onClick(() => this.close()));
    actions.addButton(b => {
      submitBtnEl = b.buttonEl;
      b.setButtonText(this.opts.submitText || ui("确定", "Confirm"))
        .setCta()
        .onClick(() => void doSubmit());
    });

    setTimeout(() => {
      inputEl?.focus();
      inputEl?.select();
    }, 10);
  }
}

export class NewLatexProjectModal extends Modal {
  constructor(
    app: App,
    private manager: LatexProjectManager,
    private onCreated: (project: LatexProject) => void
  ) {
    super(app);
  }

  onOpen() {
    this.modalEl.addClass("air-dialog", "air-latex-modal");
    this.titleEl.setText(ui("新建 / 导入 LeafRS 项目", "New / Import LeafRS Project"));
    const root = this.contentEl;

    let folderPath = "LaTeX/my-paper";
    let templateId = LATEX_TEMPLATES[0].id;

    new Setting(root)
      .setName(ui("项目文件夹路径", "Project folder path"))
      .setDesc(ui("Vault 内的相对路径，例如 Papers/NeurIPS2026", "Vault-relative folder path, e.g. Papers/NeurIPS2026"))
      .addText(t => t.setValue(folderPath).setPlaceholder("LaTeX/my-paper").onChange(v => { folderPath = v.trim(); }));

    const tmplSection = root.createDiv("air-latex-template-grid");
    const cards: HTMLElement[] = [];
    for (const tmpl of LATEX_TEMPLATES) {
      const card = tmplSection.createDiv({ cls: "air-latex-template-card" + (tmpl.id === templateId ? " is-selected" : "") });
      card.createDiv({ cls: "air-latex-template-title", text: tmpl.name });
      card.createDiv({ cls: "air-latex-template-desc", text: tmpl.description });
      card.createDiv({ cls: "air-latex-template-meta", text: `${tmpl.engine} · ${tmpl.mainFile}` });
      card.onclick = () => {
        templateId = tmpl.id;
        cards.forEach(c => c.removeClass("is-selected"));
        card.addClass("is-selected");
      };
      cards.push(card);
    }

    const actions = new Setting(root).setClass("air-dialog-actions");
    actions.addButton(b => b.setButtonText(ui("使用所选模板创建", "Create from template")).setCta().onClick(async () => {
      if (!folderPath) { new Notice(ui("请输入项目路径", "Enter a project folder path.")); return; }
      b.setDisabled(true);
      try {
        const proj = await this.manager.createProjectFromTemplate(folderPath, templateId);
        new Notice(ui("LeafRS 项目已创建：", "LeafRS project created: ") + proj.id);
        this.close();
        this.onCreated(proj);
      } catch (e: any) {
        new Notice(e.message || String(e));
      } finally {
        b.setDisabled(false);
      }
    }));

    const zipRow = new Setting(root)
      .setName(ui("或直接导入会议官网 .zip 包", "Or import a .zip archive"))
      .setDesc(ui("支持 NeurIPS / ICML / CVPR / arXiv 源码压缩包，将解压到上面的文件夹路径。", "Extract any conference or arXiv source .zip into the folder above."));
    const fileInput = zipRow.controlEl.createEl("input", { type: "file", attr: { accept: ".zip" } });
    fileInput.onchange = async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      if (!folderPath) { new Notice(ui("请先填写目标文件夹路径", "Enter a target folder path first.")); return; }
      try {
        const buf = await file.arrayBuffer();
        const proj = await this.manager.importZipProject(folderPath, buf);
        new Notice(ui("已导入 .zip 项目：", "Imported .zip project: ") + proj.id);
        this.close();
        this.onCreated(proj);
      } catch (e: any) {
        new Notice(ui("导入失败：", "Import failed: ") + (e.message || String(e)));
      }
    };
  }
}

/**
 * Switch or apply a conference LaTeX template onto an existing project.
 * Takes a Git safety snapshot first and backs up overwritten files (e.g. main.tex -> main.tex.bak).
 */
export class ApplyTemplateModal extends Modal {
  constructor(
    app: App,
    private manager: LatexProjectManager,
    private project: LatexProject,
    private onApplied: (project: LatexProject) => void | Promise<void>
  ) {
    super(app);
  }

  onOpen() {
    this.modalEl.addClass("air-dialog", "air-latex-modal");
    this.titleEl.setText(ui("应用会议模板到当前项目", "Apply Conference Template"));
    const root = this.contentEl;

    const warn = root.createDiv("air-latex-mcp-banner");
    warn.setText(ui(
      `目标项目：${this.project.id}。应用模板前会自动创建 Git 备份快照，并将已存在的同名文件（如 main.tex）备份为 .bak。`,
      `Target project: ${this.project.id}. A Git safety snapshot will be created first, and any existing files (such as main.tex) will be backed up as .bak before applying.`
    ));

    let templateId = LATEX_TEMPLATES[0].id;
    const tmplSection = root.createDiv("air-latex-template-grid");
    const cards: HTMLElement[] = [];
    for (const tmpl of LATEX_TEMPLATES) {
      const card = tmplSection.createDiv({ cls: "air-latex-template-card" + (tmpl.id === templateId ? " is-selected" : "") });
      card.createDiv({ cls: "air-latex-template-title", text: tmpl.name });
      card.createDiv({ cls: "air-latex-template-desc", text: tmpl.description });
      card.createDiv({ cls: "air-latex-template-meta", text: `${tmpl.engine} · ${tmpl.mainFile}` });
      card.onclick = () => {
        templateId = tmpl.id;
        cards.forEach(c => c.removeClass("is-selected"));
        card.addClass("is-selected");
      };
      cards.push(card);
    }

    const actions = new Setting(root).setClass("air-dialog-actions");
    actions.addButton(b => b.setButtonText(ui("取消", "Cancel")).onClick(() => this.close()));
    actions.addButton(b => b.setButtonText(ui("备份并应用模板", "Backup & Apply Template")).setCta().onClick(async () => {
      b.setDisabled(true);
      try {
        await this.manager.createManualSnapshot(
          this.project.id,
          `Auto-backup before applying template (${templateId})`,
          "obsidian-user"
        ).catch(() => {});
        const updated = await this.manager.createProjectFromTemplate(this.project.id, templateId);
        new Notice(ui("已应用模板并备份原文件：", "Template applied (backup created): ") + templateId);
        this.close();
        await this.onApplied(updated);
      } catch (e: any) {
        new Notice(ui("应用模板失败：", "Failed to apply template: ") + (e?.message || String(e)));
      } finally {
        b.setDisabled(false);
      }
    }));
  }
}

interface DiffFileStat {
  file: string;
  added: number;
  deleted: number;
}

function parseDiffFileStats(diffText: string): DiffFileStat[] {
  const stats: DiffFileStat[] = [];
  let current: DiffFileStat | null = null;
  for (const line of (diffText || "").split(/\r?\n/)) {
    const gitMatch = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (gitMatch) {
      current = { file: gitMatch[2], added: 0, deleted: 0 };
      stats.push(current);
      continue;
    }
    if (!current) continue;
    if (line.startsWith("+") && !line.startsWith("+++")) current.added++;
    else if (line.startsWith("-") && !line.startsWith("---")) current.deleted++;
  }
  return stats;
}

export class DiffPreviewModal extends Modal {
  constructor(
    app: App,
    private titleText: string,
    private diffText: string,
    private onRestoreProject: () => Promise<void>,
    private currentFile?: string,
    private onRestoreFile?: () => Promise<void>
  ) {
    super(app);
  }

  onOpen() {
    this.modalEl.addClass("air-dialog", "air-latex-diff-modal");
    this.titleEl.setText(this.titleText);
    const root = this.contentEl;

    const fileStats = parseDiffFileStats(this.diffText);
    if (fileStats.length > 0) {
      const summaryBar = root.createDiv("air-latex-diff-summary");
      for (const st of fileStats) {
        const badge = summaryBar.createSpan({ cls: "air-latex-bin-badge air-latex-diff-file-badge" });
        badge.createSpan({ text: st.file });
        if (st.added > 0) {
          badge.createSpan({ cls: "air-latex-diff-add", text: `+${st.added}` });
        }
        if (st.deleted > 0) {
          badge.createSpan({ cls: "air-latex-diff-del", text: `-${st.deleted}` });
        }
      }
    }

    const pre = root.createEl("pre", { cls: "air-latex-diff-view" });
    const lines = (this.diffText || "(No diff output)").split(/\r?\n/);
    for (const line of lines) {
      const span = pre.createDiv({ cls: "air-diff-line", text: line });
      if (line.startsWith("+") && !line.startsWith("+++")) span.addClass("is-add");
      else if (line.startsWith("-") && !line.startsWith("---")) span.addClass("is-del");
      else if (line.startsWith("@@")) span.addClass("is-hunk");
    }

    const actions = new Setting(root).setClass("air-dialog-actions");
    actions.setDesc(ui("回退前会自动备份当前未提交的修改。", "Uncommitted edits are auto-backed up before restoring."));
    actions.addButton(b => b.setButtonText(ui("复制 Diff", "Copy Diff")).onClick(async () => {
      await navigator.clipboard.writeText(this.diffText || "");
      new Notice(ui("Diff 内容已复制到剪贴板", "Diff copied to clipboard."));
    }));
    if (this.currentFile && this.onRestoreFile) {
      actions.addButton(b => b.setButtonText(ui(`仅回退 ${this.currentFile}`, `Restore ${this.currentFile}`)).onClick(async () => {
        if (!window.confirm(ui(`确认将 ${this.currentFile} 回退到此快照？`, `Restore ${this.currentFile} to this snapshot?`))) return;
        b.setDisabled(true);
        try { await this.onRestoreFile!(); this.close(); } finally { b.setDisabled(false); }
      }));
    }
    actions.addButton(b => b.setButtonText(ui("整项目回退到此版本", "Restore entire project")).setWarning().onClick(async () => {
      if (!window.confirm(ui("确认将整个项目回退到此快照？（回退前会自动备份当前版本）", "Restore entire project to this snapshot? Current state will be auto-backed up."))) return;
      b.setDisabled(true);
      try { await this.onRestoreProject(); this.close(); } finally { b.setDisabled(false); }
    }));
  }
}

export class LatexMcpModal extends Modal {
  private unsubLocks?: () => void;

  constructor(
    app: App,
    private vaultMcp: VaultMcp,
    private projectId: string,
    private defaultAuthor: string,
    private openMcpSettings: () => void,
    private latexManager?: LatexProjectManager
  ) {
    super(app);
  }

  private getManager(): LatexProjectManager | undefined {
    return this.latexManager ?? (this.vaultMcp as unknown as { latexManager?: LatexProjectManager }).latexManager;
  }

  onClose() {
    this.unsubLocks?.();
    this.unsubLocks = undefined;
  }

  async onOpen() {
    this.modalEl.addClass("air-dialog", "air-latex-modal");
    this.titleEl.setText(ui("LeafRS 项目 MCP 与文件锁", "LeafRS Project MCP & Locks"));
    await this.vaultMcp.ready();
    this.render();
  }

  private render() {
    this.unsubLocks?.();
    this.unsubLocks = undefined;
    const root = this.contentEl;
    root.empty();

    const cfg = this.vaultMcp.config;
    const hasLocal = Boolean(cfg.local);
    const hasRemote = Boolean(cfg.remote);
    const shareFolder = cfg.share?.folder;
    const writeFolder = cfg.share?.writeFolder;
    const mcpOn = Boolean((hasLocal || hasRemote) && shareFolder);
    const canRead = mcpOn && projectInScope(this.projectId, shareFolder);
    const canWrite = canRead && projectInScope(this.projectId, writeFolder);

    const scopeBar = root.createDiv("air-latex-mcp-scope-bar");
    const scopeLabel = canWrite
      ? ui("可读写", "Read & Write")
      : canRead
        ? ui("仅只读", "Read-only")
        : ui("超出当前 MCP 共享范围", "Outside current MCP scope");
    const scopeCls = canWrite ? "is-ok" : canRead ? "is-warn" : "is-err";
    scopeBar.createSpan({
      cls: `air-latex-bin-badge ${scopeCls}`,
      text: scopeLabel,
    });
    scopeBar.createSpan({
      cls: "air-latex-mcp-scope-meta",
      text: ui(`项目：${this.projectId}`, `Project: ${this.projectId}`),
    });

    if (!mcpOn || !canRead) {
      const warn = root.createDiv("air-latex-mcp-banner");
      warn.setText(!mcpOn
        ? ui(
            "MCP 服务尚未启用或未设置共享目录。请在 MCP 设置中开启本机或远程服务，并将包含当前项目的目录设为共享范围。",
            "MCP service is not enabled or has no shared folder configured. Open MCP Settings to enable Local or Remote access and include this project's folder."
          )
        : ui(
            `当前项目（${this.projectId}）不在 MCP 共享目录（${shareFolder}）内，Agent 无法访问此项目。请前往 MCP 设置调整共享与可写范围。`,
            `Current project (${this.projectId}) is outside the MCP shared folder (${shareFolder}), so agents cannot access it. Adjust the shared/write scope in MCP Settings.`
          ));

      new Setting(root)
        .setClass("air-dialog-actions")
        .addButton(b => b.setButtonText(ui("打开 MCP 服务设置", "Open MCP Settings")).setCta().onClick(() => {
          this.close();
          this.openMcpSettings();
        }));
      this.renderActiveLocks(root);
      return;
    }

    if (!canWrite) {
      const readonlyNote = root.createDiv("air-latex-mcp-banner");
      readonlyNote.setText(ui(
        "当前项目在 MCP 共享范围内，但未包含在可写目录中；Agent 仅可读取与检索，无法编辑或加锁。",
        "This project is readable via MCP, but outside the writable folder; agents can read and search only."
      ));
    }

    let conn: Connection = hasLocal ? "local" : "remote";
    let author = this.defaultAuthor || "agent";
    let format: ClientFormat = "json";
    const preview = root.createEl("pre", { cls: "air-latex-mcp-code" });

    const refreshPreview = () => {
      try {
        preview.setText(this.vaultMcp.clientConfig(conn, format, { project: this.projectId, author }));
      } catch (e: any) {
        preview.setText(e.message || String(e));
      }
    };

    if (hasLocal && hasRemote) {
      new Setting(root)
        .setName(ui("连接方式", "Connection"))
        .addDropdown(d => d
          .addOption("local", ui("本机 (Local)", "Local"))
          .addOption("remote", ui("远程中继 (Remote)", "Remote"))
          .setValue(conn)
          .onChange(v => { conn = v as Connection; refreshPreview(); }));
    }

    new Setting(root)
      .setName(ui("协作者 / Agent 名称 (author)", "Collaborator / Agent name (author)"))
      .setDesc(ui("用于文件锁归属与 Git 快照记录。", "Used for per-file write lock ownership and Git snapshot attribution."))
      .addText(t => t.setValue(author).onChange(v => { author = v.trim() || "agent"; refreshPreview(); }));

    new Setting(root)
      .setName(ui("配置格式", "Config format"))
      .addDropdown(d => d
        .addOption("json", "JSON (Claude Code / Cursor / AGY)")
        .addOption("toml", "TOML (Codex)")
        .setValue(format)
        .onChange(v => { format = v as ClientFormat; refreshPreview(); }));

    root.appendChild(preview);
    refreshPreview();

    const buildPromptText = () =>
      `你已接入 Obsidian AI-Reader LeafRS MCP（默认项目：${this.projectId}，作者：${author}）。请先调用 list_files 和 read_agents_md 了解项目结构与规范；修改任何 .tex 文件前务必先调用 sync_before_edit 加锁并同步，改完后调用 release_lock，并通过 compile_project 与 render_pdf_page 检查编译和排版效果。`;

    new Setting(root)
      .setClass("air-dialog-actions")
      .addButton(b => b.setButtonText(ui("复制 MCP 配置", "Copy MCP Config")).setCta().onClick(async () => {
        await navigator.clipboard.writeText(preview.getText());
        new Notice(ui("MCP 配置已复制到剪贴板", "MCP config copied to clipboard."));
      }))
      .addButton(b => b.setButtonText(ui("复制 Agent 开场提示词", "Copy Agent Prompt")).onClick(async () => {
        await navigator.clipboard.writeText(buildPromptText());
        new Notice(ui("开场提示词已复制", "Agent prompt copied."));
      }))
      .addButton(b => b.setButtonText(ui("打开 MCP 服务设置", "Open MCP Settings")).onClick(() => {
        this.close();
        this.openMcpSettings();
      }));

    this.renderActiveLocks(root);
  }

  private renderActiveLocks(root: HTMLElement) {
    const locksSection = root.createDiv("air-latex-mcp-section");
    locksSection.createDiv({
      cls: "air-latex-toolchain-title",
      text: ui("当前项目活跃文件锁", "Live Active Locks"),
    });

    const locksListEl = locksSection.createDiv("air-latex-mcp-locks");
    const manager = this.getManager();
    const renderLocks = () => {
      locksListEl.empty();
      if (!manager?.locks) {
        locksListEl.createDiv({
          cls: "setting-item-description",
          text: ui("暂无锁管理器信息。", "Lock manager unavailable."),
        });
        return;
      }
      const activeLocks = manager.locks.list(this.projectId);
      if (activeLocks.length === 0) {
        locksListEl.createDiv({
          cls: "setting-item-description",
          text: ui("当前项目没有活跃的写入锁。", "No active write locks in this project."),
        });
        return;
      }
      for (const lock of activeLocks) {
        const row = locksListEl.createDiv("air-latex-lock-row");
        const ttlText = lock.remaining_seconds >= 60
          ? `${Math.ceil(lock.remaining_seconds / 60)}m`
          : `${lock.remaining_seconds}s`;
        row.createDiv({
          cls: "air-latex-lock-info",
          text: `${lock.path} · ${lock.author} (${ttlText}${lock.intent ? ` · ${lock.intent}` : ""})`,
        });

        const unlockBtn = row.createEl("button", {
          text: ui("强制解锁", "Force Unlock"),
          cls: "mod-warning air-latex-lock-unlock",
          attr: { type: "button" },
        });
        unlockBtn.onclick = () => {
          try {
            manager.locks.release(this.projectId, this.defaultAuthor || "obsidian-user", lock.path, true);
            new Notice(ui(`已强制解锁 ${lock.path}`, `Force-unlocked ${lock.path}`));
            renderLocks();
          } catch (e: any) {
            new Notice(e?.message || String(e));
          }
        };
      }
    };
    renderLocks();
    if (manager?.locks) {
      this.unsubLocks = manager.locks.watch(() => renderLocks());
    }
  }
}

export class LatexSettingsModal extends Modal {
  constructor(
    app: App,
    private settings: LatexSettings,
    private onSave: (next: LatexSettings) => Promise<void>
  ) {
    super(app);
  }

  async onOpen() {
    this.modalEl.addClass("air-dialog", "air-latex-modal");
    this.titleEl.setText(ui("LeafRS 设置与工具链检测", "LeafRS Settings & Toolchain"));
    const root = this.contentEl;
    const draft: LatexSettings = { ...this.settings };

    const statusEl = root.createDiv("air-latex-toolchain-status");
    const refreshToolchain = async () => {
      statusEl.empty();
      statusEl.createDiv({ cls: "air-latex-toolchain-title", text: ui("本机 TeX 工具链检测", "Local TeX Toolchain") });
      const grid = statusEl.createDiv("air-latex-toolchain-grid");
      const found = await detectToolchain(draft.texBinPath);
      for (const [bin, resolved] of Object.entries(found)) {
        const badge = grid.createSpan({
          cls: "air-latex-bin-badge " + (resolved ? "is-ok" : "is-missing"),
          text: `${resolved ? "✓" : "✗"} ${bin}`,
        });
        if (resolved) badge.setAttr("title", resolved);
      }
      if (!found.pdflatex && !found.xelatex && !found.lualatex && !found.tectonic) {
        statusEl.createDiv({
          cls: "air-latex-toolchain-hint",
          text: ui(
            "未检测到 TeX 编译引擎。macOS 可通过 `brew install --cask basictex` 或 `brew install tectonic` 安装，安装后点此重新检测或在下方填入 bin 路径。",
            "No TeX engine found. On macOS, install via `brew install --cask basictex` or `brew install tectonic`, then re-check or specify the bin directory below."
          ),
        });
      }
    };
    void refreshToolchain();

    new Setting(root)
      .setName(ui("自定义 TeX bin 目录", "Custom TeX bin directory"))
      .setDesc(ui("留空则自动探测 /Library/TeX/texbin、/opt/homebrew/bin 与 PATH。", "Leave empty to auto-detect /Library/TeX/texbin, /opt/homebrew/bin, and PATH."))
      .addText(t => t.setValue(draft.texBinPath).setPlaceholder("/Library/TeX/texbin").onChange(v => { draft.texBinPath = v.trim(); }))
      .addButton(b => b.setButtonText(ui("重新检测", "Detect")).onClick(() => void refreshToolchain()));

    new Setting(root)
      .setName(ui("默认编译引擎", "Default TeX engine"))
      .addDropdown(d => d
        .addOption("pdflatex", "pdfLaTeX")
        .addOption("xelatex", "XeLaTeX")
        .addOption("lualatex", "LuaLaTeX")
        .addOption("tectonic", "Tectonic")
        .setValue(draft.defaultEngine)
        .onChange(v => { draft.defaultEngine = v as LatexEngine; }));

    new Setting(root)
      .setName(ui("协作者显示名", "Default author name"))
      .setDesc(ui("用于 Git 快照和 MCP 配置默认值。", "Used for Git snapshots and default MCP author."))
      .addText(t => t.setValue(draft.defaultAuthor).onChange(v => { draft.defaultAuthor = v.trim() || "obsidian-user"; }));

    new Setting(root)
      .setName(ui("默认开启自动编译", "Auto-compile by default"))
      .setDesc(ui("停止输入后自动触发编译（默认 700ms 防抖）。", "Automatically compile after idle typing (default 700ms debounce)."))
      .addToggle(t => t.setValue(draft.autoCompile).onChange(v => { draft.autoCompile = v; }));

    new Setting(root)
      .setClass("air-dialog-actions")
      .addButton(b => b.setButtonText(ui("保存设置", "Save Settings")).setCta().onClick(async () => {
        await this.onSave(draft);
        new Notice(ui("LeafRS 设置已保存", "LeafRS settings saved."));
        this.close();
      }));
  }
}
