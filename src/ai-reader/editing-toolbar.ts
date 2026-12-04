import { FileSystemAdapter, type Plugin, type PluginSettingTab, normalizePath } from "obsidian";
import { ToolbarSettingsStore } from "./toolbar-settings";

import type { WorkbenchSettings } from "./workbench-settings";

export async function loadEditingToolbar(host: Plugin & { disposed: boolean }, settings: WorkbenchSettings) {
  if (host.app.plugins.enabledPlugins.has("editing-toolbar")) return;
  const vault = host.app.vault;
  const adapter = vault.adapter;
  if (!(adapter instanceof FileSystemAdapter)) return;
  const dir = host.manifest.dir ?? `${vault.configDir}/plugins/${host.manifest.id}`;
  const store = new ToolbarSettingsStore(
    adapter.getFullPath(normalizePath(dir + "/editing-toolbar.json")),
    adapter.getFullPath(normalizePath(vault.configDir + "/plugins/editing-toolbar/data.json")),
  );
  const { default: Toolbar } = await import("../../vendor/editing-toolbar");
  if (host.disposed) return;

  // Keep the existing command IDs for menus, shortcuts and external callers.
  // Only the parent plugin is installed in the community plugin registry.
  class HostedToolbar extends Toolbar {
    openHostedSettings = () => settings.openPage("toolbar");
    refreshHostedSettings = () => settings.refreshToolbarSettings();
    addSettingTab(tab: PluginSettingTab) { this.panel = tab; }
    panel?: PluginSettingTab;
    loadData() { return store.load(); }
    saveData(data: unknown) { return store.save(data); }
  }
  const toolbar = new HostedToolbar(host.app, {
    ...host.manifest, id: "editing-toolbar", name: `${host.manifest.name} · 编辑工具栏`, version: "4.1.14", dir,
  });
  host.register(() => toolbar.unload());
  try {
    await toolbar.load();
    if (!host.disposed && toolbar.panel) settings.attachToolbar(toolbar.panel);
  } catch (error) {
    toolbar.unload();
    throw error;
  }
}
