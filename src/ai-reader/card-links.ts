import { App, ButtonComponent, Editor, EditorPosition, MarkdownFileInfo, Notice, Plugin, parseYaml, setIcon } from "obsidian";
import { assertSafePublicUrl, httpText } from "../net";

interface Card { url: string; title: string; description?: string; host?: string; favicon?: string; image?: string; }

function webUrl(value: unknown, base?: string): string | undefined {
  if (typeof value !== "string" || !value.trim()) return;
  try {
    const url = new URL(value, base);
    if (url.protocol === "http:" || url.protocol === "https:") return url.href;
  } catch { /* Malformed URLs are not navigable. */ }
}

function imageSrc(app: App, source: string, value: string, base: string) {
  if (!value || typeof value !== "string") return;
  const wiki = /^!?\[\[(.+?)\]\]$/.exec(value);
  if (wiki) {
    const file = app.metadataCache.getFirstLinkpathDest(wiki[1].split("|")[0], source);
    return file && app.vault.getResourcePath(file);
  }
  return webUrl(value, base);
}

export function renderCard(app: App, source: string, el: HTMLElement, path: string) {
  let data: Card;
  try { data = parseYaml(source.replace(/^\t+/gm, tabs => " ".repeat(tabs.length))); }
  catch { el.createSpan({text: "链接卡片的 YAML 格式有误。"}); return; }
  const url = webUrl(data?.url);
  if (!url || !data?.title) { el.createSpan({text: "链接卡片需要有效的网址和标题。"}); return; }

  const card = el.createDiv("air-link-card");
  const header = card.createDiv("air-card-header");
  const host = header.createDiv("air-card-host");
  const siteIcon = host.createSpan({cls: "air-card-site-icon", attr: {"aria-hidden": "true"}});
  setIcon(siteIcon, "globe");
  function addImage(parent: HTMLElement, value: string, cls: string) {
    const src = imageSrc(app, path, value, url);
    if (src) {
      const img = parent.createEl("img", {cls, attr: {alt: "", loading: "lazy", referrerpolicy: "no-referrer"}});
      img.onerror = () => img.remove();
      img.src = src;
    }
  }
  addImage(siteIcon, data.favicon, "air-card-favicon");
  host.createSpan({text: String(data.host || new URL(url).hostname)});
  new ButtonComponent(header).setIcon("copy").setClass("air-card-copy").setTooltip("复制网址").onClick(async () => {
    try { await el.ownerDocument.defaultView.navigator.clipboard.writeText(url); new Notice("网址已复制"); }
    catch { new Notice("无法写入剪贴板"); }
  });
  const link = card.createEl("a", {href: url, cls: "air-card-target"});
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  const body = link.createDiv("air-card-text");
  body.createEl("strong", {cls: "air-card-title", text: String(data.title)});
  if (data.description) body.createDiv({cls: "air-card-desc", text: String(data.description)});
  addImage(link, data.image, "air-card-thumbnail");
}

function inputUrl(text: string) {
  const raw = text.trim();
  const link = /^\[[^\]]*\]\(([^\s]+)\)$/.exec(raw);
  let value = (link?.[1] || raw).replace(/^<(.+)>$/, "$1");
  if (/^www\./i.test(value)) value = "https://" + value;
  if (/\s/.test(value) || !/^https?:\/\//i.test(value)) return;
  return webUrl(value);
}

const MAX_CARD_HTML = 2 * 1024 * 1024;

async function fetchCard(url: string, requirePublic = false): Promise<string> {
  if (requirePublic) await assertSafePublicUrl(url);
  const res = await httpText(url, { method: "GET" }, { timeoutMs: 10000, retries: 0 });
  if (!res.ok) throw Error("HTTP " + res.status);
  const ctype = (res.headers && (res.headers["content-type"] || res.headers["Content-Type"])) || "";
  if (ctype && !/(?:text\/html|application\/xhtml\+xml)/i.test(ctype)) throw Error("非网页内容");
  const html = res.text.length > MAX_CARD_HTML ? res.text.slice(0, MAX_CARD_HTML) : res.text;
  const doc = new DOMParser().parseFromString(html, "text/html");
  const meta = (selector: string) => doc.querySelector(selector)?.getAttribute("content")?.trim();
  const title = meta('meta[property="og:title"]') || doc.querySelector("title")?.textContent.trim();
  if (!title) throw Error("网页没有标题");
  const base = webUrl(doc.querySelector("base[href]")?.getAttribute("href"), url) || url;
  const data: Card = {url, title, description: meta('meta[property="og:description"]') || meta('meta[name="description"]'),
    host: new URL(url).hostname, favicon: webUrl(doc.querySelector('link[rel~="icon"]')?.getAttribute("href"), base),
    image: webUrl(meta('meta[property="og:image"]'), base)};
  const fields = Object.entries(data).filter(([,v]) => v).map(([k,v]) => k + ": " + JSON.stringify(v));
  return ["```cardlink", ...fields, "```"].join("\n");
}

type Target = {from: EditorPosition; to: EditorPosition; text: string};
function selection(editor: Editor): Target {
  return {from: editor.getCursor("from"), to: editor.getCursor("to"), text: editor.getSelection()};
}
function urlTarget(editor: Editor): Target | undefined {
  const selected = selection(editor);
  if (selected.text) return selected;
  const {line, ch} = selected.from;
  for (const m of editor.getLine(line).matchAll(/\[[^\]]*\]\(\S+?\)(?=\s|$)|\S+/g)) {
    if (m.index! <= ch && ch <= m.index! + m[0].length) {
      return {from: {line, ch: m.index!}, to: {line, ch: m.index! + m[0].length}, text: m[0]};
    }
  }
}

function urlsIn(text: string) {
  const single = inputUrl(text);
  if (single) return [single];
  const tokens = text.trim().match(/\[[^\]]+\]\(\S+\)|\S+/g) || [];
  const urls = tokens.map(inputUrl);
  return urls.every(Boolean) ? urls : [];
}

async function enhance(editor: Editor, info: MarkdownFileInfo, target: Target, urls: string[], requirePublic = false) {
  const file = info.file, original = editor.getValue();
  try {
    const cards: string[] = [];
    for (const url of urls) cards.push(await fetchCard(url, requirePublic));
    if (info.file !== file || editor.getValue() !== original) { new Notice("文档已更改，原链接已保留。"); return; }
    const before = target.from.ch > 0 ? "\n" : "";
    editor.replaceRange(before + cards.join("\n\n") + "\n", target.from, target.to);
  } catch { new Notice("无法获取网页信息，已保留原文。"); }
}

function canEnhancePaste(text: string) {
  const url = inputUrl(text);
  return url && !/\.(?:png|jpe?g|gif|webp|svg|bmp|avif|ico)$/i.test(new URL(url).pathname) ? url : undefined;
}
function paste(editor: Editor, info: MarkdownFileInfo, text: string, autoPaste = false) {
  if (!text) return;
  const from = editor.getCursor("from");
  editor.replaceSelection(text);
  const to = editor.getCursor("to");
  const url = canEnhancePaste(text);
  if (url && navigator.onLine !== false) {
    void enhance(editor, info, {from, to, text}, [url], autoPaste);
  }
}

export function registerCardLinks(plugin: Plugin, options: {cardMenu: boolean; cardAutoPaste: boolean}) {
  plugin.registerMarkdownCodeBlockProcessor("cardlink", (source, el, ctx) => renderCard(plugin.app, source, el, ctx.sourcePath));
  async function clipboard(editor: Editor, info: MarkdownFileInfo) {
    const original = editor.getValue(), file = info.file, target = selection(editor);
    try {
      const text = await navigator.clipboard.readText();
      const current = selection(editor);
      if (file === info.file && original === editor.getValue() &&
          editor.posToOffset(target.from) === editor.posToOffset(current.from) && target.text === current.text) paste(editor, info, text);
    } catch { new Notice("无法读取剪贴板"); }
  }
  function convert(editor: Editor, info: MarkdownFileInfo) {
    const target = urlTarget(editor);
    const urls = target && urlsIn(target.text);
    if (urls?.length) return enhance(editor, info, target, urls);
    new Notice("请选中网址，或将光标放在网址上。");
  }
  plugin.addCommand({id: "paste-link-card", name: "粘贴为链接卡片", editorCallback: clipboard});
  plugin.addCommand({id: "convert-link-card", name: "将网址转换为链接卡片", editorCallback: convert,
    hotkeys: [{modifiers: ["Mod", "Shift"], key: "e"}]});
  plugin.registerEvent(plugin.app.workspace.on("editor-menu", (menu, editor, info) => {
    if (!options.cardMenu) return;
    menu.addItem(i => i.setTitle("粘贴为链接卡片").setIcon("clipboard-paste").onClick(() => clipboard(editor, info)));
    if (urlsIn(urlTarget(editor)?.text || "").length)
      menu.addItem(i => i.setTitle("将网址转换为链接卡片").setIcon("link").onClick(() => convert(editor, info)));
  }));
  plugin.registerEvent(plugin.app.workspace.on("editor-paste", (evt, editor, info) => {
    if (!options.cardAutoPaste || evt.defaultPrevented || evt.clipboardData?.files.length || navigator.onLine === false) return;
    const text = evt.clipboardData?.getData("text/plain") || "";
    if (!canEnhancePaste(text)) return;
    evt.preventDefault();
    paste(editor, info, text, true);
  }));
}
