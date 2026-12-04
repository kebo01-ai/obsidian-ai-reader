import { App, Plugin, Setting } from "obsidian";

const palettes = { graphite: "石墨灰", accent: "跟随 Obsidian 强调色", indigo: "墨水蓝", amber: "琥珀棕", jade: "青玉绿（原配色）" };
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
  new Setting(parent).setName("工作台配色")
    .setDesc("调整手绘书、首页和活动图表。使用 Reading Atlas 时，窗口和侧栏也会跟随。")
    .addDropdown(dropdown => dropdown.addOptions(palettes).setValue(selected(app)).onChange(value => {
      if (app.saveLocalStorage) app.saveLocalStorage(key, value);
      else localStorage.setItem(legacyKey(app), value);
      applyToWindows(app, value);
    }));
}
