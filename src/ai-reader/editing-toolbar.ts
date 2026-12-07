import { ui } from "./ui-language";
import { type Command, FileSystemAdapter, type Plugin, type PluginSettingTab, normalizePath } from "obsidian";
import { ToolbarSettingsStore } from "./toolbar-settings";

import type AIReaderPlugin from "./plugin";
import type { ReaderModel } from "../../vendor/editing-toolbar/src/ai/reader-model";
import type { WorkbenchSettings } from "./workbench-settings";

export async function loadEditingToolbar(host: Plugin & { disposed: boolean }, settings: WorkbenchSettings, reader: AIReaderPlugin) {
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
    addCommand(command: Command) {
      const custom = this.settings?.customCommands?.some(item => item.id === command.id);
      const registered = super.addCommand(command);
      if (custom) return registered;

      // Keep IDs callable by toolbar buttons and external integrations. Obsidian
      // supplies editor-context checks during registration, so retain that callback.
      const check = registered.checkCallback;
      registered.checkCallback = checking => {
        if (checking) {
          const hotkeys = this.app.hotkeyManager;
          const bound = hotkeys?.getHotkeys?.(registered.id) ?? registered.hotkeys;
          const pinned: readonly string[] = this.app.internalPlugins.getPluginById("command-palette")?.instance?.options?.pinned ?? [];
          if (!bound?.length && !pinned.includes(registered.id)) return false;
        }
        if (check) return check(checking);
        if (!checking) registered.callback?.();
        return true;
      };
      return registered;
    }

    readerModel: ReaderModel = {
      isConfigured: () => Boolean(reader.settings.baseURL.trim() && reader.settings.model.trim() && reader.settings.apiKey.trim()),
      openSettings: () => settings.openPage("reader"),
      request: async (messages, signal, maxTokens) => {
        const meta: import("../llm").UsageMeta = {};
        const text = await reader.llm.callLLMStream(messages, () => {}, undefined, meta, signal, maxTokens);
        return { text, finishReason: meta.finishReason };
      },
    };
    openHostedSettings = () => settings.openPage("toolbar");
    refreshHostedSettings = () => settings.refreshToolbarSettings();
    addSettingTab(tab: PluginSettingTab) { this.panel = tab; }
    panel?: PluginSettingTab;
    loadData() { return store.load(); }
    saveData(data: unknown) { return store.save(data); }
  }
  const toolbar = new HostedToolbar(host.app, {
    ...host.manifest, id: "editing-toolbar", name: `${host.manifest.name} · ${ui("编辑工具栏", "Editing toolbar")}`, version: "4.1.14", dir,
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
