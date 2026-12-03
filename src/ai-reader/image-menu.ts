import { App, FileView, Menu, Notice, Plugin, TFile } from "obsidian";

import { saveWebpCopy } from "./image-conversion";
import { onWorkspaceDocument } from "./workspace-documents";

const imageExtension = /^(?:avif|bmp|gif|ico|jpe?g|png|svg|webp)$/i;
type ImageSource = {file: TFile} | {url: string};

// Match the adapter's own URL prefix. Resource URLs contain cache parameters and
// sometimes escaped #, %, or spaces in the actual attachment filename.
function imageSource(app: App, image: HTMLImageElement, sourcePath: string): ImageSource | null {
  const src = image.currentSrc || image.getAttribute("src") || "";
  if (!src) return null;
  try {
    const url = new URL(src);
    const base = new URL(".", app.vault.adapter.getResourcePath("ai-reader-resource.png"));
    if (base.protocol === url.protocol && base.host === url.host && url.pathname.startsWith(base.pathname)) {
      const path = decodeURIComponent(url.pathname.slice(base.pathname.length));
      const file = app.vault.getAbstractFileByPath(path);
      if (file instanceof TFile) return {file};
    }
    if (/^https?:$/.test(url.protocol)) return {url: url.href};
    if (/^(?:data|blob):$/.test(url.protocol)) return null;
  } catch { /* A relative source may still be a vault link. */ }
  const link = image.closest(".internal-embed")?.getAttribute("src") || src;
  const file = app.metadataCache.getFirstLinkpathDest(link, sourcePath);
  return file instanceof TFile ? {file} : null;
}

function addImageActions(app: App, menu: Menu, source: ImageSource, sourcePath: string, doc: Document) {
  const local = "file" in source ? source.file : null;
  const url = "url" in source ? source.url :
    "obsidian://open?vault=" + encodeURIComponent(app.vault.getName()) + "&file=" + encodeURIComponent(source.file.path);
  const copy = async (value: string) => {
    try {
      await doc.defaultView.navigator.clipboard.writeText(value);
      new Notice("图片链接已复制。", 1600);
    } catch { new Notice("无法写入剪贴板。"); }
  };
  menu.addItem(i => i.setTitle("复制图片来源链接").setIcon("link").onClick(() => copy(url)));
  menu.addItem(i => i.setTitle("复制 Markdown 图片嵌入").setIcon("image").onClick(() => {
    const link = local ? app.fileManager.generateMarkdownLink(local, sourcePath) : "[](<" + url + ">)";
    return copy(link.startsWith("!") ? link : "!" + link);
  }));
  if (local && /^(?:jpe?g|png)$/i.test(local.extension)) {
    menu.addItem(i => i.setTitle("保存压缩的 WebP 副本").setIcon("file-image").onClick(async () => {
      try { await saveWebpCopy(app, local, doc); }
      catch { new Notice("无法转换图片，请检查附件和写入权限。"); }
    }));
  }
  if (local) menu.addItem(i => i.setTitle("在新标签页打开图片").setIcon("square-arrow-out-up-right")
    .onClick(() => app.workspace.getLeaf("tab").openFile(local)));
}

export function registerImageMenu(plugin: Plugin) {
  const app = plugin.app;
  onWorkspaceDocument(plugin, doc => {
    const listener = (e: MouseEvent) => {
      // Element checks must work in Obsidian pop-out windows as well.
      const image = e.target as HTMLImageElement;
      if (image?.tagName !== "IMG" || !image.closest(".markdown-rendered, .markdown-source-view, .image-container")) return;
      let sourcePath = "";
      app.workspace.iterateAllLeaves(leaf => {
        if (leaf.view instanceof FileView && leaf.view.containerEl.contains(image)) sourcePath = leaf.view.file?.path || "";
      });
      const source = imageSource(app, image, sourcePath);
      if (!source) return;
      // Obsidian 1.6+ shares this menu with other plugins and the host.
      e.preventDefault();
      const menu = typeof Menu.forEvent === "function" ? Menu.forEvent(e) : new Menu();
      addImageActions(app, menu, source, sourcePath, doc);
      menu.showAtMouseEvent(e);
    };
    doc.addEventListener("contextmenu", listener, true);
    return () => doc.removeEventListener("contextmenu", listener, true);
  });
  plugin.registerEvent(app.workspace.on("file-menu", (menu, file, _source, leaf) => {
    if (!(file instanceof TFile) || !imageExtension.test(file.extension)) return;
    addImageActions(app, menu, {file}, app.workspace.getActiveFile()?.path || "", leaf?.view.containerEl.ownerDocument || document);
  }));
}
