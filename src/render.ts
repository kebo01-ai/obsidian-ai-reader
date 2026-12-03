/* Render an assistant message with Obsidian's MarkdownRenderer (Markdown + math
 * + callouts), then turn our tokens into interactive elements:
 *   [B<id>]            -> location badge (click => navigate, hover => preview)
 *   [[hl:id]] / [[note:id|c]] -> "apply highlight/note" button
 *   [[fig:id]]         -> "view figure" button
 * Directive/citation tokens are swapped for private-use placeholders BEFORE
 * rendering (so Obsidian's parser can't mangle them, e.g. [[hl:B3]] as a
 * wikilink), then replaced with real elements afterwards. */
import { App, Component, MarkdownRenderer } from "obsidian";
import { Block } from "./types";
import { figKind, indexBlocks, locLabel } from "./source";

export interface RenderCtx {
  app: App;
  component: Component;
  sourcePath: string;
  blocks: Block[];
  references?: Map<number, Block>;
  unresolvedLabel?: string;
  unresolvedQuote?: (id: number) => string | undefined;
  onNavigate: (b: Block) => void;
  onApply: (b: Block, kind: "hl" | "note", comment: string, btn: HTMLElement) => void;
  onFig: (b: Block) => void;
  onPreview?: (b: Block, ev: MouseEvent) => void;
  onPreviewOut?: () => void;
}

const PH_OPEN = "\uE000", PH_CLOSE = "\uE001";
const TOKEN_RE = /\[\[(hl|note|fig):B?(\d+)(?:\|([^\]]*))?\]\]|\[B\d+(?:\s*[,，、\-–]\s*B?\d+)*\]/g;

export interface Token { kind: "dir" | "cite"; dir?: "hl" | "note" | "fig"; id?: number; comment?: string; ids?: number[]; }

export function mapTokens(text: string, replace: (token: Token) => string): string {
  return (text || "").replace(TOKEN_RE, (m, dir, id, comment) => replace(dir
    ? {kind: "dir", dir, id: Number(id), comment: comment || ""}
    : {kind: "cite", ids: (m.match(/\d+/g) || []).map(Number)}));
}

export function maskTokens(text: string): { masked: string; tokens: Token[] } {
  const tokens: Token[] = [];
  const masked = mapTokens(text, token => {
    tokens.push(token);
    return PH_OPEN + (tokens.length - 1) + PH_CLOSE;
  });
  return { masked, tokens };
}

export async function renderAssistant(container: HTMLElement, text: string, ctx: RenderCtx): Promise<void> {
  container.empty();
  container.addClass("air-rich");
  const { masked, tokens } = maskTokens(text);

  await MarkdownRenderer.render(ctx.app, masked, container, ctx.sourcePath, ctx.component);
  if (tokens.length) swapPlaceholders(container, tokens, ctx);
}

function swapPlaceholders(root: HTMLElement, tokens: Token[], ctx: RenderCtx) {
  const byId = ctx.references ?? indexBlocks(ctx.blocks);
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const targets: Text[] = [];
  const re = new RegExp(PH_OPEN + "(\\d+)" + PH_CLOSE);
  let n: Node | null;
  while ((n = walker.nextNode())) { if (re.test((n as Text).nodeValue || "")) targets.push(n as Text); }
  for (const tn of targets) {
    const frag = doc.createDocumentFragment();
    const parts = (tn.nodeValue || "").split(new RegExp(PH_OPEN + "(\\d+)" + PH_CLOSE, "g"));
    // split keeps captured ids at odd indices
    for (let i = 0; i < parts.length; i++) {
      if (i % 2 === 0) { if (parts[i]) frag.appendChild(doc.createTextNode(parts[i])); continue; }
      const tok = tokens[Number(parts[i])];
      if (!tok) continue;
      appendToken(frag, tok, byId, ctx);
    }
    tn.parentNode && tn.parentNode.replaceChild(frag, tn);
  }
}

function appendToken(frag: DocumentFragment, tok: Token, byId: Map<number, Block>, ctx: RenderCtx) {
  const doc = (frag as any).ownerDocument || document;
  const unresolved = (id: number) => {
    const span = doc.createElement("span");
    span.className = "air-ref-unresolved";
    const quote = ctx.unresolvedQuote?.(id);
    if (quote) span.title = quote;
    span.textContent = "[B" + id + " · " + (ctx.unresolvedLabel || "引用不可用") + "]";
    frag.appendChild(span);
  };
  if (tok.kind === "cite") {
    for (const [i, id] of (tok.ids || []).entries()) {
      if (i) frag.appendChild(doc.createTextNode(" "));
      const b = byId.get(id);
      if (!b) { unresolved(id); continue; }
      const badge = doc.createElement("a");
      badge.className = "air-ref";
      badge.setAttr("role", "button");
      badge.setAttr("tabindex", "0");
      badge.textContent = locLabel(b);
      badge.onclick = (e) => { e.preventDefault(); ctx.onNavigate(b); };
      badge.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); ctx.onNavigate(b); } };
      if (ctx.onPreview) { badge.onmouseenter = (e) => ctx.onPreview!(b, e as MouseEvent); badge.onmouseleave = () => ctx.onPreviewOut && ctx.onPreviewOut(); }
      frag.appendChild(badge);
    }
    return;
  }
  const b = byId.get(tok.id as number);
  if (!b) { unresolved(tok.id!); return; }
  if (tok.dir === "fig") { frag.appendChild(makeFigButton(b, ctx, doc)); return; }
  frag.appendChild(makeApplyButton(b, tok.dir as "hl" | "note", tok.comment || "", ctx, doc));
}

function makeApplyButton(block: Block, kind: "hl" | "note", comment: string, ctx: RenderCtx, doc: Document): HTMLElement {
  const btn = doc.createElement("button");
  btn.className = "air-apply";
  btn.type = "button";
  const base = (kind === "note" ? "应用批注 " : "应用划线 ") + locLabel(block);
  btn.textContent = base;
  btn.title = (comment ? comment + "\n\n" : "") + block.text.slice(0, 160);
  btn.onclick = (e) => { e.preventDefault(); ctx.onApply(block, kind, comment, btn); };
  return btn;
}

function makeFigButton(block: Block, ctx: RenderCtx, doc: Document): HTMLElement {
  const btn = doc.createElement("a");
  btn.className = "air-apply air-figbtn";
  btn.setAttr("role", "button");
  btn.setAttr("tabindex", "0");
  btn.textContent = "解读" + figKind(block.type) + " " + locLabel(block);
  btn.title = block.type === "image" ? "结合上下文解读图片" : "读取原文并结合上下文解读";
  btn.onclick = (e) => { e.preventDefault(); ctx.onFig(block); };
  btn.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); ctx.onFig(block); } };
  return btn;
}
