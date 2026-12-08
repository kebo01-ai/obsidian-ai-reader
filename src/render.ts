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
import { figKind, locLabel } from "./source";

export interface RenderCtx {
  app: App;
  component: Component;
  sourcePath: string;
  references: ReadonlyMap<number, Block>;
  unresolvedLabel?: string;
  unresolvedQuote?: (id: number) => string | undefined;
  onNavigate: (b: Block) => void;
  onAnnotationButton: (id: number, button: HTMLButtonElement) => void;
  onFig: (b: Block) => void;
  onPreview?: (text: string, ev: MouseEvent) => void;
  onPreviewOut?: () => void;
}

const PH_OPEN = "\uE000", PH_CLOSE = "\uE001";
const TOKEN_RE = /\[\[(hl|note|fig):B?(\d+)(?:\|([^\]]*))?\]\]|\[B\d+(?:\s*[,，、\-–]\s*B?\d+)*\]/g;

export interface Token { kind: "dir" | "cite"; dir?: "hl" | "note" | "fig"; id?: number; comment?: string; category?: string; ids?: number[]; }

export function mapTokens(text: string, replace: (token: Token) => string): string {
  return (text || "").replace(TOKEN_RE, (m, dir, id, comment, offset) => replace(dir
    ? {kind: "dir", dir, id: Number(id), comment: comment || "", category: /\b(contribution|method|result|limitation|keyterm)\b[^\[]{0,40}$/i.exec(text.slice(Math.max(0, offset - 52), offset))?.[1].toLowerCase()}
    : {kind: "cite", ids: (m.match(/\d+/g) || []).map(Number)}));
}

export function maskTokens(text: string): { masked: string; tokens: Token[] } {
  const tokens: Token[] = [];
  const safe = (text || "").replace(/[\uE000\uE001]/g, "");
  const masked = mapTokens(safe, token => {
    tokens.push(token);
    return PH_OPEN + (tokens.length - 1) + PH_CLOSE;
  });
  return { masked, tokens };
}

export interface AnnotationSuggestion { comments: string[]; category?: string; }

export async function renderAssistant(container: HTMLElement, text: string, ctx: RenderCtx) {
  container.empty();
  container.addClass("air-rich");
  const { masked, tokens } = maskTokens(text);

  const suggestions = new Map<number, AnnotationSuggestion>();
  for (const t of tokens) {
    if (t.dir !== "hl" && t.dir !== "note") continue;
    const item = suggestions.get(t.id!) ?? { comments: [] };
    const comment = t.comment?.trim();
    if (t.dir === "note" && comment && !item.comments.includes(comment)) item.comments.push(comment);
    item.category ??= t.category;
    suggestions.set(t.id!, item);
  }
  await MarkdownRenderer.render(ctx.app, masked, container, ctx.sourcePath, ctx.component);
  if (tokens.length) swapPlaceholders(container, tokens, ctx, suggestions);
  return suggestions;
}

function swapPlaceholders(root: HTMLElement, tokens: Token[], ctx: RenderCtx, suggestions: Map<number, AnnotationSuggestion>) {
  const seen = new Set<number>();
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
      if (tok.kind === "cite") {
        const ids = [...tok.ids!];
        while (i + 2 < parts.length && /^[ \t]*$/.test(parts[i + 1])) {
          const next = tokens[Number(parts[i + 2])];
          if (next?.kind !== "cite") break;
          ids.push(...next.ids!);
          i += 2;
        }
        appendToken(frag, {kind: "cite", ids}, ctx);
      } else if (tok.dir === "fig" || !seen.has(tok.id!)) {
        appendToken(frag, tok, ctx, suggestions.get(tok.id!));
        if (tok.dir !== "fig") seen.add(tok.id!);
      }
    }
    tn.parentNode && tn.parentNode.replaceChild(frag, tn);
  }
}

function appendToken(frag: DocumentFragment, tok: Token, ctx: RenderCtx, suggestion?: AnnotationSuggestion) {
  const doc = frag.ownerDocument;
  const unresolved = (id: number) => {
    const span = doc.createElement("span");
    span.className = "air-ref-unresolved";
    const quote = ctx.unresolvedQuote?.(id);
    if (quote) span.title = quote;
    span.textContent = "[B" + id + " · " + (ctx.unresolvedLabel || "引用不可用") + "]";
    frag.appendChild(span);
  };
  if (tok.kind === "cite") {
    const groups = new Map<string, number[]>();
    for (const id of new Set(tok.ids)) {
      const block = ctx.references.get(id);
      const key = block?.page != null ? "p" + block.page : "b" + id;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(id);
    }
    for (const [i, ids] of Array.from(groups.values()).entries()) {
      const id = ids[0];
      if (i) frag.appendChild(doc.createTextNode(" "));
      const b = ctx.references.get(id);
      if (!b) { unresolved(id); continue; }
      const badge = doc.createElement("a");
      badge.className = "air-ref";
      badge.setAttr("role", "button");
      badge.setAttr("tabindex", "0");
      const preview = ids.map(id => ctx.references.get(id)!.text.slice(0, ids.length > 1 ? 180 : 600)).join("\n\n");
      badge.textContent = locLabel(b) + (ids.length > 1 ? " ×" + ids.length : "");
      badge.setAttr("aria-label", locLabel(b) + " · " + preview);
      badge.title = preview;
      badge.onclick = (e) => { e.preventDefault(); ctx.onNavigate(b); };
      badge.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); ctx.onNavigate(b); } };
      if (ctx.onPreview) { badge.onmouseenter = (e) => ctx.onPreview!(preview, e as MouseEvent); badge.onmouseleave = () => ctx.onPreviewOut && ctx.onPreviewOut(); }
      frag.appendChild(badge);
    }
    return;
  }
  const b = ctx.references.get(tok.id!);
  if (!b) { unresolved(tok.id!); return; }
  if (tok.dir === "fig") { frag.appendChild(makeFigButton(b, ctx, doc)); return; }
  const wrapper = doc.createElement("span");
  wrapper.className = "air-annotation";
  const btn = doc.createElement("button");
  btn.className = "air-apply";
  btn.type = "button";
  const comment = suggestion!.comments.join("\n\n");
  btn.textContent = (comment ? "应用批注 " : "应用划线 ") + locLabel(b);
  btn.title = (comment ? comment + "\n\n" : "") + b.text.slice(0, 160);
  const excerpt = doc.createElement("span");
  excerpt.className = "air-annotation-excerpt";
  excerpt.textContent = b.text.slice(0, 160);
  btn.setAttribute("aria-description", excerpt.textContent);
  wrapper.append(btn, excerpt);
  frag.appendChild(wrapper);
  ctx.onAnnotationButton(tok.id!, btn);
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
