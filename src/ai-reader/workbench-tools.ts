import { App, FuzzySuggestModal, type FuzzyMatch, Notice, SuggestModal, TFile, renderMatches, setIcon } from "obsidian";
import { BlinkMode } from "shared/types/blink";
import type MakeMDPlugin from "../main";
import { FILE_TREE_VIEW_TYPE } from "../makemd/adapters/obsidian/ui/navigator/viewTypes";
import { openHomepage } from "./homepage";
import { homeWidgetTitles } from "./home-widget-config";
import { NewLatexProjectModal } from "./latex/modals";

type Collection = "document" | "base" | "drawing";

export class WorkbenchFilePicker extends FuzzySuggestModal<TFile> {
  private files: TFile[];

  constructor(app: App, collection: Collection, private choose: (file: TFile) => void, except?: TFile) {
    super(app);
    const filters = {
      document: (f: TFile) => ["md", "pdf"].includes(f.extension.toLowerCase()),
      base: (f: TFile) => f.extension === "base",
      drawing: (f: TFile) => f.extension === "canvas" || f.extension === "excalidraw" ||
        (f.extension === "md" && (f.name.endsWith(".excalidraw.md") ||
          app.metadataCache.getFileCache(f)?.frontmatter?.["excalidraw-plugin"] != null)),
    };
    this.files = app.vault.getFiles().filter(f => f !== except && filters[collection](f));
    this.modalEl.addClass("air-file-picker");
    this.setPlaceholder({document: "选择笔记或 PDF…", base: "搜索数据库…", drawing: "搜索 Canvas 或 Excalidraw 图板…"}[collection]);
    this.emptyStateText = {document: "没有匹配的文档", base: "没有匹配的 .base 数据库", drawing: "没有匹配的图板"}[collection];
  }
  getItems() { return this.files; }
  getItemText(file: TFile) { return file.path; }
  renderSuggestion({item, match}: FuzzyMatch<TFile>, el: HTMLElement) {
    const row = el.createDiv("air-history-row");
    const icon = item.extension === "base" ? "table-2" : item.extension.toLowerCase() === "pdf" ? "book-open" : "file";
    setIcon(row.createSpan("air-history-glyph"), icon);
    const text = row.createDiv("air-history-lines");
    const start = item.path.length - item.name.length;
    const titleMatches = match.matches.filter(([, end]) => end > start)
      .map(([a, b]): [number, number] => [Math.max(0, a - start), b - start]);
    renderMatches(text.createSpan("air-history-name"), item.name, titleMatches);
    const folder = item.parent?.path || "/";
    renderMatches(text.createSpan("air-history-source"), folder,
      match.matches.filter(([a]) => a < start - 1).map(([a, b]) => [a, Math.min(b, start - 1)]));
  }
  onChooseItem(file: TFile) { this.choose(file); }
}

interface Tool { label: string; detail: string; icon: string; run: () => unknown }

const widgetNames = { ...homeWidgetTitles, pins: "置顶网址", base: "Bases 数据库", desk: "本机资料与 MCP", mcp: "MCP 状态" };
type WidgetChoice = keyof typeof widgetNames;

class HomeWidgetPicker extends FuzzySuggestModal<WidgetChoice> {
  constructor(app: App, private note: TFile) {
    super(app);
    this.setPlaceholder("将小组件追加到「" + note.basename + "」末尾…");
  }
  getItems() { return Object.keys(widgetNames) as WidgetChoice[]; }
  getItemText(kind: WidgetChoice) { return widgetNames[kind]; }
  onChooseItem(kind: WidgetChoice) {
    if (kind === "base") {
      new WorkbenchFilePicker(this.app, "base", file => {
        void this.append("!" + this.app.fileManager.generateMarkdownLink(file, this.note.path));
      }).open();
      return;
    }
    const body = kind === "pins" ? "<!-- ai-reader:pins -->\n<!-- /ai-reader:pins -->" : kind;
    void this.append(["```ai-reader-home", body, "```"].join("\n"));
  }
  private async append(markdown: string) {
    try {
      await this.app.vault.process(this.note, current => {
        const eol = current.includes("\r\n") ? "\r\n" : "\n";
        const gap = !current || current.endsWith(eol + eol) ? "" : current.endsWith(eol) ? eol : eol + eol;
        return current + gap + markdown.replace(/\n/g, eol) + eol;
      });
      new Notice("已添加至「" + this.note.basename + "」末尾");
    } catch { new Notice("写入小组件失败，请检查笔记是否仍然可用"); }
  }
}

class WorkbenchTools extends SuggestModal<Tool> {
  constructor(private host: MakeMDPlugin) {
    super(host.app);
    this.modalEl.addClass("air-tools-picker");
    this.setPlaceholder("搜索工作台工具…");
    this.emptyStateText = "没有匹配的工具";
  }

  getSuggestions(input: string) {
    const {workspace, fileManager} = this.app;
    const active = workspace.getActiveFile();
    const browse = (kind: Collection) => new WorkbenchFilePicker(this.app, kind,
      file => { void workspace.getLeaf("tab").openFile(file).catch(() => new Notice("文件打开失败")); }).open();
    const tools: Tool[] = [
      {label: "新建笔记", detail: "写作", icon: "square-pen", run: async () => {
        const folder = fileManager.getNewFileParent(active?.path ?? "");
        const file = await fileManager.createNewMarkdownFile(folder, "未命名");
        await workspace.getLeaf("tab").openFile(file);
      }},
      {label: "浏览空间", detail: "Spaces", icon: "folders", run: async () => {
        if (!this.host.superstate.settings.navigatorEnabled) {
          this.host.quickOpen(this.host.superstate, BlinkMode.OpenSpaces, path => {
            void this.host.openPath(workspace.getLeaf("tab"), path).catch(() => new Notice("空间打开失败"));
          });
          return;
        }
        await this.host.openFileTreeLeaf(false);
        const leaf = workspace.getLeavesOfType(FILE_TREE_VIEW_TYPE)[0];
        if (leaf) await workspace.revealLeaf(leaf);
      }},
      {label: "打开数据库", detail: "Bases", icon: "table-2", run: () => browse("base")},
      {label: "打开图板", detail: "Canvas · Excalidraw", icon: "shapes", run: () => browse("drawing")},
      {label: "打开 LeafRS", detail: "LaTeX 论文协作", icon: "file-code-2", run: () => void this.host.openLatexStudio()},
      {label: "新建 / 导入 LeafRS 项目", detail: "LaTeX 模板 · .zip", icon: "folder-plus", run: () => {
        if (!this.host.latexManager) { new Notice("LeafRS 仅支持桌面本地 Vault。"); return; }
        new NewLatexProjectModal(this.app, this.host.latexManager, proj => {
          void this.host.openLatexStudio(proj.id, proj.main_file);
        }).open();
      }},
      {label: "回到首页", detail: "工作空间", icon: "house", run: () => openHomepage(this.host)},
    ];
    if (active?.extension === "md") tools.push({label: "添加首页小组件", detail: active.basename, icon: "panels-top-left",
      run: () => new HomeWidgetPicker(this.app, active).open()});
    const reader = this.host.aiReader;
    if (reader?.conversations) {
      const file = active && ["md", "pdf"].includes(active.extension.toLowerCase()) ? active : undefined;
      tools.push({label: file ? "问当前文档" : "打开 AI 对话", detail: file?.basename ?? "AI 助手", icon: "messages-square", run: () => reader.activateView(file)},
        {label: "对话历史", detail: "AI 助手", icon: "history", run: () => reader.openHistory()});
    }
    const query = input.trim().toLowerCase();
    return tools.filter(t => (t.label + " " + t.detail).toLowerCase().includes(query));
  }

  renderSuggestion(tool: Tool, el: HTMLElement) {
    const row = el.createDiv("air-tool-row");
    setIcon(row.createSpan("air-tool-icon"), tool.icon);
    row.createSpan({cls: "air-tool-name", text: tool.label});
    row.createEl("small", {text: tool.detail});
  }
  async onChooseSuggestion(tool: Tool) {
    try { await tool.run(); } catch { new Notice("无法执行「" + tool.label + "」"); }
  }
}

export function openWorkbenchTools(host: MakeMDPlugin) { new WorkbenchTools(host).open(); }

export function registerWorkbenchTools(host: MakeMDPlugin) {
  const open = () => openWorkbenchTools(host);
  host.addCommand({id: "workbench-tools", name: "打开工作台工具", callback: open});
  host.addCommand({id: "add-home-widget", name: "添加首页小组件", checkCallback: checking => {
    const file = host.app.workspace.getActiveFile();
    if (file?.extension !== "md") return false;
    if (!checking) new HomeWidgetPicker(host.app, file).open();
    return true;
  }});
  host.addRibbonIcon("panels-top-left", "工作台工具", open);
}
