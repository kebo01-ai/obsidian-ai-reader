import { App, MarkdownPostProcessorContext, Modal, Notice, setIcon, TFile } from "obsidian";
import {
  HomeWidgetKind, HomeWidgetOptions, homeWidgetTitles, normalizeWidgetFolder, serializeHomeWidget,
} from "./home-widget-config";

type Section = {lineStart: number; lineEnd: number};
type Fence = {start: number; end: number; prefix: string};
const changed = "小组件的位置或内容已变更，请重新打开编辑器。";

function unquote(line: string, depth: number) {
  for (let i = 0; i < depth; i++) {
    const marker = /^ {0,3}>[ \t]?/.exec(line);
    if (!marker) return null;
    line = line.slice(marker[0].length);
  }
  return line;
}

// Only used while editing. Skip other fenced examples, including longer Markdown fences.
function matchingFences(lines: string[], source: string): Fence[] {
  const matches: Fence[] = [];
  const expected = source.replace(/\r\n/g, "\n");
  let i = 0;
  if (lines[0].trim() === "---") {
    i = lines.findIndex((line, n) => n > 0 && /^(---|\.\.\.)\s*$/.test(line));
    if (i < 0) return matches;
    i++;
  }
  while (i < lines.length) {
    const start = i++;
    const open = /^((?:(?: {0,3}>[ \t]?)+)? {0,3})(`{3,}|~{3,})(.*)$/.exec(lines[start].replace(/\r$/, ""));
    if (!open || (open[2][0] === "`" && open[3].includes("`"))) continue;
    const [, prefix, marker, language] = open;
    const depth = prefix.split(">").length - 1;
    const indent = unquote(prefix, depth).length;
    const isWidget = language.trim() === "ai-reader-home";
    const body: string[] = [];
    while (i < lines.length) {
      const content = unquote(lines[i].replace(/\r$/, ""), depth);
      if (content === null) break;
      const end = i++;
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(content);
      if (close && close[1][0] === marker[0] && close[1].length >= marker.length) {
        if (isWidget) {
          const actual = body.join("\n");
          if (actual === expected || actual + "\n" === expected) matches.push({start, end, prefix});
        }
        break;
      }
      if (isWidget) body.push(content.slice(Math.min(indent, content.length - content.trimStart().length)));
    }
  }
  return matches;
}

/** Locate a rendered block at dialog-open time, then update only that block against the latest note. */
export function prepareHomeWidgetEdit(note: string, source: string, section?: Section | null) {
  const original = note.split("\n");
  const matches = matchingFences(original, source);
  const scoped = section ? matches.filter(block => block.start <= section.lineEnd && block.end >= section.lineStart) : matches;
  if (scoped.length !== 1) {
    throw new Error(scoped.length ? "有多个相同的小组件，请在 Markdown 中为它们设置不同的内容。" : changed);
  }
  const block = scoped[0];
  return (current: string, replacement: string) => {
    const lines = current.split("\n");
    if (current !== note) {
      // A matching body at a different position may be a different widget.
      // Revalidate the original section, including its enclosing fence context.
      const candidates = matchingFences(lines, source);
      if (matches.length !== 1 || candidates.length !== 1 ||
          candidates[0].start !== block.start || candidates[0].end !== block.end ||
          lines.slice(block.start, block.end + 1).some((line, i) => line !== original[block.start + i])) {
        throw new Error(changed);
      }
    }
    const cr = lines[block.start].endsWith("\r") ? "\r" : "";
    const body = replacement.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
    return [...lines.slice(0, block.start + 1), ...body.map(line => block.prefix + line + cr), ...lines.slice(block.end)].join("\n");
  };
}

let folderListId = 0;

class WidgetEditor extends Modal {
  constructor(app: App, private file: TFile, private kind: HomeWidgetKind, private options: HomeWidgetOptions,
    private applyEdit: ReturnType<typeof prepareHomeWidgetEdit>) { super(app); }

  onOpen() {
    const {kind, options} = this;
    this.titleEl.setText("编辑" + homeWidgetTitles[kind]);
    const form = this.contentEl.createEl("form", {cls: "air-widget-form"});
    const field = (name: string, value: string, placeholder: string) => {
      const label = form.createEl("label", {cls: "air-widget-field"});
      label.createSpan({text: name});
      const input = label.createEl("input", {attr: {type: "text", placeholder}});
      input.value = value;
      return input;
    };
    const title = field("标题", options.title ?? "", homeWidgetTitles[kind]);
    const subtitle = kind === "studio" ? field("副标题", options.subtitle ?? "", "可留空") : undefined;
    const folder = field("数据源文件夹", options.folder ?? "", "全部文件夹");
    const datalist = form.createEl("datalist");
    datalist.id = "air-widget-folders-" + ++folderListId;
    folder.setAttribute("list", datalist.id);
    let paths: string[];
    const suggest = () => {
      paths ??= (this.app.vault.getAllFolders?.(false) ??
        this.app.vault.getAllLoadedFiles().filter(f => f.parent && "children" in f)).map(f => f.path);
      const query = folder.value.trim().toLowerCase();
      datalist.replaceChildren();
      for (const path of paths) {
        if (path.toLowerCase().includes(query)) datalist.createEl("option", {value: path});
        if (datalist.childElementCount >= 32) break;
      }
    };
    folder.onfocus = suggest;
    folder.oninput = suggest;

    const toggle = (label: string, enabled: boolean) => {
      const row = form.createEl("label", {cls: "air-widget-toggle"});
      const input = row.createEl("input", {attr: {type: "checkbox"}});
      input.checked = enabled;
      row.createSpan({text: label});
      return input;
    };
    const atlas = kind === "studio" ? toggle("显示最近打开", options.atlas !== false) : undefined;
    const pulse = kind === "studio" ? toggle("显示知识脉冲", options.pulse !== false) : undefined;
    const status = form.createDiv({cls: "air-widget-error", attr: {role: "alert"}});
    const actions = form.createDiv("modal-button-container");
    actions.createEl("button", {text: "取消", attr: {type: "button"}}).onclick = () => this.close();
    const save = actions.createEl("button", {text: "保存", cls: "mod-cta", attr: {type: "submit"}});
    form.onsubmit = async event => {
      event.preventDefault();
      if (save.disabled) return;
      save.disabled = true;
      try {
        const next: HomeWidgetOptions = {title: title.value.trim() || undefined, folder: normalizeWidgetFolder(folder.value) || undefined};
        if (kind === "studio") {
          next.subtitle = subtitle.value.trim() || undefined;
          next.atlas = atlas.checked ? undefined : false;
          next.pulse = pulse.checked ? undefined : false;
        }
        const body = serializeHomeWidget(kind, next);
        if (body !== serializeHomeWidget(kind, options)) {
          await this.app.vault.process(this.file, current => this.applyEdit(current, body));
        }
        this.close();
      } catch (error) {
        status.setText(error.message);
      } finally { save.disabled = false; }
    };
    title.focus();
  }
}

export function addHomeWidgetEditButton(parent: HTMLElement, app: App, file: TFile, ctx: MarkdownPostProcessorContext,
  source: string, kind: HomeWidgetKind, options: HomeWidgetOptions, sectionEl: HTMLElement = parent) {
  const label = "编辑" + homeWidgetTitles[kind];
  const button = parent.createEl("button", {cls: "air-widget-edit clickable-icon", attr: {type: "button", title: label, "aria-label": label}});
  setIcon(button, "pencil");
  button.onmousedown = event => event.stopPropagation();
  button.onclick = async event => {
    event.stopPropagation();
    button.disabled = true;
    try {
      const note = await app.vault.read(file);
      const target = prepareHomeWidgetEdit(note, source, ctx.getSectionInfo(sectionEl));
      new WidgetEditor(app, file, kind, options, target).open();
    } catch (error) { new Notice(error.message); }
    finally { button.disabled = false; }
  };
  return button;
}
