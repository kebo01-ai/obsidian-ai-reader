import type { TFile, Vault } from "obsidian";
import { randomUUID } from "crypto";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRef, PDFSignature, PDFString } from "pdf-lib";
import { ApplyItem, colorForCategory, HILITE_COLOR } from "./annotate";
import type { AppliedAnnotation } from "./types";
import { pdfDigest } from "./pdf";

interface Revision { mtime: number; size: number; }
export interface PdfSource { file: TFile; digest: string; }

const NAME = PDFName.of("NM");
const QUADS = PDFName.of("QuadPoints");
const CONTENTS = PDFName.of("Contents");
const PREFIX = "obsidian-ai-reader:";

function sameRevision(a: Revision | null, b: Revision): boolean {
  return a?.mtime === b.mtime && a.size === b.size;
}

function annotationText(annot: PDFDict, key: PDFName): string {
  const value = annot.lookup(key);
  return value instanceof PDFHexString || value instanceof PDFString ? value.decodeText() : "";
}

export function addPdfAnnotations(doc: PDFDocument, items: ApplyItem[]): AppliedAnnotation[] {
  const applied: AppliedAnnotation[] = [];
  for (const { block, category, color = colorForCategory(category), comment = "" } of items) {
    if (!block.page || block.page < 1 || block.page > doc.getPageCount() || !block.pdfQuads?.length) throw new Error("找不到这段文字在 PDF 上的位置。");
    const page = doc.getPage(block.page - 1);
    const coords = block.pdfQuads.flat();
    const note = comment.trim();
    const existing = page.node.Annots()?.asArray().some((entry) => {
      const annot = doc.context.lookup(entry);
      if (!(annot instanceof PDFDict) || !annotationText(annot, NAME).startsWith(PREFIX)
          || annotationText(annot, CONTENTS) !== note) return false;
      const quads = annot.lookupMaybe(QUADS, PDFArray);
      return quads?.size() === coords.length
        && coords.every((n, i) => Math.abs(n - (quads.lookupMaybe(i, PDFNumber)?.asNumber() ?? NaN)) < 0.01);
    });
    if (existing) continue;

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < coords.length; i += 2) {
      const x = coords[i], y = coords[i + 1];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
    const uid = PREFIX + randomUUID();
    const safeColor = /^#[0-9a-fA-F]{6}$/.test(color) ? color : HILITE_COLOR;
    const rgb = [1, 3, 5].map((i) => parseInt(safeColor.slice(i, i + 2), 16) / 255);
    const dict = doc.context.obj({
      Type: "Annot", Subtype: "Highlight", P: page.ref, F: 4,
      Rect: [minX, minY, maxX, maxY],
      QuadPoints: coords, C: rgb,
      NM: PDFHexString.fromText(uid), T: PDFHexString.fromText("AI Reader"),
      Contents: PDFHexString.fromText(note), M: PDFString.fromDate(new Date()),
    });
    page.node.addAnnot(doc.context.register(dict));
    applied.push({ uid, blockId: block.id, category: category ?? null, comment: note, color: safeColor, pageLabel: block.pageLabel });
  }
  return applied;
}

export function removePdfAnnotations(doc: PDFDocument, uids: string[]): number {
  const toRemove = new Set(uids.filter((uid) => uid.startsWith(PREFIX)));
  let count = 0;
  for (const page of doc.getPages()) {
    const annots = page.node.Annots();
    if (!annots) continue;
    for (let i = annots.size() - 1; i >= 0; i--) {
      const ref = annots.get(i);
      const annot = annots.lookup(i);
      if (annot instanceof PDFDict && toRemove.has(annotationText(annot, NAME))) {
        annots.remove(i);
        if (ref instanceof PDFRef) doc.context.delete(ref);
        count++;
      }
    }
  }
  return count;
}

/** Serialize writes to each file, and reject text coordinates from an older revision. */
export class PdfAnnotator {
  private pending = new WeakMap<TFile, Promise<unknown>>();
  private revisions = new WeakMap<TFile, { geometry: Set<string>; after: string }>();

  constructor(private vault: Vault) {}

  apply(source: PdfSource, items: ApplyItem[]): Promise<AppliedAnnotation[]> {
    if (!items.length) return Promise.resolve([]);
    return this.edit(source, true, (doc) => addPdfAnnotations(doc, items), (result) => result.length > 0);
  }

  remove(source: PdfSource, uids: string[]): Promise<number> {
    if (!uids.length) return Promise.resolve(0);
    return this.edit(source, false, (doc) => removePdfAnnotations(doc, uids), (count) => count > 0);
  }

  private edit<T>(
    source: PdfSource, checkCoordinates: boolean, change: (doc: PDFDocument) => T, changed: (result: T) => boolean
  ): Promise<T> {
    const { file } = source;
    const previous = this.pending.get(file) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(async () => {
      const path = file.path;
      const before = await this.vault.adapter.stat(path);
      if (!before || before.type !== "file") throw new Error("找不到要写入的 PDF。");
      const data = await this.vault.readBinary(file);
      const digest = pdfDigest(data);
      const last = this.revisions.get(file);
      const geometry = last?.after === digest ? last.geometry : new Set<string>();
      if (checkCoordinates && digest !== source.digest && !geometry.has(source.digest)) {
        throw new Error("PDF 已被其他操作修改，请重新打开后再标注。");
      }
      const doc = await PDFDocument.load(data, { updateMetadata: false, throwOnInvalidObject: true });
      const form = PDFName.of("AcroForm");
      if (doc.catalog.has(PDFName.of("Perms"))
          || (doc.catalog.has(form) && doc.getForm().getFields().some((field) => field instanceof PDFSignature))) {
        throw new Error("此 PDF 带有数字签名或编辑权限限制。");
      }
      const result = change(doc);
      if (!changed(result)) return result;
      const output = await doc.save({ updateFieldAppearances: false });
      if (file.path !== path || !sameRevision(await this.vault.adapter.stat(path), before)) {
        throw new Error("PDF 在写入前已变化，请重新打开后重试。");
      }
      const buffer = output.byteOffset === 0 && output.byteLength === output.buffer.byteLength
        ? output.buffer as ArrayBuffer
        : output.buffer.slice(output.byteOffset, output.byteOffset + output.byteLength) as ArrayBuffer;
      await this.vault.modifyBinary(file, buffer);
      if (geometry.size >= 50) geometry.delete(geometry.values().next().value!);
      geometry.add(digest);
      this.revisions.set(file, { geometry, after: pdfDigest(output) });
      return result;
    });
    this.pending.set(file, next);
    const clear = () => { if (this.pending.get(file) === next) this.pending.delete(file); };
    void next.then(clear, clear);
    return next;
  }
}
