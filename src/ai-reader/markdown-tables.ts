import { App, Editor, MarkdownFileInfo, Plugin } from "obsidian";

const actions = {
  format: "整理当前 Markdown 表格",
  ascending: "按当前列升序排列",
  descending: "按当前列降序排列",
  left: "将当前列左移",
  right: "将当前列右移",
  up: "将当前数据行上移",
  down: "将当前数据行下移",
};
type Action = keyof typeof actions;
const collator = new Intl.Collator(undefined, {numeric: true, sensitivity: "base"});

function tableAtCursor(app: App, editor: Editor, ctx: MarkdownFileInfo) {
  if (!ctx.file) return;
  const line = editor.getCursor().line;
  const section = app.metadataCache.getFileCache(ctx.file)?.sections?.find(s =>
    s.type === "table" && s.position.start.line <= line && line <= s.position.end.line);
  if (!section) return;
  const start = section.position.start.line, end = section.position.end.line;
  if (start + 1 > end || end >= editor.lineCount()) return;
  // Recheck editor text while Obsidian's Markdown index catches up with edits.
  if (!/^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/.test(editor.getLine(start + 1))) return;
  return {start, end};
}

function editTable(editor: Editor, start: number, end: number, action: Action) {
  const from = {line: start, ch: 0}, to = {line: end, ch: editor.getLine(end).length};
  const original = editor.getRange(from, to);
  const lines = original.split("\n");
  if (lines.some(l => !l.includes("|") || /^\s*(?:>|\x60{3}|~{3})/.test(l))) return;
  // Load the formatting and calculation engine on the first table action.
  const {completeTable, defaultOptions, Focus, formatTable, moveColumn, moveRow, Point, readTable, Table}:
    typeof import("@tgrosinger/md-advanced-tables") = require("@tgrosinger/md-advanced-tables");
  const cursor = editor.getCursor();
  // The engine measures cell offsets from the leading pipe, which GFM makes optional.
  const addPipe = (s: string) => /^\s*\|/.test(s) ? s : "|" + s;
  const normalized = lines.map(addPipe);
  const parsed = readTable(normalized, defaultOptions);
  if (!parsed.getDelimiterRow()) return;
  const row = cursor.line - start;
  const focus = parsed.focusOfPosition(new Point(row, cursor.ch + normalized[row].length - lines[row].length), 0);
  if (!focus) return;
  let table = completeTable(parsed, defaultOptions).table;
  let col = Math.max(0, Math.min(table.getWidth() - 1, focus.column)), targetRow = row;
  if (action === "left" || action === "right") {
    const destination = col + (action === "left" ? -1 : 1);
    if (destination < 0 || destination >= table.getWidth()) return;
    table = moveColumn(table, col, destination);
    col = destination;
  } else if (action === "up" || action === "down") {
    targetRow = row + (action === "up" ? -1 : 1);
    if (row < 2 || targetRow < 2 || targetRow >= table.getHeight()) return;
    table = moveRow(table, row, targetRow);
  } else if (action === "ascending" || action === "descending") {
    const rows = table.getRows(), data = rows.slice(2);
    const value = (r: typeof rows[number]) => r.getCellAt(col)?.content || "";
    const sign = action === "ascending" ? 1 : -1;
    const numeric = data.every(r => /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value(r)));
    data.sort((a, b) => sign * (numeric ? Number(value(a)) - Number(value(b)) : collator.compare(value(a), value(b))));
    if (row >= 2) targetRow = 2 + data.indexOf(rows[row]);
    table = new Table([...rows.slice(0, 2), ...data]);
  }
  const formatted = formatTable(table, defaultOptions).table;
  const text = formatted.toLines().join("\n");
  if (text === original) return;
  const pos = formatted.positionOfFocus(new Focus(targetRow, col, focus.offset), start);
  editor.transaction({changes: [{from, to, text}], selection: pos ? {from: {line: pos.row, ch: pos.column}} : undefined});
}

export function registerMarkdownTables(plugin: Plugin) {
  for (const action of Object.keys(actions) as Action[]) {
    plugin.addCommand({id: "table-" + action, name: actions[action], editorCheckCallback(checking, editor, ctx) {
      const bounds = tableAtCursor(plugin.app, editor, ctx);
      if (!bounds) return false;
      if (!checking) editTable(editor, bounds.start, bounds.end, action);
      return true;
    }});
  }
  plugin.registerEvent(plugin.app.workspace.on("editor-menu", (menu, editor, ctx) => {
    if (tableAtCursor(plugin.app, editor, ctx)) menu.addItem(i => i.setTitle(actions.format).setIcon("table")
      .onClick(() => {
        const bounds = tableAtCursor(plugin.app, editor, ctx);
        if (bounds) editTable(editor, bounds.start, bounds.end, "format");
      }));
  }));
}
