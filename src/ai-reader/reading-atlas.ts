import { App, Component, Keymap, Notice, TFile, setIcon } from "obsidian";
import notebook from "./art/reading-atlas.svg";
import { homeWidgetIncludesPath, homeWidgetTitles, type HomeWidgetOptions } from "./home-widget-config";

const NS = "http://www.w3.org/2000/svg";

function element<K extends keyof SVGElementTagNameMap>(parent: SVGElement, tag: K,
    attributes: Record<string, string>, text?: string): SVGElementTagNameMap[K] {
  const child = parent.ownerDocument.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attributes)) child.setAttribute(key, value);
  if (text !== undefined) child.textContent = text;
  parent.appendChild(child);
  return child;
}

function fitLabel(text: string, ctx: CanvasRenderingContext2D | null, maxWidth: number, font: string) {
  if (!ctx) return text;
  ctx.font = font;
  if (ctx.measureText(text).width <= maxWidth) return text;
  const chars = Array.from(text);
  let low = 0, high = chars.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (ctx.measureText(chars.slice(0, mid).join("") + "…").width <= maxWidth) low = mid;
    else high = mid - 1;
  }
  return chars.slice(0, low).join("") + "…";
}

interface AtlasEntry {
  file: TFile;
  path: string;
  label: string;
}

export function recentAtlasEntries(app: App, home: TFile, folder?: string): AtlasEntry[] {
  const result: AtlasEntry[] = [];
  // The native recent list records a file when it loses focus.
  const active = app.workspace.getActiveFile();
  const paths = new Set([active?.path, ...app.workspace.getLastOpenFiles()]);
  for (const path of paths) {
    if (!path || !homeWidgetIncludesPath(path, folder)) continue;
    const file = app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile) || file === home || !["md", "pdf", "canvas"].includes(file.extension)) continue;
    const title = app.metadataCache.getFileCache(file)?.frontmatter?.title;
    const label = typeof title === "string" && title.trim() ? title.trim() : file.basename.replace(/^notes@/, "");
    result.push({file, path, label});
    if (result.length === 3) break;
  }
  return result;
}

export function mountReadingAtlas(host: HTMLElement, app: App, home: TFile, owner: Component,
    options: Pick<HomeWidgetOptions, "title" | "folder"> = {}) {
  let previous: AtlasEntry[];
  let frame: number;
  const win = host.ownerDocument.defaultView;
  const refresh = () => {
    frame = undefined;
    const next = recentAtlasEntries(app, home, options.folder);
    if (previous?.length === next.length && next.every(({file, path, label}, i) =>
      previous[i].file === file && previous[i].path === path && previous[i].label === label)) return;
    previous = next;
    renderReadingAtlas(host, app, home, next, options);
  };
  const schedule = () => {
    if (frame === undefined) frame = win.requestAnimationFrame(refresh);
  };
  refresh();
  owner.registerEvent(app.workspace.on("file-open", schedule));
  owner.registerEvent(app.vault.on("rename", schedule));
  owner.registerEvent(app.vault.on("delete", schedule));
  owner.registerEvent(app.metadataCache.on("changed", file => {
    if (previous.some(entry => entry.file === file)) schedule();
  }));
  owner.register(() => win.cancelAnimationFrame(frame));
}

/** Freeze the displayed inks into standalone sRGB colors when the user exports. */
function portableAtlas(atlas: SVGSVGElement) {
  const copy = atlas.cloneNode(true) as SVGSVGElement;
  const win = atlas.ownerDocument.defaultView;
  const canvas = atlas.ownerDocument.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d", {willReadFrequently: true});
  const colors = new Map<string, string>();
  const solid = (css: string) => {
    if (!ctx) return css;
    if (!colors.has(css)) {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
      colors.set(css, "rgb(" + [r, g, b].join(",") + ")");
    }
    return colors.get(css);
  };
  const nodes = atlas.querySelectorAll("*");
  copy.querySelectorAll("*").forEach((node, i) => {
    for (const key of ["fill", "stroke"] as const) {
      if (node.getAttribute(key)?.startsWith("var(")) {
        node.setAttribute(key, solid(win.getComputedStyle(nodes[i])[key]));
      }
    }
    node.removeAttribute("class");
  });
  copy.removeAttribute("class");
  for (const link of Array.from(copy.querySelectorAll("a"))) {
    link.querySelector("title")?.remove();
    const type = link.querySelector<SVGTextElement>("[data-format]");
    if (type) {
      type.textContent = type.dataset.format;
      type.removeAttribute("data-format");
    }
    link.replaceWith(...Array.from(link.childNodes));
  }
  const background = win.getComputedStyle(atlas.closest(".air-studio-header")).backgroundColor;
  copy.prepend(element(copy, "rect", {width: "486", height: "168", rx: "12", fill: solid(background)}));
  copy.setAttribute("width", "972");
  copy.setAttribute("height", "336");
  return new XMLSerializer().serializeToString(copy);
}

function renderReadingAtlas(host: HTMLElement, app: App, home: TFile, entries: AtlasEntry[],
    options: Pick<HomeWidgetOptions, "title" | "folder">) {
  const doc = host.ownerDocument;
  // Only bundled, author-drawn vector geometry is parsed. Vault labels enter via textContent.
  const parsed = new DOMParser().parseFromString(notebook, "image/svg+xml");
  const atlas = doc.importNode(parsed.documentElement, true) as unknown as SVGSVGElement;
  const title = options.title || homeWidgetTitles.atlas;
  atlas.setAttribute("aria-label", title);
  atlas.querySelector("title").textContent = title;
  const active = doc.activeElement;
  const focusPath = host.contains(active) ? active?.getAttribute("href") : undefined;
  const saveFocused = host.contains(active) && active?.classList.contains("air-atlas-save");
  host.empty();
  host.createDiv("air-atlas-plate").append(atlas);
  host.createDiv({cls: "air-atlas-compact-title", text: title});
  const compact = host.createDiv("air-atlas-compact-list");
  const ink = "var(--atlas-ink, #264b48)";
  const detail = "var(--atlas-muted, #506861)";
  const accent = "var(--atlas-accent, #23786d)";
  const paper = "var(--atlas-leaf, #fbf7e8)";
  atlas.setAttribute("font-family", "system-ui, sans-serif");
  atlas.setAttribute("preserveAspectRatio", "xMaxYMid meet");
  const ctx = entries.length || options.title ? doc.createElement("canvas").getContext("2d") : null;
  element(atlas, "text", {x:"241", y:"19", fill:detail, "font-size":"12", "font-weight":"600"},
    fitLabel(title, ctx, 202, "600 12px system-ui"));
  if (!entries.length) {
    const hint = options.folder ? "打开此文件夹内的笔记、PDF 或画布。" : "打开笔记、PDF 或画布后显示。";
    compact.createSpan({cls: "air-atlas-empty", text: hint});
    element(atlas, "text", {x:"241", y:"80", fill:ink, "font-size":"14"}, "还没有最近文档");
    element(atlas, "text", {x:"241", y:"102", fill:detail, "font-size":"12"}, hint);
    return;
  }

  entries.forEach(({file, label, path}, index) => {
    const y = 46 + index * 47;
    const link = element(atlas, "a", {class: "air-recent-row", href: path, "aria-label": label});
    element(link, "title", {}, path);
    element(link, "path", {class: "air-atlas-route", d: `M190 81 C208 81 202 ${y} 230 ${y}`, fill: "none",
      stroke: accent, "stroke-width": "1.15", "stroke-dasharray": index === 0 ? "none" : "2.5 3"});
    element(link, "rect", {class: "air-atlas-target", x:"219", y:String(y-16), width:"263", height:"40", rx:"6", fill:"transparent"});
    element(link, "circle", {cx:"229", cy:String(y), r:index === 0 ? "4" : "3.2", fill:index === 0 ? accent : paper, stroke:accent, "stroke-width":"1.4"});
    element(link, "text", {x:"241", y:String(y+4), fill:ink, "font-weight":"600", "font-size":"15"},
      fitLabel(label, ctx, 235, "600 15px system-ui"));
    const format = file.extension === "md" ? "Markdown" : file.extension.toUpperCase();
    const folder = file.parent?.isRoot() ? "" : file.parent?.name;
    const subtitle = folder ? format + " · " + folder : format;
    element(link, "text", {x:"241", y:String(y+20), fill:detail, "font-size":"11", "data-format":format},
      fitLabel(subtitle, ctx, 235, "11px system-ui"));
    const compactLink = compact.createEl("a", {cls: "air-atlas-compact-link", attr: {href: path, title: path}});
    compactLink.createSpan({text: label});
    compactLink.createEl("small", {text: subtitle});
    const open = (ev: MouseEvent) => {
      ev.preventDefault();
      ev.stopPropagation();
      void app.workspace.getLeaf(Keymap.isModEvent(ev)).openFile(file).catch(() => new Notice("文档打开失败"));
    };
    compactLink.onclick = link.onclick = open;
    compactLink.onauxclick = link.onauxclick = ev => { if (ev.button === 1) open(ev); };
    if (focusPath === path) {
      const visible = compactLink.getClientRects().length ? compactLink : link;
      visible.focus({preventScroll: true});
    }
  });

  const save = host.createEl("button", {cls:"air-atlas-save clickable-icon", attr:{
    type:"button", title:"保存此图到附件", "aria-label":"保存此图到附件"}});
  setIcon(save, "download");
  if (saveFocused) save.focus({preventScroll: true});
  save.onclick = async () => {
    save.disabled = true;
    try {
      const snapshot = portableAtlas(atlas);
      const path = await app.fileManager.getAvailablePathForAttachment("最近文档.svg", home.path);
      await app.vault.create(path, snapshot);
      new Notice("已保存手绘图 · " + path);
    } catch {
      new Notice("手绘图保存失败，请检查附件目录。");
    } finally { save.disabled = false; }
  };
}
