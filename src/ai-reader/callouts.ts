import { App, Editor, MarkdownFileInfo, Notice, Plugin, setIcon, SuggestModal } from "obsidian";

import { validCalloutId } from "./callout-styles";
import type { EditorPreferences } from "./editor-preferences";

const types = [
  ["note", "笔记", "pencil"], ["abstract", "摘要", "clipboard-list"], ["info", "信息", "info"],
  ["tip", "技巧", "lightbulb"], ["success", "成功", "check"], ["question", "问题", "circle-help"],
  ["warning", "警告", "triangle-alert"], ["failure", "失败", "x"], ["danger", "危险", "zap"],
  ["bug", "缺陷", "bug"], ["example", "示例", "list"], ["quote", "引用", "quote"],
  ["todo", "待办", "check-circle"],
];
const header = /^(\s*(?:>\s*)+\[!)([^\]|]+)(?=[\]|])/;

class CalloutPicker extends SuggestModal<string[]> {
  constructor(app: App, private prefs: EditorPreferences, private apply: (id: string) => void) {
    super(app);
    this.setPlaceholder("选择提示块类型，或输入自定义类型");
  }
  getSuggestions(query: string) {
    const q = query.trim().toLowerCase();
    const choices = [...types];
    for (const {id, icon} of this.prefs.calloutStyles || []) {
      if (!choices.some(([known]) => known === id)) choices.push([id, "自定义类型", icon]);
    }
    const results = choices.filter(([id, label]) => id.includes(q) || label.includes(q));
    if (validCalloutId.test(q) && !choices.some(([id, label]) => id === q || label === q)) {
      results.push([q, "自定义类型", "message-square"]);
    }
    return results;
  }
  renderSuggestion([id, label, icon]: string[], row: HTMLElement) {
    row.addClass("air-callout-choice");
    setIcon(row.createSpan(), icon);
    row.createSpan({text: label});
    row.createEl("small", {text: id});
  }
  onChooseSuggestion([id]: string[]) { this.apply(id); }
}

export function registerCallouts(plugin: Plugin, prefs: EditorPreferences) {
  const choose = (editor: Editor, ctx: MarkdownFileInfo) => {
    const from = editor.getCursor("from"), to = editor.getCursor("to");
    // A selection ending at the next line's first column excludes that line.
    const last = to.ch === 0 && to.line > from.line ? to.line - 1 : to.line;
    const start = {line: from.line, ch: 0};
    const end = {line: last, ch: editor.getLine(last).length};
    const source = editor.getRange(start, end);
    const file = ctx.file;
    new CalloutPicker(plugin.app, prefs, id => {
      if (ctx.file !== file || editor.getRange(start, end) !== source) {
        new Notice("原文已更改，请重新选择要转换的行。");
        return;
      }
      if (header.test(source.split("\n", 1)[0])) {
        editor.replaceRange(source.replace(header, (_, prefix) => prefix + id), start, end);
        return;
      }
      const body = source.split("\n").map(line => "> " + line).join("\n");
      editor.replaceRange("> [!" + id + "]\n" + body, start, end);
      if (!source) editor.setCursor({line: start.line + 1, ch: 2});
    }).open();
  };
  plugin.addCommand({id: "insert-callout", name: "插入或转换提示块", editorCallback: choose});
  plugin.registerEvent(plugin.app.workspace.on("editor-menu", (menu, editor, ctx) => {
    menu.addItem(item => item.setTitle("插入或转换提示块").setIcon("message-square").onClick(() => choose(editor, ctx)));
  }));
}
