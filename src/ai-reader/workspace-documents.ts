import type { Plugin } from "obsidian";

// Plugin reloads can happen after a pop-out is already open.
export function onWorkspaceDocument(plugin: Plugin, mount: (doc: Document) => () => void) {
  const cleanup = new Map<Document, () => void>();
  const attach = (doc: Document) => {
    if (!cleanup.has(doc)) cleanup.set(doc, mount(doc));
  };
  const detach = (doc: Document) => { cleanup.get(doc)?.(); cleanup.delete(doc); };
  attach(document);
  plugin.app.workspace.iterateAllLeaves(leaf => attach(leaf.view.containerEl.ownerDocument));
  plugin.registerEvent(plugin.app.workspace.on("window-open", (_, win) => attach(win.document)));
  plugin.registerEvent(plugin.app.workspace.on("window-close", (_, win) => detach(win.document)));
  plugin.register(() => cleanup.forEach((_, doc) => detach(doc)));
}
