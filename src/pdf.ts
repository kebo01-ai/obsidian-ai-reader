/* Read text and its positions from the open Obsidian PDF.js viewer. */
import { loadPdfJs, type FileView, type View } from "obsidian";
import { createHash } from "crypto";
import { Block, PdfQuad } from "./types";
import { splitSentences } from "./source";

interface TextItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
  dir: string;
  fontName: string;
  hasEOL: boolean;
}

interface TextStyle { ascent?: number; descent?: number; vertical?: boolean; }
type TextRun = { start: number; end: number; item: TextItem };

export function isPdfView(view: any): boolean {
  return view?.getViewType?.() === "pdf";
}

function pdfViewerOf(view: any) {
  const viewer = view?.viewer?.child?.pdfViewer;
  return viewer?.pdfViewer ?? viewer;
}

function runQuad(item: TextItem, from: number, to: number, style?: TextStyle): PdfQuad | null {
  if (style?.vertical || !item.transform || !(item.width > 0 && item.height > 0)) return null;
  const [a, b, c, d, x, y] = item.transform;
  const advance = Math.hypot(a, b);
  const vertical = Math.hypot(c, d);
  if (!advance || !vertical) return null;
  const dx = a / advance * item.width, dy = b / advance * item.width;
  const vx = c / vertical * item.height, vy = d / vertical * item.height;
  const top = style?.ascent ?? (style?.descent != null ? 1 + style.descent : 0.8);
  const bottom = top - 1;
  const rtl = item.dir === "rtl";
  const left = (rtl ? item.str.length - to : from) / item.str.length;
  const right = (rtl ? item.str.length - from : to) / item.str.length;
  const point = (h: number, v: number) => [x + dx * h + vx * v, y + dy * h + vy * v] as const;
  // PDF text markup uses the corner order used by Acrobat and PDF.js.
  const quad: PdfQuad = [...point(left, top), ...point(right, top), ...point(left, bottom), ...point(right, bottom)];
  return quad.every(Number.isFinite) ? quad : null;
}

export interface PdfBlock extends Block {
  level?: 1 | 2 | 3;
}

const NAMED_SECTION_RE = /^(?:abstract|introduction|background|related\s+work|preliminaries|problem\s+(?:statement|formulation|definition)|methodology|methods?|approach|model|architecture|experiments?|experimental\s+(?:setup|results?)|results?|evaluation|analysis|ablation(?:\s+stud(?:y|ies))?|discussion|limitations?|conclusion|conclusions|summary|future\s+work|acknowledg(?:e)?ments?|references|bibliography|ethics\s+statement|broader\s+impact|reproducibility(?:\s+statement)?|摘要|引言|绪论|背景|相关工作|方法|模型|实验|实验结果|结果|结果与分析|讨论|局限性|结论|总结|致谢|参考文献|附录)\s*$/i;
const APPENDIX_RE = /^appendix(?:\s+[A-Z0-9]+(?:\.\d+)*)?(?:\s*(?:[:.\-–—]\s*|\s+)\S.*)?$/i;
const CAPTION_RE = /^(?:figure|fig\.|table|tab\.|algorithm|listing|图|表)\s*\d+/i;
const NUMBERED_SECTION_RE = /^(\d+(?:\.\d+)*)(\.?)\s+([^\s].*)$/;
const ROMAN_SECTION_RE = /^([IVX]{1,4})\.\s+([A-Z\u4e00-\u9fff].*)$/;
const CJK_SECTION_RE = /^([一二三四五六七八九十]+、|第[一二三四五六七八九十\d]+[章节部分])\s*\S/;

function itemFontSize(item: TextItem): number {
  if (item.height > 0 && Number.isFinite(item.height)) return item.height;
  if (Array.isArray(item.transform) && item.transform.length >= 4) {
    const v = Math.hypot(item.transform[2], item.transform[3]);
    if (v > 0 && Number.isFinite(v)) return v;
    const h = Math.hypot(item.transform[0], item.transform[1]);
    if (h > 0 && Number.isFinite(h)) return h;
  }
  return 0;
}

function medianFontSize(items: TextItem[]): number {
  const counts = new Map<number, number>();
  let total = 0;
  for (const item of items) {
    if (typeof item.str !== "string") continue;
    const len = item.str.replace(/\s+/g, "").length;
    if (!len) continue;
    const sz = itemFontSize(item);
    if (!(sz > 0)) continue;
    const bucket = Math.round(sz * 10) / 10;
    counts.set(bucket, (counts.get(bucket) ?? 0) + len);
    total += len;
  }
  if (!total) return 0;
  const sorted = Array.from(counts.entries()).sort((a, b) => a[0] - b[0]);
  const half = total / 2;
  let acc = 0;
  for (const [sz, cnt] of sorted) {
    acc += cnt;
    if (acc >= half) return sz;
  }
  return sorted[sorted.length - 1][0];
}

function groupVisualLines(items: TextItem[]): TextItem[][] {
  const lines: TextItem[][] = [];
  let cur: TextItem[] = [];
  let prevY: number | null = null;
  let prevSize = 0;

  for (const item of items) {
    if (typeof item.str !== "string") continue;
    const hasText = item.str.trim().length > 0;
    const curY = Array.isArray(item.transform) && Number.isFinite(item.transform[5]) ? item.transform[5] : null;
    const curSize = itemFontSize(item);
    if (hasText && cur.length > 0 && prevY !== null && curY !== null) {
      const threshold = Math.max(prevSize, curSize, 6) * 0.6;
      if (Math.abs(curY - prevY) > threshold) {
        lines.push(cur);
        cur = [];
        prevY = null;
        prevSize = 0;
      }
    }
    cur.push(item);
    if (hasText) {
      if (curY !== null) prevY = curY;
      if (curSize > 0) prevSize = curSize;
    }
    if (item.hasEOL) {
      lines.push(cur);
      cur = [];
      prevY = null;
      prevSize = 0;
    }
  }
  if (cur.length > 0) lines.push(cur);
  return lines;
}

function classifyHeading(lineText: string, lineFontSize: number, medianBody: number): 1 | 2 | 3 | null {
  const t = lineText.trim();
  if (t.length < 2 || t.length > 140) return null;
  if (/^[-\s\d./()]+$/.test(t)) return null;
  if (CAPTION_RE.test(t)) return null;

  const ratio = medianBody > 0 && lineFontSize > 0 ? lineFontSize / medianBody : 1;
  const endsWithSentencePunct = /[.。!?！？;；,，]$/.test(t);

  if (NAMED_SECTION_RE.test(t) && ratio >= 0.95) return 1;

  if (APPENDIX_RE.test(t) && t.length <= 100 && !endsWithSentencePunct && ratio >= 0.95) {
    const subMatch = t.match(/^appendix\s+[A-Z0-9]+((?:\.\d+)+)/i);
    if (subMatch) {
      const depth = subMatch[1].split(".").length;
      return depth >= 3 ? 3 : 2;
    }
    return 1;
  }

  const numMatch = t.match(NUMBERED_SECTION_RE);
  if (numMatch && !endsWithSentencePunct && t.length <= 100 && ratio >= 0.95) {
    const [, numStr, trailingDot, rest] = numMatch;
    const parts = numStr.split(".");
    const firstNum = Number(parts[0]);
    const words = rest.split(/\s+/).length;
    const startsUpperOrCjk = /^[A-Z\u4e00-\u9fff]/.test(rest);
    const isMultiLevel = parts.length >= 2;
    if (firstNum >= 1 && firstNum <= 99 && startsUpperOrCjk && words <= 12) {
      if (isMultiLevel || !trailingDot || words <= 8 || ratio >= 1.05) {
        if (parts.length >= 3) return 3;
        if (parts.length === 2) return 2;
        return 1;
      }
    }
  }

  if ((ROMAN_SECTION_RE.test(t) || CJK_SECTION_RE.test(t)) && !endsWithSentencePunct && t.length <= 80 && ratio >= 0.95) {
    return 1;
  }

  if (medianBody > 0 && ratio >= 1.18) {
    if (endsWithSentencePunct && ratio < 1.35) return null;
    if (/[,;，；]$/.test(t)) return null;
    if (ratio >= 1.45) return 1;
    if (ratio >= 1.25) return 2;
    return 3;
  }

  return null;
}

function emitParagraphBlocks(
  items: TextItem[], styles: Record<string, TextStyle>, page: number, firstId: number
): PdfBlock[] {
  let text = "";
  const runs: TextRun[] = [];
  for (const item of items) {
    if (typeof item.str !== "string") continue;
    const start = text.length;
    text += item.str;
    runs.push({ start, end: text.length, item });
    text += item.hasEOL ? "\n" : " ";
  }
  const offsets: number[] = [];
  const normalized = text.replace(/[ \t]+|[^ \t]+/g, (part, from: number) => {
    if (/^[ \t]/.test(part)) { offsets.push(from); return " "; }
    for (let i = 0; i < part.length; i++) offsets.push(from + i);
    return part;
  });
  const blocks: PdfBlock[] = [];
  let firstRun = 0;
  // Preserve the sentence boundaries/IDs used in existing chat histories.
  for (const sentence of splitSentences(normalized)) {
    const raw = sentence.text.trim();
    if (!raw) continue;
    const from = sentence.start + sentence.text.length - sentence.text.trimStart().length;
    const start = offsets[from];
    const end = offsets[from + raw.length - 1] + 1;
    const pdfQuads: PdfQuad[] = [];
    while (firstRun < runs.length && runs[firstRun].end <= start) firstRun++;
    for (let i = firstRun; i < runs.length && runs[i].start < end; i++) {
      const run = runs[i];
      const overlap = text.slice(Math.max(start, run.start), Math.min(end, run.end));
      const trimmed = overlap.trim();
      if (!trimmed) continue;
      const from = Math.max(start, run.start) - run.start + overlap.length - overlap.trimStart().length;
      const quad = runQuad(run.item, from, from + trimmed.length, styles[run.item.fontName]);
      if (quad) pdfQuads.push(quad);
    }
    const sentenceText = raw.replace(/\s+/g, " ");
    blocks.push({
      id: firstId + blocks.length, type: "paragraph", page, pageLabel: String(page), pdfQuads,
      text: sentenceText.length > 2000 ? sentenceText.slice(0, 2000) + "…" : sentenceText,
    });
  }
  return blocks;
}

function emitHeadingBlock(
  lineItems: TextItem[], styles: Record<string, TextStyle>, page: number, id: number, level: 1 | 2 | 3
): PdfBlock | null {
  const pdfQuads: PdfQuad[] = [];
  const parts: string[] = [];
  for (const item of lineItems) {
    if (typeof item.str !== "string") continue;
    const trimmed = item.str.trim();
    if (!trimmed) continue;
    parts.push(trimmed);
    const lead = item.str.length - item.str.trimStart().length;
    const quad = runQuad(item, lead, lead + trimmed.length, styles[item.fontName]);
    if (quad) pdfQuads.push(quad);
  }
  const headingText = parts.join(" ").replace(/\s+/g, " ").trim();
  if (!headingText) return null;
  return {
    id, type: "heading", level, page, pageLabel: String(page), pdfQuads,
    text: headingText.length > 2000 ? headingText.slice(0, 2000) + "…" : headingText,
  };
}

export function pdfPageBlocks(
  items: TextItem[], styles: Record<string, TextStyle>, page: number, firstId: number, bodyFontSize?: number
): PdfBlock[] {
  const median = bodyFontSize && bodyFontSize > 0 ? bodyFontSize : medianFontSize(items);
  const visualLines = groupVisualLines(items);
  const blocks: PdfBlock[] = [];
  let paraBuffer: TextItem[] = [];

  const flushParagraphs = () => {
    if (!paraBuffer.length) return;
    blocks.push(...emitParagraphBlocks(paraBuffer, styles, page, firstId + blocks.length));
    paraBuffer = [];
  };

  for (const lineItems of visualLines) {
    const lineText = lineItems.map((it) => it.str).join(" ").replace(/\s+/g, " ").trim();
    if (!lineText) {
      paraBuffer.push(...lineItems);
      continue;
    }
    const lineSize = medianFontSize(lineItems);
    const level = classifyHeading(lineText, lineSize, median);
    if (level != null) {
      flushParagraphs();
      const hb = emitHeadingBlock(lineItems, styles, page, firstId + blocks.length, level);
      if (hb) blocks.push(hb);
    } else {
      paraBuffer.push(...lineItems);
    }
  }
  flushParagraphs();
  return blocks;
}

export function pdfDigest(bytes: ArrayBuffer | Uint8Array): string {
  return createHash("sha256").update(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).digest("hex");
}

export async function extractPdfBlocks(view: View | undefined, isCurrent: () => boolean,
  readFile: () => Promise<{blocks: Block[]; digest: string}>) {
  if (!isCurrent()) throw new Error("已切换对话");
  const doc = pdfViewerOf(view)?.pdfDocument;
  // A leaf may exist before its PDF.js viewer has attached.
  if (!doc?.getPage) return readFile();
  return readPdfDocument(doc, pdfDigest(await doc.getData()), isCurrent);
}

/** A resumed chat may have no open viewer for its source PDF. */
export async function extractStoredPdf(bytes: ArrayBuffer, isCurrent: () => boolean) {
  const digest = pdfDigest(bytes);
  const pdfjs = await loadPdfJs();
  const task = pdfjs.getDocument({data: new Uint8Array(bytes), isEvalSupported: false});
  try { return await readPdfDocument(await task.promise, digest, isCurrent); }
  finally { await task.destroy(); }
}

async function readPdfDocument(doc: any, digest: string, isCurrent: () => boolean) {
  const pages: { page: number; items: TextItem[]; styles: Record<string, TextStyle> }[] = [];
  const allItems: TextItem[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    if (!isCurrent()) throw new Error("已切换对话");
    try {
      const page = await doc.getPage(p);
      const tc = await page.getTextContent();
      const items: TextItem[] = tc.items ?? [];
      pages.push({ page: p, items, styles: tc.styles ?? {} });
      allItems.push(...items);
    } catch {
      // Keep the text from readable pages if one page cannot be extracted.
    }
  }
  const docBodyFontSize = medianFontSize(allItems);
  const blocks: Block[] = [];
  for (const { page, items, styles } of pages) {
    blocks.push(...pdfPageBlocks(items, styles, page, blocks.length, docBodyFontSize));
  }
  if (!blocks.length) throw new Error("该 PDF 没有可提取的文本（可能是扫描件）。");
  return { blocks, digest };
}

export function pdfGoToPage(view: any, page: number) {
  const viewer = pdfViewerOf(view);
  if (viewer?.pdfDocument) viewer.currentPageNumber = page;
}

// Capture only glyphs in the selected range; page containers and marked-content spans
// may also have client rects covering entire lines or pages.
export function pdfSelectionMarkup(view: FileView, range: Range) {
  const viewer = pdfViewerOf(view);
  const pdf = viewer?.pdfDocument;
  const file = view.file;
  if (!pdf || !file || !view.containerEl.contains(range.commonAncestorContainer)) throw Error("PDF 选区已变化，请重新选文。");
  const pageAt = (node: Node) => Number((node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>(".page[data-page-number]")?.dataset.pageNumber);
  const first = pageAt(range.startContainer), last = pageAt(range.endContainer);
  if (!first || !last || first > last) throw Error("无法定位选区所在页。");
  const blocks: Block[] = [];
  for (let page = first; page <= last; page++) {
    const pageView = viewer.getPageView(page - 1);
    const layer: HTMLElement = pageView?.div?.querySelector(".textLayer");
    const canvas: HTMLElement = pageView?.div?.querySelector(".canvasWrapper");
    const viewport = pageView?.viewport;
    if (!layer || !canvas || !viewport) throw Error("请等选中页面加载后再划线。");
    const bounds = canvas.getBoundingClientRect();
    if (!bounds.width || !bounds.height) throw Error("无法定位 PDF 页面。");
    const point = (x: number, y: number): [number,number] => viewport.convertToPdfPoint(
      (x - bounds.left) * viewport.width / bounds.width, (y - bounds.top) * viewport.height / bounds.height);
    const quads: PdfQuad[] = [];
    const text: string[] = [];
    const walker = layer.ownerDocument.createTreeWalker(layer, 4 /* SHOW_TEXT */);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!range.intersectsNode(node)) continue;
      const part = layer.ownerDocument.createRange();
      part.selectNodeContents(node);
      if (node === range.startContainer) part.setStart(node, range.startOffset);
      if (node === range.endContainer) part.setEnd(node, range.endOffset);
      const selected = part.toString();
      if (!selected.trim()) continue;
      text.push(selected);
      for (const r of Array.from(part.getClientRects())) {
        if (r.width && r.height) quads.push([...point(r.left,r.top), ...point(r.right,r.top),
          ...point(r.left,r.bottom), ...point(r.right,r.bottom)]);
      }
    }
    if (quads.length) blocks.push({id: page, type: "paragraph", text: text.join(" "), page, pageLabel: String(page), pdfQuads: quads});
  }
  if (!blocks.length) throw Error("没有可划线的 PDF 文本。");
  return {file, pdf, blocks};
}
