import { ui } from "./ui-language";
import { App, Plugin, Setting } from "obsidian";

const palettes = { graphite: ui("石墨灰", "Graphite"), accent: ui("跟随 Obsidian 强调色", "Obsidian accent"), indigo: ui("墨水蓝", "Ink blue"), amber: ui("琥珀棕", "Amber"), jade: ui("青玉绿（原配色）", "Jade (original)") };
const key = "ai-reader:palette";

function legacyKey(app: App) {
  return key + ":" + app.vault.adapter.getResourcePath(app.vault.configDir);
}

function selected(app: App): string {
  const value = app.loadLocalStorage ? app.loadLocalStorage(key) : localStorage.getItem(legacyKey(app));
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(palettes, value) ? value : "graphite";
}

function applyToWindows(app: App, value?: string) {
  const docs = new Set([document]);
  app.workspace.iterateAllLeaves(leaf => { docs.add(leaf.getContainer().doc); });
  for (const doc of docs) {
    if (value) doc.body.dataset.airPalette = value;
    else delete doc.body.dataset.airPalette;
  }
}

export function registerWorkbenchPalette(plugin: Plugin) {
  const {app} = plugin;
  applyToWindows(app, selected(app));
  plugin.registerEvent(app.workspace.on("window-open", (_, win) => {
    win.document.body.dataset.airPalette = selected(app);
  }));
  plugin.register(() => applyToWindows(app));
}

export function addPaletteSetting(parent: HTMLElement, app: App) {
  new Setting(parent).setName(ui("工作台配色", "Workbench palette"))
    .setDesc(ui("调整手绘书、首页和活动图表。使用 Reading Atlas 时，窗口和侧栏也会跟随。", "Colors for the illustrated book, homepage and activity charts. Reading Atlas also applies them to the window and sidebar."))
    .addDropdown(dropdown => dropdown.addOptions(palettes).setValue(selected(app)).onChange(value => {
      if (app.saveLocalStorage) app.saveLocalStorage(key, value);
      else localStorage.setItem(legacyKey(app), value);
      applyToWindows(app, value);
    }));
}
