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

export function pdfPageBlocks(
  items: TextItem[], styles: Record<string, TextStyle>, page: number, firstId: number
): Block[] {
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
  const blocks: Block[] = [];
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
  const blocks: Block[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    if (!isCurrent()) throw new Error("已切换对话");
    try {
      const page = await doc.getPage(p);
      const tc = await page.getTextContent();
      blocks.push(...pdfPageBlocks(tc.items ?? [], tc.styles ?? {}, p, blocks.length));
    } catch {
      // Keep the text from readable pages if one page cannot be extracted.
    }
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
