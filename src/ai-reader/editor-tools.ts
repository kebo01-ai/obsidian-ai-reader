import { App, Editor, HeadingCache, Notice, Plugin, SuggestModal, stripHeadingForLink } from "obsidian";

const colors = [
  ["pink", "粉", "#FFB8EBA6"], ["red", "红", "#FF5582A6"], ["orange", "橙", "#FFB86CA6"],
  ["yellow", "黄", "#FFF3A3A6"], ["green", "绿", "#BBFABBA6"], ["cyan", "青", "#ABF7F7A6"],
  ["blue", "蓝", "#ADCCFFA6"], ["purple", "紫", "#D2B3FFA6"], ["grey", "灰", "#CACFD9A6"],
] as const;
type Color = typeof colors[number];

export function sectionContents(headings: HeadingCache[], line: number, nextLevel: boolean): string {
  const parents: string[] = [];
  let sectionLevel = 0;
  const listedLevels: number[] = [];
  const rows: string[] = [];
  for (const {level, heading, position} of headings) {
    const target = stripHeadingForLink(heading);
    parents.length = level - 1;
    if (position.start.line <= line) {
      parents.push(target);
      sectionLevel = level;
      continue;
    }
    if (level <= sectionLevel) break;
    parents.push(target);
    if (!target || level < 2 || (nextLevel && level !== Math.max(2, sectionLevel + 1))) continue;
    while (listedLevels.length && listedLevels[listedLevels.length - 1] >= level) listedLevels.pop();
    const path = parents.filter(Boolean).join("#");
    const label = heading.replace(/[|\[\]\r\n]/g, " ").trim();
    rows.push("\t".repeat(listedLevels.length) + "- [[#" + path + "|" + label + "]]");
    listedLevels.push(level);
  }
  return rows.join("\n");
}

type Mark = {start: number; innerStart: number; innerEnd: number; end: number; manual: boolean};

// Scan <mark> spans outside fenced/inline code. Manual marks can be unwrapped;
// AI marks are preserved on full containment and protected against partial overlap.
function scanMarks(text: string): Mark[] {
  const codeRanges: [number, number][] = [];
  for (const m of text.matchAll(/(?:^|\n)[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n[ \t]*\1[ \t]*(?=\n|$)|$)|(`+)[^\n`]*?\2/g)) {
    codeRanges.push([m.index!, m.index! + m[0].length]);
  }
  const inCode = (pos: number) => codeRanges.some(([s, e]) => pos >= s && pos < e);
  const stack: {start: number; innerStart: number; manual: boolean}[] = [];
  const marks: Mark[] = [];
  for (const match of text.matchAll(/<mark\b[^>]*>|<\/mark>/gi)) {
    const tag = match[0], offset = match.index!;
    if (inCode(offset)) continue;
    if (!tag.startsWith("</")) {
      stack.push({start: offset, innerStart: offset + tag.length,
        manual: /^<mark\s+(?:style=["']background(?:-color)?:\s*#[\da-f]{3,8}\s*;?["']|class=["']hltr-[^"']+["'])\s*>$/i.test(tag)});
    } else {
      const open = stack.pop();
      if (open) marks.push({...open, innerEnd: offset, end: offset + tag.length});
    }
  }
  return marks;
}

export function editHighlight(editor: Editor, color?: Color) {
  const text = editor.getValue();
  const from = editor.posToOffset(editor.getCursor("from")), to = editor.posToOffset(editor.getCursor("to"));
  const allMarks = scanMarks(text);
  const marks = allMarks.filter(m => m.manual);
  const wrapper = color ? '<mark style="background: ' + color[2] + ';">' : "";
  const containing = marks.find(m => from === to ? (m.innerStart <= from && to <= m.innerEnd) : (m.start <= from && to <= m.end));
  if (containing) {
    const m = containing;
    editor.replaceRange(wrapper + text.slice(m.innerStart, m.innerEnd) + (color ? "</mark>" : ""),
      editor.offsetToPos(m.start), editor.offsetToPos(m.end));
    return;
  }
  if (from === to) {
    if (color) {
      editor.replaceSelection(wrapper + "</mark>");
      editor.setCursor(editor.offsetToPos(from + wrapper.length));
    } else new Notice("请将光标放进要移除的高亮。");
    return;
  }
  const inside = marks.filter(m => from <= m.start && m.end <= to);
  const partial = allMarks.some(m => m.start < to && m.end > from && !(from <= m.start && m.end <= to));
  if (partial) { new Notice("请完整选中跨越的高亮区域。"); return; }
  if (!inside.length && !color) return;
  // Work backwards so offsets remain valid when a selection contains several marks.
  const tags = inside.flatMap(m => [[m.start, m.innerStart], [m.innerEnd, m.end]]).sort((a,b) => b[0] - a[0]);
  let selected = text.slice(from, to);
  for (const [start, end] of tags) selected = selected.slice(0, start - from) + selected.slice(end - from);
  editor.replaceSelection(wrapper + selected + (color ? "</mark>" : ""));
}

class HighlightPicker extends SuggestModal<Color> {
  constructor(app: App, private editor: Editor) { super(app); this.setPlaceholder("选择高亮颜色"); }
  getSuggestions(query: string) { return colors.filter(([id, label]) => (label + "色 " + id).includes(query.trim().toLowerCase())); }
  renderSuggestion(color: Color, el: HTMLElement) {
    el.classList.add("air-color-choice");
    el.createSpan({cls: "air-color-swatch", attr: {"aria-hidden": "true"}}).style.backgroundColor = color[2];
    el.createSpan({text: color[1] + "色"});
  }
  onChooseSuggestion(color: Color) { editHighlight(this.editor, color); }
}

export function registerEditorTools(plugin: Plugin) {
  for (const nextLevel of [false, true]) {
    plugin.addCommand({id: nextLevel ? "insert-toc-next-level" : "insert-toc",
      name: nextLevel ? "插入目录（仅下一层标题）" : "插入目录（当前章节）",
      editorCallback(editor, ctx) {
        if (!ctx.file) return;
        const cursor = editor.getCursor();
        const headings = plugin.app.metadataCache.getFileCache(ctx.file)?.headings ?? [];
        const toc = sectionContents(headings, cursor.line, nextLevel);
        if (!toc) { new Notice("光标下方没有符合条件的子标题。"); return; }
        const before = cursor.ch > 0 ? "\n" : "";
        editor.replaceRange(before + toc + "\n", cursor);
      }});
  }
  const choose = (editor: Editor) => new HighlightPicker(plugin.app, editor).open();
  plugin.addCommand({id: "highlight-selection", name: "选色高亮", editorCallback: choose});
  for (const color of colors) {
    plugin.addCommand({id: "highlight-" + color[0], name: color[1] + "色高亮", editorCallback: editor => editHighlight(editor, color)});
  }
  plugin.addCommand({id: "remove-manual-highlight", name: "移除手动高亮", editorCallback: editor => editHighlight(editor)});
  plugin.registerEvent(plugin.app.workspace.on("editor-menu", (menu, editor) => {
    if (!editor.somethingSelected()) return;
    menu.addItem(i => i.setTitle("选色高亮").setIcon("highlighter").onClick(() => choose(editor)));
    menu.addItem(i => i.setTitle("移除手动高亮").setIcon("eraser").onClick(() => editHighlight(editor)));
  }));
}
