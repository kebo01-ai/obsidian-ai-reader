import { App, Notice, Plugin, SuggestModal, TFile } from "obsidian";

type Entry = {file: TFile; label: string; line?: number; link?: string};
const openTask = /^\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[ \]\s*(.*)$/;

async function openTasks(app: App, signal: AbortSignal): Promise<Entry[]> {
  const groups = app.vault.getMarkdownFiles().map(file => ({
    file, items: app.metadataCache.getFileCache(file)?.listItems?.filter(item => item.task === " "),
  })).filter(group => group.items?.length);
  const tasks: Entry[] = [];
  let next = 0, skipped = 0;
  // Read only indexed task files, and bound concurrent reads on synced vaults.
  const read = async () => {
    while (!signal.aborted && next < groups.length) {
      const {file, items} = groups[next++];
      try {
        const lines = (await app.vault.cachedRead(file)).split(/\r?\n/);
        if (signal.aborted) return;
        for (const item of items) {
          const line = item.position.start.line, match = openTask.exec(lines[line] || "");
          if (match) tasks.push({file, line, label: match[1]});
        }
      } catch { skipped++; }
    }
  };
  await Promise.all(Array.from({length: Math.min(4, groups.length)}, read));
  if (signal.aborted) return [];
  if (skipped) new Notice("有 " + skipped + " 篇笔记暂时无法读取。");
  return tasks.sort((a,b) => a.file.path.localeCompare(b.file.path) || a.line - b.line);
}

function references(app: App, source: TFile) {
  const cache = app.metadataCache.getFileCache(source);
  const seen = new Set<string>(), entries: Entry[] = [];
  for (const ref of [...cache?.links || [], ...cache?.embeds || []]) {
    const path = ref.link.split("#", 1)[0];
    const file = path ? app.metadataCache.getFirstLinkpathDest(path, source.path) : source;
    if (file?.extension !== "md" || seen.has(ref.link)) continue;
    seen.add(ref.link);
    entries.push({file, link: ref.link, label: ref.displayText || ref.link});
  }
  return entries;
}

class ReadingPicker extends SuggestModal<Entry> {
  private controller = new AbortController();
  private entries: Promise<Entry[]>;
  constructor(app: App, private source?: TFile) {
    super(app);
    this.entries = source ? Promise.resolve(references(app, source)) : openTasks(app, this.controller.signal);
    this.setPlaceholder(source ? "选择要在浮窗编辑的引用笔记" : "按内容或笔记名查找未完成待办");
    this.emptyStateText = source ? "没有匹配的引用笔记" : "没有匹配的未完成待办";
  }
  onClose() { this.controller.abort(); super.onClose(); }
  async getSuggestions(query: string) {
    const q = query.trim().toLowerCase();
    const entries = await this.entries;
    if (!q) return entries.slice(0, this.limit);
    const matches: Entry[] = [];
    for (const entry of entries) {
      if ((entry.label + " " + entry.file.path).toLowerCase().includes(q)) matches.push(entry);
      if (matches.length >= this.limit) break;
    }
    return matches;
  }
  renderSuggestion(entry: Entry, row: HTMLElement) {
    row.createDiv({text: entry.label || "空白待办"});
    row.createEl("small", {cls: "air-navigation-location", text: entry.file.path + (entry.line == null ? "" : " · " + (entry.line + 1))});
  }
  async onChooseSuggestion(entry: Entry) {
    try {
      if (this.source) {
        await this.app.workspace.openLinkText(entry.link, this.source.path, "window", {state: {mode: "source"}, active: true});
      } else {
        const lines = (await this.app.vault.cachedRead(entry.file)).split(/\r?\n/);
        const matches = (s: string) => openTask.exec(s)?.[1] === entry.label;
        let line = entry.line;
        if (!matches(lines[line] || "")) {
          const found = lines.flatMap((s,i) => matches(s) ? [i] : []);
          if (found.length !== 1) { new Notice("待办已变更，请重新查找。"); return; }
          line = found[0];
        }
        await this.app.workspace.getLeaf("tab").openFile(entry.file, {active: true, eState: {line}});
      }
    } catch { new Notice("无法打开这条笔记，请检查文件是否仍在库中。"); }
  }
}

export function registerReadingNavigation(plugin: Plugin) {
  const app = plugin.app;
  plugin.addCommand({id: "find-open-tasks", name: "查找库中未完成待办", callback: () => {
    new ReadingPicker(app).open();
  }});
  plugin.addCommand({id: "edit-linked-note-in-window", name: "浮窗编辑本文引用的笔记", checkCallback(checking) {
    const file = app.workspace.getActiveFile();
    if (file?.extension !== "md") return false;
    if (!checking) new ReadingPicker(app, file).open();
    return true;
  }});
}
