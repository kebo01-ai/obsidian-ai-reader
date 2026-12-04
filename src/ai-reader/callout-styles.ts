import { App, ColorComponent, getIcon, Modal, Notice, Plugin, Setting } from "obsidian";
import type { EditorPreferences } from "./editor-preferences";

import { onWorkspaceDocument } from "./workspace-documents";

export type CalloutStyle = { id: string; color: string; icon: string };
export const validCalloutId = /^[\p{L}\p{N}][\p{L}\p{N}_-]*$/u;

function validStyle(style: CalloutStyle) {
  return style && validCalloutId.test(style.id) && /^#[a-f\d]{6}$/i.test(style.color) &&
    /^[a-z][a-z0-9-]*$/.test(style.icon);
}

class CalloutStyleModal extends Modal {
  constructor(app: App, private prefs: EditorPreferences, private change: (id: string, style?: CalloutStyle) => Promise<void>) {
    super(app);
  }
  onOpen() {
    this.modalEl.addClass("air-dialog");
    this.titleEl.setText("管理提示块样式");
    let id: HTMLInputElement, icon: HTMLInputElement, color: ColorComponent;
    const existing = this.prefs.calloutStyles || [];
    const select = (value: string) => {
      const style = existing.find(s => s.id === value);
      id.value = value;
      color.setValue(style?.color || "#477da5");
      icon.value = style?.icon || "message-square";
    };
    new Setting(this.contentEl).setName("类型").setDesc("使用笔记里 [!type] 的类型名，例如 research。")
      .addText(t => { id = t.inputEl; t.setPlaceholder("research").onChange(value => {
        if (existing.some(s => s.id === value)) select(value);
      }); });
    if (existing.length) {
      new Setting(this.contentEl).setName("已保存的样式").addDropdown(d => {
        d.addOption("", "选择类型");
        for (const style of existing) d.addOption(style.id, style.id);
        d.onChange(select);
      });
    }
    new Setting(this.contentEl).setName("颜色").addColorPicker(p => { color = p; });
    new Setting(this.contentEl).setName("图标").setDesc("Obsidian 图标名，例如 book-open。")
      .addText(t => { icon = t.inputEl; });
    select("");
    const submit = async (remove: boolean) => {
      const key = id.value.trim().toLowerCase(), style = {id: key, color: color.getValue(), icon: icon.value.trim()};
      if (!validCalloutId.test(key)) { new Notice("请输入有效的提示块类型。"); return; }
      if (!remove && (!validStyle(style) || !getIcon(style.icon))) { new Notice("请检查颜色和图标名。"); return; }
      if (remove && !existing.some(s => s.id === key)) { new Notice("这个类型没有已保存的样式。"); return; }
      try {
        await this.change(key, remove ? undefined : style);
        this.close();
      } catch { new Notice("保存失败，请重试。"); }
    };
    new Setting(this.contentEl)
      .addButton(b => b.setButtonText("移除样式").onClick(() => submit(true)))
      .addButton(b => b.setButtonText("保存样式").setCta().onClick(() => submit(false)));
  }
  onClose() { this.contentEl.empty(); }
}

export function registerCalloutStyles(plugin: Plugin, prefs: EditorPreferences, save: () => Promise<void>) {
  const sheets = new Set<HTMLStyleElement>();
  const styles = () => (prefs.calloutStyles || []).filter(validStyle).map(({id, color, icon}) => {
    const rgb = [1,3,5].map(at => parseInt(color.slice(at, at + 2), 16)).join(", ");
    return '.callout[data-callout="' + id + '"] { --callout-color: ' + rgb + '; --callout-icon: ' + icon + '; }';
  }).join("\n");
  onWorkspaceDocument(plugin, doc => {
    const sheet = doc.createElement("style");
    sheet.textContent = styles();
    doc.head.appendChild(sheet);
    sheets.add(sheet);
    return () => { sheet.remove(); sheets.delete(sheet); };
  });
  plugin.addCommand({id: "manage-callout-styles", name: "管理提示块样式", callback: () => {
    new CalloutStyleModal(plugin.app, prefs, async (id, style) => {
      const previous = prefs.calloutStyles;
      const next = (previous || []).filter(s => s.id !== id);
      if (style) next.push(style);
      prefs.calloutStyles = next;
      try { await save(); }
      catch (error) { if (prefs.calloutStyles === next) prefs.calloutStyles = previous; throw error; }
      const css = styles();
      sheets.forEach(sheet => { sheet.textContent = css; });
    }).open();
  }});
}
